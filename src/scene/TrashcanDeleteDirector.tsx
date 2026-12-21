import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { SavedBook } from '../db';
import {
  getBookDimensions,
  getBookcaseFloorY
} from '../books/bookUtils';
import { audioManager } from '../audio/SoundSystem';
import { getCachedBookGpuTextures, getSharedPageTextures } from './pbrAssets';
import { SilverWireTrashcan, type SilverWireTrashcanHandle } from './SilverWireTrashcan';

export interface TrashcanDeleteRunSpec {
  runId: number;
  book: SavedBook;
  shelfRow: number; // 0 = bottom (parabolic jump), 1 = middle (mid drop), >=2 = top (high plunge)
  startPos: [number, number, number];
  startLeanZ: number;
  canTargetX: number;
}

const DEFAULT_THROW_SPEED = 1.5;
const VEC_NEUTRAL_CAM = new THREE.Vector3(0, 0.15, 9.94);
const VEC_NEUTRAL_LOOK = new THREE.Vector3(0, 0, 0);

// Exact Newtonian parabolic projectile arc y(u) for u in [0..1] peaking at peakY (>= max(startY, endY))
function evaluateGravityArcY(startY: number, endY: number, peakY: number, u: number): number {
  const safePeak = Math.max(peakY, Math.max(startY, endY) + 0.02);
  const hUp = Math.sqrt(Math.max(0.0001, safePeak - startY));
  const hDown = Math.sqrt(Math.max(0.0001, safePeak - endY));
  const totalH = hUp + hDown;
  const uApex = hUp / totalH;
  const d = u - uApex;
  return safePeak - totalH * totalH * d * d;
}

