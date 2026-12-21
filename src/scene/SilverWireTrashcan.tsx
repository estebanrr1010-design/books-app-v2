import React, { useMemo, useRef, useEffect, useImperativeHandle, forwardRef } from 'react';
import * as THREE from 'three';
import {
  getSharedCrumpledPaperAssets,
  getSharedFloorAssets,
  getSharedPaperGrainBumpTexture,
  getSharedWireMeshAssets
} from './pbrAssets';

const TRASHCAN_HEIGHT = 2.38;
const TRASHCAN_BOTTOM_RADIUS = 0.86;
const TRASHCAN_TOP_RADIUS = 1.22;

export interface SilverWireTrashcanHandle {
  group: THREE.Group | null;
  updatePaperPhysics: (params: {
    slideProgress: number; // 0..1 during slide-in
    impactElapsed: number; // < 0 before book hits, >= 0 seconds after book lands
    exitProgress: number; // 0..1 during zoom-out
  }) => void;
}

export interface SilverWireTrashcanProps {
  visible?: boolean;
}

interface PaperBallSpec {
  seed: number;
  radius: number;
  tint: string;
  // Casual 3D layered resting cluster near the bottom dish before the book lands
  idleX: number;
  idleZ: number;
  idleLiftY: number;
  // Post-impact scattered pocket around the landed book (strictly clear of book slab & inside wire wall!)
  scatterX: number;
  scatterZ: number;
  scatterLiftY: number;
  popVel: number;
  spinAxis: [number, number, number];
  baseRot: [number, number, number];
}

const PAPER_BALL_SPECS: PaperBallSpec[] = [
  {
    // 1. Front-right pocket
    seed: 11,
    radius: 0.21,
    tint: '#f5efe2',
    idleX: 0.18,
    idleZ: 0.10,
    idleLiftY: 0.0,
    scatterX: 0.36,
    scatterZ: 0.44,
    scatterLiftY: 0.0,
    popVel: 4.35,
    spinAxis: [6.5, 4.2, -7.8],
    baseRot: [0.4, 1.1, -0.3]
  },
  {
    // 2. Right-front pocket (lively hop)
    seed: 29,
    radius: 0.17,
    tint: '#faf6ec',
    idleX: 0.36,
    idleZ: -0.18,
    idleLiftY: 0.0,
    scatterX: 0.56,
    scatterZ: 0.18,
    scatterLiftY: 0.04,
    popVel: 5.05,
    spinAxis: [-8.2, 5.5, 6.8],
    baseRot: [1.3, -0.6, 0.8]
  },
  {
    // 3. Front-left pocket in front of book cover
    seed: 47,
    radius: 0.19,
    tint: '#ebe2d0',
    idleX: -0.16,
    idleZ: 0.20,
    idleLiftY: 0.0,
    scatterX: -0.20,
    scatterZ: 0.55,
    scatterLiftY: 0.0,
    popVel: 3.85,
    spinAxis: [5.4, -7.1, 4.6],
    baseRot: [-0.8, 0.5, 1.4]
  },
  {
    // 4. Back-left pocket behind book's back cover
    seed: 73,
    radius: 0.21,
    tint: '#f0e7d6',
    idleX: -0.24,
    idleZ: -0.20,
    idleLiftY: 0.0,
    scatterX: -0.36,
    scatterZ: -0.44,
    scatterLiftY: 0.0,
    popVel: 4.15,
    spinAxis: [-5.8, -6.2, -5.1],
    baseRot: [0.9, 2.0, -1.1]
  },
  {
    // 5. Front-center perched piece (nestled atop the pile before impact, pops high in front of cover)
    seed: 97,
    radius: 0.16,
    tint: '#fbf8f0',
    idleX: 0.0,
    idleZ: -0.01,
    idleLiftY: 0.28,
    scatterX: 0.09,
    scatterZ: 0.58,
    scatterLiftY: 0.19,
    popVel: 5.25,
    spinAxis: [7.6, -5.2, 6.1],
    baseRot: [0.2, -1.4, 0.7]
  },
  {
    // 6. Back-center pocket
    seed: 131,
    radius: 0.18,
    tint: '#e8decb',
    idleX: 0.08,
    idleZ: -0.32,
    idleLiftY: 0.0,
    scatterX: -0.04,
    scatterZ: -0.58,
    scatterLiftY: 0.03,
    popVel: 4.60,
    spinAxis: [-6.4, 7.0, -4.5],
    baseRot: [-1.2, 0.8, -0.5]
  },
  {
    // 7. Left-back layered piece
    seed: 163,
    radius: 0.17,
    tint: '#f3ecde',
    idleX: -0.38,
    idleZ: 0.01,
    idleLiftY: 0.18,
    scatterX: -0.54,
    scatterZ: -0.20,
    scatterLiftY: 0.12,
    popVel: 4.75,
    spinAxis: [5.9, 6.6, -7.2],
    baseRot: [1.6, 0.3, -1.3]
  }
];