function smoothstepRange(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / Math.max(0.0001, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function TrashcanDeleteDirector({
  activeRun,
  totalShelves,
  neutralCamZ = 9.94,
  controlsRef,
  onRunFinished
}: {
  activeRun: TrashcanDeleteRunSpec | null;
  totalShelves: number;
  isMobile?: boolean;
  neutralCamZ?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  controlsRef: React.RefObject<any>;
  onRunFinished: (bookId: number) => void;
}) {
  const trashcanRef = useRef<SilverWireTrashcanHandle>(null!);
  const fallingBookWrapRef = useRef<THREE.Group>(null!);
  const lookDummy = useMemo(() => new THREE.PerspectiveCamera(), []);

  const elapsedRef = useRef(0);
  const currentRunIdRef = useRef<number>(-1);
  const prewarmFramesRef = useRef(0);
  const playedSlideInRef = useRef(false);
  const playedCatchRef = useRef(false);
  const playedSlideOutRef = useRef(false);
  const completedRef = useRef(false);

  const camTargetPos = useMemo(() => new THREE.Vector3(), []);
  const camTargetLook = useMemo(() => new THREE.Vector3(), []);
  const worldBookPos = useMemo(() => new THREE.Vector3(), []);

  const floorY = getBookcaseFloorY(totalShelves);
  // Park trashcan at z = 3.85 so its back outer rim (2.58) leaves a 1.27-unit open vertical launch runway in front of the middle shelf lip (1.31)
  const canZ = 3.85;
  const rimTopY = floorY + 2.38;

  useFrame(({ camera, size }, delta) => {
    const dt = Math.min(delta, 0.05);

    if (!activeRun) {
      // Pre-warm all SilverWireTrashcan shaders & textures invisibly inside the camera frustum (behind the opaque backpanel)
      // during the initial 2 splash-screen frames so throwing a book away later has 0.0ms shader compilation or texture-upload freeze!
      if (prewarmFramesRef.current < 2) {
        prewarmFramesRef.current += 1;
        if (trashcanRef.current?.group) {
          trashcanRef.current.group.visible = true;
          trashcanRef.current.group.position.set(0, 0, -3.5);
          trashcanRef.current.group.scale.setScalar(0.0001);
        }
      } else if (trashcanRef.current?.group && trashcanRef.current.group.visible) {
        trashcanRef.current.group.visible = false;
        trashcanRef.current.group.scale.setScalar(1);
      }
      if (fallingBookWrapRef.current) fallingBookWrapRef.current.visible = false;
      return;
    }

    if (trashcanRef.current?.group) {
      trashcanRef.current.group.scale.setScalar(1);
    }

    if (currentRunIdRef.current !== activeRun.runId) {
      currentRunIdRef.current = activeRun.runId;
      elapsedRef.current = 0;
      playedSlideInRef.current = false;
      playedCatchRef.current = false;
      playedSlideOutRef.current = false;
      completedRef.current = false;
    }

    elapsedRef.current += dt * DEFAULT_THROW_SPEED;
    const t = elapsedRef.current;
    const targetX = activeRun.canTargetX;
    const isBottomShelf = activeRun.shelfRow === 0;
    const isTopShelf = activeRun.shelfRow >= 2;

    // Brief 0.08 timeline lead-in so Spotlight curtain clears cleanly as camera swoops to Deep Side 64°
    const tLeadIn = 0.08;
    const tSlideStart = 0.04;
    const tSlideStop = 0.58;
    const tPopDone = tLeadIn + (isBottomShelf ? 0.34 : 0.32);
    const clampedExtraRows = Math.min(activeRun.shelfRow, 4);
    const tLand = isBottomShelf ? tLeadIn + 1.02 : tLeadIn + 0.90 + clampedExtraRows * 0.05;
    const tExitWindup = tLand + 0.44;
    const tExitStart = tExitWindup + 0.11;
    const tExitDone = tExitStart + 0.58;
    const tTotalDone = tExitDone + 0.30;

    // -----------------------------------------------------------------
    // 1. DEFINITIVE DEEP SIDE 64° CAMERA CHOREOGRAPHY
    // -----------------------------------------------------------------
    if (t < tExitStart + 0.22) {
      const impactBoost = isTopShelf ? 1.18 : 1.0;
      const impactShake =
        t >= tLand && t < tLand + 0.26
          ? Math.sin((t - tLand) * 56) * Math.exp(-(t - tLand) * 15) * 0.05 * impactBoost
          : 0;

      // Preserve exact Deep Side 64° ray while backing out slightly along that same ray on narrow portrait phones
      const aspect = size.height > 0 ? size.width / size.height : 1.4;
      const portraitT = THREE.MathUtils.clamp((1.05 - aspect) / 0.58, 0, 1);
      const rayScale = THREE.MathUtils.lerp(1.0, 1.48, portraitT);

      const lookShiftX = -0.35;
      const lookZ = THREE.MathUtils.lerp(2.95, 2.32, portraitT);
      // Base 64° vector relative to lookAt: (7.50, 1.16, 3.80)
      const rayDX = 7.50 * rayScale;
      const rayDY = 1.16 * THREE.MathUtils.lerp(1.0, 1.18, portraitT);
      const rayDZ = 3.80 * rayScale;

      // For Top Shelf throws, briefly glance slightly higher at pop-out and track smoothly down into the basket
      const topShelfFollowY = isTopShelf
        ? (1 - smoothstepRange(0.0, tLand * 0.72, t)) * 1.65
        : 0;

      const baseLookY = floorY + 1.66 + topShelfFollowY;

      camTargetLook.set(
        targetX + lookShiftX,
        baseLookY + impactShake * 0.6,
        lookZ
      );
      camTargetPos.set(
        camTargetLook.x + rayDX,
        floorY + 1.66 + rayDY + topShelfFollowY * 0.45 + impactShake,
        lookZ + rayDZ
      );

      const camLerp = dt * 5.6 * (DEFAULT_THROW_SPEED * 0.85);
      const lookLerp = dt * 6.0 * (DEFAULT_THROW_SPEED * 0.85);
      camera.position.lerp(camTargetPos, camLerp);

      if (controlsRef.current) {
        controlsRef.current.target.lerp(camTargetLook, lookLerp);
        controlsRef.current.update();
      } else {
        lookDummy.position.copy(camera.position);
        lookDummy.lookAt(camTargetLook);
        camera.quaternion.slerp(lookDummy.quaternion, lookLerp);
      }
    } else {
      VEC_NEUTRAL_CAM.set(0, 0.15, neutralCamZ);
      camera.position.lerp(VEC_NEUTRAL_CAM, dt * 4.2);
      if (controlsRef.current) {
        controlsRef.current.target.lerp(VEC_NEUTRAL_LOOK, dt * 4.2);
        controlsRef.current.update();
      } else {
        lookDummy.position.copy(camera.position);
        lookDummy.lookAt(VEC_NEUTRAL_LOOK);
        camera.quaternion.slerp(lookDummy.quaternion, dt * 4.2);
      }
    }

    // -----------------------------------------------------------------
    // 2. SILVER WIRED TRASHCAN & 7 CRUMPLED PAPER BALLS KINEMATICS
    // -----------------------------------------------------------------
    let canX: number;
    let canY = floorY;
    let canRotZ = 0;
    let canRotX = 0;
    const canVisible = t >= tSlideStart && t <= tExitDone + 0.08;

    if (trashcanRef.current?.group) {
      trashcanRef.current.group.visible = canVisible;
    }

    if (t >= tSlideStart && !playedSlideInRef.current) {
      playedSlideInRef.current = true;
      audioManager.playTrashcanSlide(false);
    }

    if (t < tSlideStart) {
      canX = targetX - 9.4;
    } else if (t < tSlideStop) {
      const u = THREE.MathUtils.clamp((t - tSlideStart) / (tSlideStop - tSlideStart), 0, 1);
      const easeOut = 1 - Math.pow(1 - u, 3.4);
      canX = THREE.MathUtils.lerp(targetX - 9.4, targetX, easeOut);
      canRotZ = -Math.sin(u * Math.PI) * 0.105;
    } else if (t < tExitWindup) {
      canX = targetX;
      const sBrake = t - tSlideStop;
      canRotZ = -0.045 * Math.exp(-8.0 * sBrake) * Math.cos(24 * sBrake);

      if (t >= tLand) {
        if (!playedCatchRef.current) {
          playedCatchRef.current = true;
          audioManager.playWireTrashcanCatch();
        }
        const sHit = t - tLand;
        const hitMult = isTopShelf ? 1.18 : 1.0;
        canY = floorY + Math.max(0, Math.sin(sHit * 28) * Math.exp(-13.5 * sHit) * 0.085 * hitMult);
        canRotZ += -0.105 * hitMult * Math.exp(-8.5 * sHit) * Math.cos(30 * sHit);
        canRotX = 0.052 * hitMult * Math.exp(-9.5 * sHit) * Math.sin(25 * sHit);
      }
    } else if (t < tExitStart) {
      const u = (t - tExitWindup) / (tExitStart - tExitWindup);
      const wind = Math.sin(u * Math.PI * 0.5);
      canX = targetX - wind * 0.26;
      canRotZ = wind * 0.07;
    } else {
      if (!playedSlideOutRef.current) {
        playedSlideOutRef.current = true;
        audioManager.playTrashcanSlide(true);
      }
      const u = THREE.MathUtils.clamp((t - tExitStart) / (tExitDone - tExitStart), 0, 1);
      const accel = Math.pow(u, 2.3);
      canX = THREE.MathUtils.lerp(targetX - 0.26, targetX + 15.0, accel);
      canRotZ = THREE.MathUtils.lerp(0.07, 0.145, Math.min(1, u * 1.9));
    }

    if (trashcanRef.current?.group) {
      trashcanRef.current.group.position.set(canX, canY, canZ);
      trashcanRef.current.group.rotation.set(canRotX, 0, canRotZ);
    }

    if (trashcanRef.current) {
      const slideProg =
        t < tSlideStart
          ? 0
          : t < tSlideStop
          ? (t - tSlideStart) / (tSlideStop - tSlideStart)
          : 1;
      const impactElapsed = t >= tLand ? t - tLand : -1;
      const exitProg =
        t >= tExitStart
          ? THREE.MathUtils.clamp((t - tExitStart) / (tExitDone - tExitStart), 0, 1)
          : 0;
      trashcanRef.current.updatePaperPhysics({
        slideProgress: slideProg,
        impactElapsed,
        exitProgress: exitProg
      });
    }

    // -----------------------------------------------------------------
    // 3. THREE SHELF-SPECIFIC OFF-SHELF THROW TRAJECTORIES:
    //    - Row 0 (Bottom Shelf): Edge-wise pop-out & zero-clipping parabolic jump over rim
    //    - Row 1 (Middle Shelf): Mid-height off-shelf tilt & crisp gravity drop
    //    - Row >=2 (Top Shelf): High-shelf steeper nose-down plunge & punchier basket bounce
    // -----------------------------------------------------------------
    if (fallingBookWrapRef.current) {
      fallingBookWrapRef.current.visible = t <= tExitDone + 0.08;

      const [sx, sy, sz] = activeRun.startPos;
      const sLeanZ = activeRun.startLeanZ;

      // Resting pose inside the wire basket (strictly inside r < 0.76 so zero wire-wall clipping)
      const restLocalX = 0.06;
      const restLocalY = 0.94;
      const restLocalZ = -0.04;
      const restRotX = -0.18;
      const restRotY = -1.14;
      const restRotZ = -0.24;
      const restScale = 0.80;
      const endWorldY = floorY + restLocalY;

      const popZ = isBottomShelf ? 2.04 : isTopShelf ? 2.08 : 2.05;
      const popY = isBottomShelf ? sy + 0.03 : sy + 0.05;
      const popX = THREE.MathUtils.lerp(sx, targetX, 0.22);
      const targetPopRotY = isBottomShelf ? -Math.PI * 0.46 : isTopShelf ? -0.44 : -0.36;
      const pitchTarget = isBottomShelf ? -0.14 : isTopShelf ? 0.62 : 0.52;
      const popRotZ = isBottomShelf ? 0.05 : isTopShelf ? -0.11 : -0.08;

      if (t < tLeadIn) {
        // Poised cleanly in its exact shelf bay while Spotlight curtain clears
        fallingBookWrapRef.current.position.set(sx, sy, sz);
        fallingBookWrapRef.current.rotation.set(0, 0, sLeanZ);
        fallingBookWrapRef.current.scale.setScalar(1.0);
      } else if (t < tPopDone) {
        // Phase A: Book slides cleanly off its shelf slot into the wide open launch channel
        const u = THREE.MathUtils.clamp((t - tLeadIn) / (tPopDone - tLeadIn), 0, 1);
        const ease = u * u * (3 - 2 * u);

        fallingBookWrapRef.current.position.set(
          THREE.MathUtils.lerp(sx, popX, ease),
          THREE.MathUtils.lerp(sy, popY, ease),
          THREE.MathUtils.lerp(sz, popZ, ease)
        );

        const turnOut = isBottomShelf ? smoothstepRange(0.35, 1.0, u) : ease;

        fallingBookWrapRef.current.rotation.set(
          THREE.MathUtils.lerp(0, pitchTarget, ease * ease),
          THREE.MathUtils.lerp(0, targetPopRotY, turnOut),
          THREE.MathUtils.lerp(sLeanZ, popRotZ, ease)
        );
        fallingBookWrapRef.current.scale.setScalar(THREE.MathUtils.lerp(1.0, 0.88, ease));
      } else if (t < tLand) {
        // Phase B: Shelf-dependent Newtonian Gravity Arc into the silver wire basket
        const u = THREE.MathUtils.clamp((t - tPopDone) / (tLand - tPopDone), 0, 1);

        if (isBottomShelf) {
          // Bottom Shelf: Strict zero-clipping upward jump over the silver rim (u in [0.27..0.63] airborne crossing)
          const jumpPeakY = rimTopY + 1.56;
          const by = evaluateGravityArcY(popY, endWorldY, jumpPeakY, u);
          const zCross = smoothstepRange(0.27, 0.63, u);
          const xCross = smoothstepRange(0.12, 0.68, u);

          const bx = THREE.MathUtils.lerp(popX, targetX + restLocalX, xCross);
          const bz = THREE.MathUtils.lerp(popZ, canZ + restLocalZ, zCross);

          const rotEase = smoothstepRange(0.15, 0.92, u);
          const midAirArcPitch = Math.sin(u * Math.PI) * 0.36;
          fallingBookWrapRef.current.position.set(bx, by, bz);
          fallingBookWrapRef.current.rotation.set(
            THREE.MathUtils.lerp(pitchTarget, restRotX, rotEase) + midAirArcPitch,
            THREE.MathUtils.lerp(targetPopRotY, restRotY, rotEase),
            THREE.MathUtils.lerp(popRotZ, restRotZ, rotEase)
          );
          fallingBookWrapRef.current.scale.setScalar(
            THREE.MathUtils.lerp(0.88, restScale, smoothstepRange(0.0, 0.45, u))
          );
        } else {
          // Middle Shelf vs Top Shelf gravity plunge: centers early over canZ (by u = 0.50) and accelerates into the open basket
          const zAlign = smoothstepRange(0.0, isTopShelf ? 0.48 : 0.52, u);
          const xAlign = smoothstepRange(0.0, 0.58, u);
          const bx = THREE.MathUtils.lerp(popX, targetX + restLocalX, xAlign);
          const bz = THREE.MathUtils.lerp(popZ, canZ + restLocalZ, zAlign);

          const dropPeakY = popY + (isTopShelf ? 0.10 : 0.14);
          const by = evaluateGravityArcY(
            popY,
            endWorldY,
            dropPeakY,
            Math.pow(u, isTopShelf ? 1.12 : 1.08)
          );

          const rotEase = u * u * (3 - 2 * u);
          const highDropFlutter = isTopShelf ? Math.sin(u * Math.PI) * 0.14 : 0;
          fallingBookWrapRef.current.position.set(bx, by, bz);
          fallingBookWrapRef.current.rotation.set(
            THREE.MathUtils.lerp(pitchTarget, restRotX, rotEase) + highDropFlutter,
            THREE.MathUtils.lerp(targetPopRotY, restRotY, rotEase),
            THREE.MathUtils.lerp(popRotZ, restRotZ, rotEase)
          );
          fallingBookWrapRef.current.scale.setScalar(
            THREE.MathUtils.lerp(0.88, restScale, zAlign)
          );
        }
      } else {
        // Phase C & D: Book lands, bounces inside the basket (scattering the 7 crumpled papers), and zooms out of frame!
        const sHit = t - tLand;
        const bounceAmp = isTopShelf ? 0.18 : 0.15;
        const settleBounceY = Math.abs(Math.sin(sHit * 20)) * Math.exp(-10.5 * sHit) * bounceAmp;
        const settleJostleZ = Math.sin(sHit * 26) * Math.exp(-11 * sHit) * 0.05;

        worldBookPos.set(restLocalX, restLocalY + settleBounceY, restLocalZ);
        const cosZ = Math.cos(canRotZ);
        const sinZ = Math.sin(canRotZ);
        const rx = worldBookPos.x * cosZ - worldBookPos.y * sinZ;
        const ry = worldBookPos.x * sinZ + worldBookPos.y * cosZ;

        fallingBookWrapRef.current.position.set(canX + rx, canY + ry, canZ + worldBookPos.z);
        fallingBookWrapRef.current.rotation.set(
          restRotX + canRotX,
          restRotY,
          restRotZ + canRotZ + settleJostleZ
        );
        fallingBookWrapRef.current.scale.setScalar(restScale);
      }
    }

    if (t >= tTotalDone && !completedRef.current) {
      completedRef.current = true;
      if (activeRun.book.id !== undefined) {
        onRunFinished(activeRun.book.id);
      }
    }
  });

  const neutralBook = activeRun?.book ?? null;

  return (
    <>
      <SilverWireTrashcan ref={trashcanRef} visible={false} />

      <group ref={fallingBookWrapRef} visible={false}>
        {neutralBook && <FallingClosedBookMesh book={neutralBook} />}
      </group>
    </>
  );
}

// Zero-freeze closed falling book mesh reusing already-resident GPU cover/spine textures (0 synchronous 2D canvases or open-wing geometry loops!)
function FallingClosedBookMesh({ book }: { book: SavedBook }) {
  const dim = useMemo(() => getBookDimensions(book), [book]);
  const materials = useMemo(() => {
    const { coverTex, spineTex } = getCachedBookGpuTextures(book);
    const sharedPages = getSharedPageTextures();
    const baseHex = book.extractedColor || book.color || '#523b2c';

    const frontMat = new THREE.MeshStandardMaterial({
      ...(coverTex ? { map: coverTex, color: '#ffffff' } : { color: baseHex }),
      roughness: 0.44,
      metalness: 0.02
    });
    const backMat = new THREE.MeshStandardMaterial({
      color: baseHex,
      roughness: 0.56,
      metalness: 0.02
    });
    const topBotMat = new THREE.MeshStandardMaterial({
      map: sharedPages.topBottomMap,
      roughness: 0.86,
      color: '#fcf7ec'
    });
    const foreEdgeMat = new THREE.MeshStandardMaterial({
      map: sharedPages.foreEdgeMap,
      roughness: 0.86,
      color: '#fcf7ec'
    });
    const spineMat = new THREE.MeshStandardMaterial({
      ...(spineTex ? { map: spineTex, color: '#ffffff' } : { color: baseHex }),
      roughness: 0.50,
      metalness: 0.04
    });

    return [frontMat, backMat, topBotMat, topBotMat, spineMat, foreEdgeMat];
  }, [book]);

  useEffect(() => {
    return () => {
      materials[0].dispose();
      materials[1].dispose();
      materials[2].dispose();
      materials[4].dispose();
      materials[5].dispose();
    };
  }, [materials]);

  return (
    <mesh material={materials} frustumCulled={false}>
      <boxGeometry args={[dim.thickness, dim.height, dim.depth]} />
    </mesh>
  );
}