// Sculpts an authentic faceted origami-folded crumpled paper ball with sharp angular crease ridges & dented facets
function createCrumpledPaperGeometry(
  radius: number,
  seed: number,
  tintHex: string
): THREE.BufferGeometry {
  const geom = new THREE.IcosahedronGeometry(radius, 3);
  const pos = geom.attributes.position;
  const tintColor = new THREE.Color(tintHex);
  const colors = new Float32Array(pos.count * 3);

  // Deterministic pseudo-random fold planes from seed
  const planes: Array<{ ax: number; ay: number; az: number; freq: number; phase: number; amp: number }> = [];
  let s = seed * 16807;
  const nextRand = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };

  for (let k = 0; k < 7; k++) {
    const theta = nextRand() * Math.PI * 2;
    const phi = Math.acos(2 * nextRand() - 1);
    planes.push({
      ax: Math.sin(phi) * Math.cos(theta),
      ay: Math.sin(phi) * Math.sin(theta),
      az: Math.cos(phi),
      freq: 2.1 + nextRand() * 2.2,
      phase: nextRand() * Math.PI * 2,
      amp: (0.11 + nextRand() * 0.08) / (1 + k * 0.22)
    });
  }

  const squashY = 0.84 + nextRand() * 0.12;
  const stretchX = 1.04 + nextRand() * 0.10;

  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const nx = vx / len;
    const ny = vy / len;
    const nz = vz / len;

    // Sharp V-ridge folds: (1 - |sin(...)|)^1.7 creates crisp paper edges separating flat/dented paper facets
    let disp = 0.86;
    for (let k = 0; k < planes.length; k++) {
      const p = planes[k];
      const dot = nx * p.ax + ny * p.ay + nz * p.az;
      const ridge = Math.pow(1 - Math.abs(Math.sin(dot * p.freq + p.phase)), 1.75);
      const dent = Math.sin(dot * (p.freq * 0.72) - p.phase) * 0.35;
      disp += (ridge - 0.32 + dent) * p.amp;
    }

    pos.setXYZ(
      i,
      nx * radius * disp * stretchX,
      ny * radius * disp * squashY,
      nz * radius * disp
    );

    colors[i * 3] = tintColor.r;
    colors[i * 3 + 1] = tintColor.g;
    colors[i * 3 + 2] = tintColor.b;
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.computeVertexNormals();
  return geom;
}

// Multi-bounce damped Newtonian vertical hop curve when the heavy book slams into the basket
function evaluatePaperBounceHeight(s: number, popVel: number): number {
  if (s <= 0) return 0;
  const g = 18.5;
  const t1 = (2 * popVel) / g;
  if (s < t1) {
    return Math.max(0, popVel * s - 0.5 * g * s * s);
  }

  const s2 = s - t1;
  const v2 = popVel * 0.42;
  const t2 = (2 * v2) / g;
  if (s2 < t2) {
    return Math.max(0, v2 * s2 - 0.5 * g * s2 * s2);
  }

  const s3 = s2 - t2;
  const v3 = v2 * 0.36;
  const t3 = (2 * v3) / g;
  if (s3 < t3) {
    return Math.max(0, v3 * s3 - 0.5 * g * s3 * s3);
  }

  return 0;
}

// Default 3D Brushed-Silver Wired Mesh Wastebasket with interactive 3D crumpled paper balls inside!
export const SilverWireTrashcan = React.memo(
  forwardRef<SilverWireTrashcanHandle, SilverWireTrashcanProps>(function SilverWireTrashcan(
    { visible = true },
    ref
  ) {
    const groupRef = useRef<THREE.Group>(null!);
    const paperMeshRefs = useRef<Array<THREE.Mesh | null>>([]);

    const wireAssets = useMemo(() => getSharedWireMeshAssets(), []);
    const floorAssets = useMemo(() => getSharedFloorAssets(), []);
    const paperAssets = useMemo(() => getSharedCrumpledPaperAssets(), []);
    const paperGrainBump = useMemo(() => getSharedPaperGrainBumpTexture(), []);

    const materials = useMemo(() => {
      // Fast metallic MeshStandardMaterials share the exact scene standard shader chunks (0ms mid-throw compile!)
      const chromeRimMat = new THREE.MeshStandardMaterial({
        color: '#e5eaf1',
        metalness: 0.92,
        roughness: 0.18
      });

      const brushedBaseMat = new THREE.MeshStandardMaterial({
        color: '#cbd2dc',
        metalness: 0.88,
        roughness: 0.28,
        side: THREE.DoubleSide
      });

      const wireMeshMat = new THREE.MeshStandardMaterial({
        map: wireAssets.wireMap,
        alphaMap: wireAssets.wireAlpha,
        bumpMap: wireAssets.wireBump,
        bumpScale: 0.018,
        alphaTest: 0.40,
        color: '#e8edf4',
        metalness: 0.89,
        roughness: 0.23,
        side: THREE.DoubleSide
      });

      const shadowMat = new THREE.MeshBasicMaterial({
        map: floorAssets.discContactShadow,
        transparent: true,
        opacity: 0.56,
        depthWrite: false
      });

      const sharedPaperMat = new THREE.MeshStandardMaterial({
        map: paperAssets.paperMap,
        bumpMap: paperAssets.paperBump,
        bumpScale: 0.024,
        roughnessMap: paperGrainBump,
        color: '#ffffff',
        vertexColors: true,
        roughness: 0.90,
        metalness: 0.0,
        flatShading: true
      });

      return {
        chromeRimMat,
        brushedBaseMat,
        wireMeshMat,
        shadowMat,
        sharedPaperMat,
        dispose: () => {
          chromeRimMat.dispose();
          brushedBaseMat.dispose();
          wireMeshMat.dispose();
          shadowMat.dispose();
          sharedPaperMat.dispose();
        }
      };
    }, [wireAssets, floorAssets, paperAssets, paperGrainBump]);

    const paperGeoms = useMemo(
      () =>
        PAPER_BALL_SPECS.map((spec) =>
          createCrumpledPaperGeometry(spec.radius, spec.seed, spec.tint)
        ),
      []
    );

    useEffect(() => {
      return () => {
        materials.dispose();
        paperGeoms.forEach((g) => g.dispose());
      };
    }, [materials, paperGeoms]);

    useImperativeHandle(
      ref,
      () => ({
        get group() {
          return groupRef.current;
        },
        updatePaperPhysics({ slideProgress, impactElapsed, exitProgress }) {
          // Subtle rightward roll during slide-in braking & leftward nudge during zoom-out acceleration
          const slideRollX =
            slideProgress > 0 && slideProgress < 1
              ? Math.sin(slideProgress * Math.PI) * 0.09
              : 0;
          const exitNudgeX = exitProgress > 0 ? -Math.min(1, exitProgress * 2.2) * 0.07 : 0;

          for (let i = 0; i < PAPER_BALL_SPECS.length; i++) {
            const mesh = paperMeshRefs.current[i];
            if (!mesh) continue;
            const spec = PAPER_BALL_SPECS[i];
            const baseFloorY = 0.078 + spec.radius * 0.80;

            let px = spec.idleX + slideRollX + exitNudgeX;
            let pz = spec.idleZ;
            let py = baseFloorY + spec.idleLiftY;

            let rx = spec.baseRot[0];
            let ry = spec.baseRot[1];
            let rz = spec.baseRot[2] - slideRollX * 3.2 - exitNudgeX * 2.6;

            if (impactElapsed >= 0) {
              // Explosive pop upward + scatter outward around the landed book when it hits the bottom dish!
              const scatterT = 1 - Math.exp(-impactElapsed * 8.5);
              px = THREE.MathUtils.lerp(spec.idleX, spec.scatterX, scatterT) + exitNudgeX;
              pz = THREE.MathUtils.lerp(spec.idleZ, spec.scatterZ, scatterT);

              const restingY = THREE.MathUtils.lerp(
                baseFloorY + spec.idleLiftY,
                baseFloorY + spec.scatterLiftY,
                scatterT
              );
              const hopY = evaluatePaperBounceHeight(impactElapsed, spec.popVel);
              py = restingY + hopY;

              const spinEnvelope = (1 - Math.exp(-impactElapsed * 4.2)) * 0.72;
              rx += spec.spinAxis[0] * spinEnvelope;
              ry += spec.spinAxis[1] * spinEnvelope;
              rz += spec.spinAxis[2] * spinEnvelope;
            }

            // Strict cylindrical frustum clamp so no paper crease ever pokes through the diamond wire mesh!
            const innerWallR =
              TRASHCAN_BOTTOM_RADIUS -
              0.035 +
              (THREE.MathUtils.clamp(py, 0, TRASHCAN_HEIGHT) / TRASHCAN_HEIGHT) *
                (TRASHCAN_TOP_RADIUS - TRASHCAN_BOTTOM_RADIUS);
            const maxAllowedR = Math.max(0.1, innerWallR - spec.radius * 1.06);
            const curR = Math.hypot(px, pz);
            if (curR > maxAllowedR) {
              const scaleBack = maxAllowedR / curR;
              px *= scaleBack;
              pz *= scaleBack;
            }

            mesh.position.set(px, py, pz);
            mesh.rotation.set(rx, ry, rz);
          }
        }
      }),
      []
    );

    const strutSpec = useMemo(() => {
      const dy = TRASHCAN_HEIGHT - 0.09;
      const dr = TRASHCAN_TOP_RADIUS - TRASHCAN_BOTTOM_RADIUS;
      const len = Math.hypot(dr, dy);
      const tilt = Math.atan2(dr, dy);
      const midR = (TRASHCAN_BOTTOM_RADIUS + TRASHCAN_TOP_RADIUS) * 0.5;
      const midY = 0.05 + dy * 0.5;
      const angles = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4);
      return { len, tilt, midR, midY, angles };
    }, []);

    const midHoopRadius = (TRASHCAN_BOTTOM_RADIUS + TRASHCAN_TOP_RADIUS) * 0.5;

    return (
      <group ref={groupRef} visible={visible}>
        {/* Soft floor contact shadow beneath the wastebasket */}
        <mesh
          position={[0, 0.008, 0]}
          rotation={[-Math.PI / 2, 0, 0]}
          material={materials.shadowMat}
          frustumCulled={false}
        >
          <planeGeometry args={[TRASHCAN_TOP_RADIUS * 2.45, TRASHCAN_TOP_RADIUS * 2.45]} />
        </mesh>

        {/* Bottom rolled steel foot ring */}
        <mesh
          position={[0, 0.032, 0]}
          rotation={[Math.PI / 2, 0, 0]}
          material={materials.chromeRimMat}
          frustumCulled={false}
        >
          <torusGeometry args={[TRASHCAN_BOTTOM_RADIUS, 0.032, 14, 40]} />
        </mesh>

        {/* Solid brushed-steel bottom plate dish */}
        <mesh
          position={[0, 0.048, 0]}
          material={materials.brushedBaseMat}
          frustumCulled={false}
        >
          <cylinderGeometry
            args={[TRASHCAN_BOTTOM_RADIUS + 0.01, TRASHCAN_BOTTOM_RADIUS - 0.01, 0.055, 40]}
          />
        </mesh>

        {/* 7 Sculpted 3D Crumpled Paper Balls layered & bouncing inside the wire basket */}
        {PAPER_BALL_SPECS.map((spec, idx) => (
          <mesh
            key={spec.seed}
            ref={(el) => {
              paperMeshRefs.current[idx] = el;
            }}
            position={[spec.idleX, 0.078 + spec.radius * 0.80 + spec.idleLiftY, spec.idleZ]}
            rotation={spec.baseRot}
            geometry={paperGeoms[idx]}
            material={materials.sharedPaperMat}
            frustumCulled={false}
          />
        ))}

        {/* See-through diamond cross-hatched silver wire mesh wall */}
        <mesh
          position={[0, TRASHCAN_HEIGHT * 0.5 + 0.01, 0]}
          material={materials.wireMeshMat}
          frustumCulled={false}
        >
          <cylinderGeometry
            args={[
              TRASHCAN_TOP_RADIUS - 0.012,
              TRASHCAN_BOTTOM_RADIUS - 0.012,
              TRASHCAN_HEIGHT - 0.08,
              44,
              1,
              true
            ]}
          />
        </mesh>

        {/* Middle reinforcing horizontal silver wire hoop */}
        <mesh
          position={[0, TRASHCAN_HEIGHT * 0.52, 0]}
          rotation={[Math.PI / 2, 0, 0]}
          material={materials.chromeRimMat}
          frustumCulled={false}
        >
          <torusGeometry args={[midHoopRadius, 0.015, 10, 44]} />
        </mesh>

        {/* 8 structural 3D vertical slanted silver wire ribs around perimeter */}
        {strutSpec.angles.map((ang, idx) => (
          <group key={idx} rotation={[0, ang, 0]}>
            <mesh
              position={[strutSpec.midR, strutSpec.midY, 0]}
              rotation={[0, 0, -strutSpec.tilt]}
              material={materials.chromeRimMat}
              frustumCulled={false}
            >
              <cylinderGeometry args={[0.015, 0.015, strutSpec.len, 8]} />
            </mesh>
          </group>
        ))}

        {/* Rolled brushed-chrome top rim */}
        <mesh
          position={[0, TRASHCAN_HEIGHT - 0.03, 0]}
          rotation={[Math.PI / 2, 0, 0]}
          material={materials.chromeRimMat}
          frustumCulled={false}
        >
          <torusGeometry args={[TRASHCAN_TOP_RADIUS, 0.048, 16, 48]} />
        </mesh>
      </group>
    );
  })
);
