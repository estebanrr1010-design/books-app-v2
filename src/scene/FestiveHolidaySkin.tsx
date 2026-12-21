import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
  SHELF_DEPTH,
  SHELF_HEIGHT_GAP,
  SHELF_THICKNESS,
  SHELF_WIDTH
} from '../books/bookUtils';
import { getSharedLightPoolTexture, getSharedPaperGrainBumpTexture } from './pbrAssets';

// Cached procedural snowflake bokeh & pine-needle textures (created once, zero runtime allocation)
let cachedSnowflakeTexture: THREE.CanvasTexture | null = null;
let cachedPineBoughTexture: THREE.CanvasTexture | null = null;

function getSharedSnowflakeTexture(): THREE.CanvasTexture {
  if (cachedSnowflakeTexture) return cachedSnowflakeTexture;
  const size = 128;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2;

  // Soft wintry radial glow core
  const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, cx * 0.92);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
  grad.addColorStop(0.32, 'rgba(250, 252, 255, 0.78)');
  grad.addColorStop(0.68, 'rgba(242, 247, 255, 0.24)');
  grad.addColorStop(1, 'rgba(240, 246, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle 6-branch crystalline star highlight inside core
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  for (let a = 0; a < 3; a++) {
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.28);
    ctx.lineTo(0, size * 0.28);
    ctx.stroke();
    ctx.rotate(Math.PI / 3);
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedSnowflakeTexture = tex;
  return tex;
}

function getSharedPineBoughTexture(): THREE.CanvasTexture {
  if (cachedPineBoughTexture) return cachedPineBoughTexture;
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d')!;

  ctx.fillStyle = '#3c6e47';
  ctx.fillRect(0, 0, size, size);

  let seed = 7331;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Layered spruce, cedar & frosted fir needle strokes for rich close-up evergreen texture
  for (let i = 0; i < 820; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 14 + rand() * 26;
    const ang = (rand() - 0.5) * 1.15 - Math.PI / 2;
    const shade = rand();
    ctx.strokeStyle =
      shade > 0.88
        ? 'rgba(214, 228, 216, 0.50)'
        : shade > 0.60
        ? 'rgba(104, 158, 108, 0.78)'
        : shade > 0.28
        ? 'rgba(58, 108, 68, 0.82)'
        : 'rgba(26, 58, 34, 0.85)';
    ctx.lineWidth = 1.2 + rand() * 1.3;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  cachedPineBoughTexture = tex;
  return tex;
}

/**
 * Sculpted fluted fir-bough cone geometry for the Cast-Bronze Christmas Tree Bookend
 */
function createScallopedFirTierGeometry(
  radiusBottom: number,
  radiusTop: number,
  height: number,
  flutes: number
): THREE.ConeGeometry {
  const radialSegs = flutes * 4;
  const heightSegs = 5;
  const geom = new THREE.ConeGeometry(radiusBottom, height, radialSegs, heightSegs, false);
  const pos = geom.attributes.position;
  const halfH = height / 2;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // t = 0 at tip (+halfH), t = 1 at skirt (-halfH)
    const t = THREE.MathUtils.clamp((halfH - y) / Math.max(0.0001, height), 0, 1);
    if (t < 0.04) continue;

    const r = Math.hypot(x, z);
    if (r < 0.0001) continue;
    const theta = Math.atan2(z, x);
    const fluteWave = Math.cos(theta * flutes);

    // Taper top slightly if radiusTop > 0 and flare bough tips outward with scalloped ridges
    const baseRadius = THREE.MathUtils.lerp(radiusTop, radiusBottom, Math.pow(t, 0.88));
    const scallopedR = baseRadius * (1 + 0.14 * fluteWave * Math.pow(t, 1.15));
    const scale = scallopedR / r;

    pos.setX(i, x * scale);
    pos.setZ(i, z * scale);
    // Bough tips droop delicately at outer ridges
    pos.setY(i, y - 0.022 * fluteWave * Math.pow(t, 1.4));
  }

  geom.computeVertexNormals();
  return geom;
}

/**
 * Faceted 3D 5-point Bethlehem Star geometry for top of Bronze Christmas Tree Bookend
 */
function createFivePointStarGeometry(outerR: number, innerR: number, depth: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const points = 5;
  const ring: Array<[number, number]> = [];

  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (i * Math.PI) / points + Math.PI / 2;
    ring.push([Math.cos(angle) * r, Math.sin(angle) * r]);
  }

  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number
  ) => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  };

  for (let i = 0; i < ring.length; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    // Front facet
    pushTri(0, 0, depth, x0, y0, 0, x1, y1, 0);
    // Back facet
    pushTri(0, 0, -depth, x1, y1, 0, x0, y0, 0);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Organic pillowy snowdrift strip geometry for resting shelf & crown snow
 */
function createSnowdriftStripGeometry(
  lengthX: number,
  depthZ: number,
  maxHeight: number,
  seedOffset: number
): THREE.BufferGeometry {
  const segX = Math.max(18, Math.round(lengthX * 8));
  const segZ = 8;
  const geom = new THREE.BoxGeometry(lengthX, maxHeight, depthZ, segX, 2, segZ);
  const pos = geom.attributes.position;
  const halfX = lengthX / 2;
  const halfY = maxHeight / 2;
  const halfZ = depthZ / 2;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);

    const nx = x / Math.max(0.001, halfX); // -1..1
    const nz = z / Math.max(0.001, halfZ); // -1..1

    // Smooth dome taper at left/right & front/back edges so snow melts organically onto the wood
    const edgeTaperX = Math.cos(nx * Math.PI * 0.5);
    const edgeTaperZ = Math.cos(nz * Math.PI * 0.48);
    const dome = Math.max(0, edgeTaperX * edgeTaperZ);

    // Multi-frequency wind-sculpted drift undulations
    const wave =
      0.72 +
      0.18 * Math.sin(x * 2.1 + seedOffset) +
      0.12 * Math.cos(x * 4.7 - seedOffset * 1.4) +
      0.07 * Math.sin(z * 5.5 + x * 3.2);

    if (y > 0) {
      const sculptedTop = -halfY + maxHeight * Math.pow(dome, 0.58) * wave;
      pos.setY(i, Math.max(-halfY + 0.003, sculptedTop));
    } else {
      // Flat resting underside flush with shelf wood
      pos.setY(i, -halfY);
    }

    // Slightly organic front edge overhang wave
    pos.setZ(i, z + 0.018 * Math.sin(x * 2.6 + seedOffset) * (1 - Math.abs(nx)));
  }

  geom.translate(0, halfY, 0);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Interactive Sculpted Cast-Bronze Christmas Tree Bookend
 * Replaces the standard brass sphere/fin on ShelfBookend while Festive Skin is active.
 */
export const BronzeChristmasTreeBookend = React.memo(function BronzeChristmasTreeBookend({
  baseMat
}: {
  baseMat: THREE.MeshStandardMaterial;
}) {
  const paperBump = useMemo(() => getSharedPaperGrainBumpTexture(), []);

  const bronzeMats = useMemo(() => {
    const antiqueBronze = new THREE.MeshPhysicalMaterial({
      color: '#9e6b3b',
      metalness: 0.88,
      roughness: 0.30,
      clearcoat: 0.28,
      clearcoatRoughness: 0.30
    });
    const champagneBronze = new THREE.MeshPhysicalMaterial({
      color: '#dfb673',
      metalness: 0.93,
      roughness: 0.18,
      clearcoat: 0.35
    });
    const snowFrost = new THREE.MeshStandardMaterial({
      color: '#f3f2ee',
      bumpMap: paperBump,
      bumpScale: 0.008,
      roughness: 0.85,
      metalness: 0.02
    });
    return {
      antiqueBronze,
      champagneBronze,
      snowFrost,
      dispose: () => {
        antiqueBronze.dispose();
        champagneBronze.dispose();
        snowFrost.dispose();
      }
    };
  }, [paperBump]);

  const treeGeoms = useMemo(() => {
    const tier1 = createScallopedFirTierGeometry(0.28, 0.06, 0.38, 9);
    const tier2 = createScallopedFirTierGeometry(0.23, 0.05, 0.34, 9);
    const tier3 = createScallopedFirTierGeometry(0.175, 0.04, 0.30, 8);
    const tier4 = createScallopedFirTierGeometry(0.115, 0.012, 0.25, 7);
    const star = createFivePointStarGeometry(0.105, 0.044, 0.030);
    const plinthSnow = createSnowdriftStripGeometry(0.36, 0.28, 0.038, 2.4);
    return {
      tier1,
      tier2,
      tier3,
      tier4,
      star,
      plinthSnow,
      dispose: () => {
        tier1.dispose();
        tier2.dispose();
        tier3.dispose();
        tier4.dispose();
        star.dispose();
        plinthSnow.dispose();
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      bronzeMats.dispose();
      treeGeoms.dispose();
    };
  }, [bronzeMats, treeGeoms]);

  // Tiny cast-bronze ornament beads perched around the scalloped fir tiers
  const ornamentOffsets = useMemo(() => {
    const pts: Array<[number, number, number]> = [];
    const rings = [
      { y: 0.22, r: 0.245, count: 5, phase: 0.2 },
      { y: 0.49, r: 0.195, count: 5, phase: 0.85 },
      { y: 0.75, r: 0.145, count: 4, phase: 0.4 }
    ];
    for (const rg of rings) {
      for (let k = 0; k < rg.count; k++) {
        const a = (k / rg.count) * Math.PI * 2 + rg.phase;
        pts.push([Math.cos(a) * rg.r, rg.y, Math.sin(a) * rg.r]);
      }
    }
    return pts;
  }, []);

  const treeX = 0.29;
  const treeZ = 0.10;

  return (
    <>
      {/* Honed Dark Slate Base Plinth sized cleanly for the sculpted Bronze Tree */}
      <mesh position={[0.24, 0.035, 0]} material={baseMat} castShadow receiveShadow>
        <boxGeometry args={[0.52, 0.07, 1.15]} />
      </mesh>

      {/* Low-profile Vertical Bronze Book-Stop Spine Plate flush against the rightmost book */}
      <mesh position={[0.015, 0.42, -0.05]} material={bronzeMats.antiqueBronze} castShadow receiveShadow>
        <boxGeometry args={[0.038, 0.80, 0.86]} />
      </mesh>

      {/* Delicate dusting of snow on the stone plinth corner */}
      <mesh
        position={[0.31, 0.07, 0.36]}
        geometry={treeGeoms.plinthSnow}
        material={bronzeMats.snowFrost}
        receiveShadow
      />

      {/* Foundry-Cast Sculpted Bronze Christmas Tree */}
      <group position={[treeX, 0.07, treeZ]}>
        {/* Turned Bronze Pedestal Collar & Tree Trunk */}
        <mesh position={[0, 0.045, 0]} material={bronzeMats.antiqueBronze} castShadow>
          <cylinderGeometry args={[0.085, 0.11, 0.09, 16]} />
        </mesh>
        <mesh position={[0, 0.13, 0]} material={bronzeMats.antiqueBronze} castShadow>
          <cylinderGeometry args={[0.052, 0.064, 0.14, 14]} />
        </mesh>

        {/* 4 Layered Scalloped Evergreen Bronze Fir Tiers */}
        <mesh
          position={[0, 0.34, 0]}
          geometry={treeGeoms.tier1}
          material={bronzeMats.antiqueBronze}
          castShadow
          receiveShadow
        />
        <mesh
          position={[0, 0.60, 0]}
          rotation={[0, 0.35, 0]}
          geometry={treeGeoms.tier2}
          material={bronzeMats.antiqueBronze}
          castShadow
          receiveShadow
        />
        <mesh
          position={[0, 0.84, 0]}
          rotation={[0, 0.7, 0]}
          geometry={treeGeoms.tier3}
          material={bronzeMats.antiqueBronze}
          castShadow
          receiveShadow
        />
        <mesh
          position={[0, 1.05, 0]}
          rotation={[0, 1.05, 0]}
          geometry={treeGeoms.tier4}
          material={bronzeMats.antiqueBronze}
          castShadow
          receiveShadow
        />

        {/* Polished Champagne-Bronze Bauble Beads around the Fir Tiers */}
        {ornamentOffsets.map(([ox, oy, oz], idx) => (
          <mesh
            key={idx}
            position={[ox, oy, oz]}
            material={bronzeMats.champagneBronze}
            castShadow
          >
            <sphereGeometry args={[0.022, 10, 10]} />
          </mesh>
        ))}

        {/* Faceted 5-Point Bronze Bethlehem Star Finial */}
        <mesh
          position={[0, 1.25, 0]}
          geometry={treeGeoms.star}
          material={bronzeMats.champagneBronze}
          castShadow
        />
      </group>
    </>
  );
});

interface GarlandSwagConfig {
  yAnchor: number;
  zFront: number;
  xStart: number;
  xEnd: number;
  swags: number;
  sagDepth: number;
  boughScale: number;
}

const DARK_SNOW_COLOR = new THREE.Color('#dfd9cf');
const LIGHT_SNOW_COLOR = new THREE.Color('#f6f8fb');
const DARK_FLAKE_COLOR = new THREE.Color('#fff7ea');
const LIGHT_FLAKE_COLOR = new THREE.Color('#ffffff');
const BULB_LIT_COLOR = new THREE.Color('#ffe4a8');
const BULB_OFF_COLOR = new THREE.Color('#bfb4a3');

/**
 * Isolated Zero-Lag 3D Festive Holiday Skin Overlay
 * Renders:
 *  1. Lush evergreen pine garland with holly berries & metallic ornaments on the featured shelf & top crown
 *  2. Warm twinkling fairy string lights along the garland & middle shelf lip
 *  3. Organic sculpted snowdrifts resting on the shelves & crown ledge
 *  4. Gentle 3D falling snowflakes drifting across the library
 */
export const FestiveHolidaySkin = React.memo(function FestiveHolidaySkin({
  totalShelves,
  themeProgressRef,
  isHidden = false
}: {
  totalShelves: number;
  themeProgressRef: React.MutableRefObject<number>;
  isHidden?: boolean;
}) {
  const pineTex = useMemo(() => getSharedPineBoughTexture(), []);
  const paperBump = useMemo(() => getSharedPaperGrainBumpTexture(), []);
  const lightPoolTex = useMemo(() => getSharedLightPoolTexture(), []);
  const snowflakeTex = useMemo(() => getSharedSnowflakeTexture(), []);

  const topCrownY = ((totalShelves - 1) / 2) * SHELF_HEIGHT_GAP + 1.65;
  const midRow = Math.floor(totalShelves / 2);
  const featuredGarlandRow = Math.min(totalShelves - 1, midRow + 1);

  const featuredShelfY = (featuredGarlandRow - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25;
  const midShelfY = (midRow - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25;

  // Evaluate catenary-like swag curve at normalized u in [0..1]
  const evalSwagPoint = (cfg: GarlandSwagConfig, u: number, out: THREE.Vector3) => {
    const x = THREE.MathUtils.lerp(cfg.xStart, cfg.xEnd, u);
    const localU = (u * cfg.swags) % 1;
    const arch = Math.sin(localU * Math.PI);
    const y = cfg.yAnchor - arch * cfg.sagDepth;
    const z = cfg.zFront + arch * 0.065;
    return out.set(x, y, z);
  };

  // Precompute all instanced transforms for pine boughs, berries, baubles, fairy bulbs, and wire curves
  const festiveLayout = useMemo(() => {
    let seed = 20251225;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const swagsList: GarlandSwagConfig[] = [
      // Main visible shelf garland right above the middle shelf books!
      {
        yAnchor: featuredShelfY - 0.01,
        zFront: SHELF_DEPTH / 2 + 0.165,
        xStart: -SHELF_WIDTH / 2 + 0.32,
        xEnd: SHELF_WIDTH / 2 - 0.32,
        swags: 3,
        sagDepth: 0.27,
        boughScale: 1.05
      },
      // Top crown garland visible in zoomed-out / placement views
      {
        yAnchor: topCrownY + 0.04,
        zFront: SHELF_DEPTH / 2 + 0.23,
        xStart: -SHELF_WIDTH / 2 + 0.20,
        xEnd: SHELF_WIDTH / 2 - 0.20,
        swags: 3,
        sagDepth: 0.24,
        boughScale: 1.0
      }
    ];

    const pineMatrices: THREE.Matrix4[] = [];
    const berryMatrices: THREE.Matrix4[] = [];
    const goldBaubleMatrices: THREE.Matrix4[] = [];
    const redBaubleMatrices: THREE.Matrix4[] = [];
    const bulbPositions: THREE.Vector3[] = [];
    const bulbPhases: number[] = [];
    const coreGeometries: THREE.TubeGeometry[] = [];
    const wireGeometries: THREE.TubeGeometry[] = [];

    const dummy = new THREE.Object3D();
    const pt = new THREE.Vector3();
    const nextPt = new THREE.Vector3();
    const tangent = new THREE.Vector3();

    for (let sIdx = 0; sIdx < swagsList.length; sIdx++) {
      const cfg = swagsList[sIdx];
      const corePts: THREE.Vector3[] = [];
      const wirePts: THREE.Vector3[] = [];
      const steps = 136;

      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        evalSwagPoint(cfg, u, pt);
        evalSwagPoint(cfg, Math.min(1, u + 0.01), nextPt);
        tangent.subVectors(nextPt, pt).normalize();

        if (i % 4 === 0 || i === steps) {
          corePts.push(new THREE.Vector3(pt.x, pt.y, pt.z));
          const spiralY = Math.sin(i * 0.34) * 0.082 * cfg.boughScale;
          wirePts.push(new THREE.Vector3(pt.x, pt.y + spiralY, pt.z + 0.176 * cfg.boughScale));
        }

        // 5 lush feathered spruce needle sprigs per step wrapped around the evergreen core
        for (let t = 0; t < 5; t++) {
          const angle = i * 1.65 + (t * Math.PI * 2) / 5 + rand() * 0.48;
          const radialR = (0.056 + rand() * 0.054) * cfg.boughScale;
          dummy.position.set(
            pt.x + (rand() - 0.5) * 0.075,
            pt.y + Math.sin(angle) * radialR,
            pt.z + Math.cos(angle) * radialR * 0.92
          );
          dummy.rotation.set(
            Math.sin(angle) * 0.92 + (rand() - 0.5) * 0.45,
            (rand() - 0.5) * 1.15,
            Math.atan2(tangent.y, tangent.x) + Math.PI / 2 + (rand() - 0.5) * 0.9
          );
          const sc = (0.86 + rand() * 0.46) * cfg.boughScale;
          dummy.scale.set(sc * 0.86, sc * 1.44, sc * 0.86);
          dummy.updateMatrix();
          pineMatrices.push(dummy.matrix.clone());
        }

        // Clusters of 3 plump glossy crimson holly berries nestled on the outer boughs
        if (i > 2 && i < steps - 2 && i % 9 === 0) {
          const clusterSide = (Math.floor(i / 9) % 2 === 0 ? 1 : -1) * 0.042 * cfg.boughScale;
          for (let b = 0; b < 3; b++) {
            const ba = (b / 3) * Math.PI * 2 + i * 0.7;
            dummy.position.set(
              pt.x + Math.cos(ba) * 0.054,
              pt.y + Math.sin(ba) * 0.054 + clusterSide,
              pt.z + 0.192 * cfg.boughScale
            );
            dummy.rotation.set(0, 0, 0);
            const bs = (0.94 + rand() * 0.24) * cfg.boughScale;
            dummy.scale.setScalar(bs);
            dummy.updateMatrix();
            berryMatrices.push(dummy.matrix.clone());
          }
        }

        // Alternating metallic gold & ruby baubles perched along the lush garland
        if (i % 15 === 6) {
          const yOff = (i % 30 === 6 ? -0.084 : 0.054) * cfg.boughScale;
          dummy.position.set(pt.x, pt.y + yOff, pt.z + 0.172 * cfg.boughScale);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.setScalar((0.95 + rand() * 0.22) * cfg.boughScale);
          dummy.updateMatrix();
          if ((i + sIdx) % 2 === 0) {
            goldBaubleMatrices.push(dummy.matrix.clone());
          } else {
            redBaubleMatrices.push(dummy.matrix.clone());
          }
        }

        // Warm twinkling fairy light bulbs woven across the outer evergreen surface
        if (i % 5 === 2) {
          const bulbAngle = i * 0.85;
          bulbPositions.push(
            new THREE.Vector3(
              pt.x,
              pt.y + Math.sin(bulbAngle) * 0.098 * cfg.boughScale,
              pt.z + (0.198 + Math.cos(bulbAngle) * 0.018) * cfg.boughScale
            )
          );
          bulbPhases.push(rand() * Math.PI * 2);
        }
      }

      const coreCurve = new THREE.CatmullRomCurve3(corePts);
      coreGeometries.push(
        new THREE.TubeGeometry(coreCurve, 76, 0.076 * cfg.boughScale, 10, false)
      );

      const curve = new THREE.CatmullRomCurve3(wirePts);
      wireGeometries.push(new THREE.TubeGeometry(curve, 64, 0.009, 6, false));
    }

    // Delicate copper fairy string light strand along the Middle Shelf under-lip (right below the books!)
    const midWirePts: THREE.Vector3[] = [];
    const midBulbs = 21;
    const midSpanStart = -SHELF_WIDTH / 2 + 0.45;
    const midSpanEnd = SHELF_WIDTH / 2 - 0.45;
    for (let k = 0; k <= midBulbs; k++) {
      const u = k / midBulbs;
      const lx = THREE.MathUtils.lerp(midSpanStart, midSpanEnd, u);
      const gentleDip = Math.sin(((u * 5) % 1) * Math.PI) * 0.082;
      const ly = midShelfY - SHELF_THICKNESS / 2 - 0.048 - gentleDip;
      const lz = SHELF_DEPTH / 2 + 0.095;
      midWirePts.push(new THREE.Vector3(lx, ly + 0.022, lz - 0.012));
      bulbPositions.push(new THREE.Vector3(lx, ly, lz));
      bulbPhases.push(rand() * Math.PI * 2);
    }
    const midCurve = new THREE.CatmullRomCurve3(midWirePts);
    wireGeometries.push(new THREE.TubeGeometry(midCurve, 64, 0.008, 6, false));

    return {
      pineMatrices,
      berryMatrices,
      goldBaubleMatrices,
      redBaubleMatrices,
      bulbPositions,
      bulbPhases,
      coreGeometries,
      wireGeometries
    };
  }, [featuredShelfY, midShelfY, topCrownY]);

  // Sculpted resting snowdrifts across Top Crown & Shelf front outer lips/corners (never clipping book footprints!)
  const shelfSnowPatches = useMemo(() => {
    const patches: Array<{ pos: [number, number, number]; geom: THREE.BufferGeometry }> = [];

    // 1. Thick wintry snow blanket across the Top Crown Ledge
    patches.push({
      pos: [0, topCrownY + 0.28, 0.14],
      geom: createSnowdriftStripGeometry(SHELF_WIDTH + 0.44, SHELF_DEPTH + 0.08, 0.135, 1.1)
    });

    // 2. Organic snowdrifts nestled along the front bullnose lip & outer corners of each shelf
    for (let r = 0; r < totalShelves; r++) {
      const sy = (r - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 + SHELF_THICKNESS / 2;
      const frontLipZ = SHELF_DEPTH / 2 - 0.02;

      // Left & right shelf-end snowdrifts (tucked near the cabinet walls, outside centered book clusters)
      patches.push({
        pos: [-SHELF_WIDTH / 2 + 1.45, sy - 0.012, frontLipZ - 0.08],
        geom: createSnowdriftStripGeometry(2.55, 0.44, 0.095, r * 3.1 + 0.7)
      });
      patches.push({
        pos: [SHELF_WIDTH / 2 - 1.45, sy - 0.012, frontLipZ - 0.08],
        geom: createSnowdriftStripGeometry(2.55, 0.44, 0.095, r * 3.1 + 2.2)
      });

      // Soft sculpted snow mounds resting naturally along the front shelf lip (clear of book spines at z <= +0.86!)
      patches.push({
        pos: [-2.05, sy - 0.024, SHELF_DEPTH / 2 + 0.01],
        geom: createSnowdriftStripGeometry(1.75, 0.28, 0.074, r * 2.4 + 4.0)
      });
      patches.push({
        pos: [0.15, sy - 0.026, SHELF_DEPTH / 2 + 0.015],
        geom: createSnowdriftStripGeometry(1.35, 0.26, 0.064, r * 2.4 + 5.3)
      });
      patches.push({
        pos: [2.25, sy - 0.024, SHELF_DEPTH / 2 + 0.01],
        geom: createSnowdriftStripGeometry(1.55, 0.28, 0.070, r * 2.4 + 6.8)
      });
    }

    return patches;
  }, [topCrownY, totalShelves]);

  // 3D Falling Snowflakes Buffer (single GPU Points draw call!)
  const snowParticles = useMemo(() => {
    const count = 190;
    const positions = new Float32Array(count * 3);
    const speeds = new Float32Array(count);
    const swaySeeds = new Float32Array(count);

    let seed = 88421;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const yMin = -((totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 2.9;
    const yMax = topCrownY + 2.8;

    for (let i = 0; i < count; i++) {
      const isForeground = i % 5 === 0;
      // Keep most flakes at z = -0.4..+2.05 (right in front of shelves & blurred cleanly into bokeh during Spotlight!)
      // and outer peripheral foreground flakes at |x| > 2.2 so close-up reading text is never obstructed
      let x = (rand() - 0.5) * 18.0;
      const y = yMin + rand() * (yMax - yMin);
      let z = -0.4 + rand() * 2.45;
      if (isForeground) {
        z = 2.4 + rand() * 3.8;
        if (Math.abs(x) < 1.8) {
          x = (x >= 0 ? 1 : -1) * (1.8 + rand() * 5.0);
        }
      }

      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;
      speeds[i] = 0.26 + rand() * 0.36;
      swaySeeds[i] = rand() * Math.PI * 2;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return { geom, positions, speeds, swaySeeds, count, yMin, yMax };
  }, [topCrownY, totalShelves]);

  // Shared materials & base unit geometries for InstancedMeshes
  const skinAssets = useMemo(() => {
    const boughGeom = createScallopedFirTierGeometry(0.112, 0.016, 0.31, 6);
    const berryGeom = new THREE.SphereGeometry(0.050, 12, 12);
    const baubleGeom = new THREE.SphereGeometry(0.086, 14, 14);
    const bulbGeom = new THREE.SphereGeometry(0.052, 12, 12);
    const haloGeom = new THREE.PlaneGeometry(0.68, 0.68);

    const pineMat = new THREE.MeshStandardMaterial({
      map: pineTex,
      bumpMap: pineTex,
      bumpScale: 0.025,
      color: '#a8d1ae',
      roughness: 0.72,
      metalness: 0.02
    });

    const berryMat = new THREE.MeshPhysicalMaterial({
      color: '#cc1f28',
      roughness: 0.16,
      metalness: 0.06,
      clearcoat: 0.90
    });

    const goldBaubleMat = new THREE.MeshPhysicalMaterial({
      color: '#dfb46a',
      metalness: 0.88,
      roughness: 0.20,
      clearcoat: 0.35
    });

    const redBaubleMat = new THREE.MeshPhysicalMaterial({
      color: '#9e1c24',
      metalness: 0.72,
      roughness: 0.22,
      clearcoat: 0.55
    });

    const wireMat = new THREE.MeshStandardMaterial({
      color: '#2d2219',
      roughness: 0.52,
      metalness: 0.65
    });

    const bulbMat = new THREE.MeshStandardMaterial({
      color: '#cfc4b2',
      emissive: '#ffd280',
      emissiveIntensity: 1.5,
      roughness: 0.24,
      metalness: 0.08
    });

    const haloMat = new THREE.MeshBasicMaterial({
      map: lightPoolTex,
      color: '#ffcc78',
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide
    });

    const restingSnowMat = new THREE.MeshStandardMaterial({
      color: '#dfd9cf',
      bumpMap: paperBump,
      bumpScale: 0.016,
      roughness: 0.90,
      metalness: 0.01
    });

    const fallingSnowMat = new THREE.PointsMaterial({
      map: snowflakeTex,
      color: '#fff9ef',
      size: 0.17,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.84,
      depthWrite: false
    });

    return {
      boughGeom,
      berryGeom,
      baubleGeom,
      bulbGeom,
      haloGeom,
      pineMat,
      berryMat,
      goldBaubleMat,
      redBaubleMat,
      wireMat,
      bulbMat,
      haloMat,
      restingSnowMat,
      fallingSnowMat,
      dispose: () => {
        boughGeom.dispose();
        berryGeom.dispose();
        baubleGeom.dispose();
        bulbGeom.dispose();
        haloGeom.dispose();
        pineMat.dispose();
        berryMat.dispose();
        goldBaubleMat.dispose();
        redBaubleMat.dispose();
        wireMat.dispose();
        bulbMat.dispose();
        haloMat.dispose();
        restingSnowMat.dispose();
        fallingSnowMat.dispose();
      }
    };
  }, [pineTex, paperBump, lightPoolTex, snowflakeTex]);

  useEffect(() => {
    return () => {
      skinAssets.dispose();
      snowParticles.geom.dispose();
      festiveLayout.coreGeometries.forEach((g) => g.dispose());
      festiveLayout.wireGeometries.forEach((g) => g.dispose());
      shelfSnowPatches.forEach((p) => p.geom.dispose());
    };
  }, [skinAssets, snowParticles, festiveLayout, shelfSnowPatches]);

  const pineMeshRef = useRef<THREE.InstancedMesh>(null!);
  const berryMeshRef = useRef<THREE.InstancedMesh>(null!);
  const goldBaubleRef = useRef<THREE.InstancedMesh>(null!);
  const redBaubleRef = useRef<THREE.InstancedMesh>(null!);
  const bulbMeshRef = useRef<THREE.InstancedMesh>(null!);
  const haloMeshRef = useRef<THREE.InstancedMesh>(null!);
  const fairyFillLightRef = useRef<THREE.PointLight>(null!);

  // Seed static instanced matrices once on layout setup
  useEffect(() => {
    const applyMatrices = (mesh: THREE.InstancedMesh | null, list: THREE.Matrix4[]) => {
      if (!mesh) return;
      for (let i = 0; i < list.length; i++) {
        mesh.setMatrixAt(i, list[i]);
      }
      mesh.instanceMatrix.needsUpdate = true;
    };

    applyMatrices(pineMeshRef.current, festiveLayout.pineMatrices);
    applyMatrices(berryMeshRef.current, festiveLayout.berryMatrices);
    applyMatrices(goldBaubleRef.current, festiveLayout.goldBaubleMatrices);
    applyMatrices(redBaubleRef.current, festiveLayout.redBaubleMatrices);

    const dummy = new THREE.Object3D();
    if (bulbMeshRef.current && haloMeshRef.current) {
      for (let i = 0; i < festiveLayout.bulbPositions.length; i++) {
        const bp = festiveLayout.bulbPositions[i];
        dummy.position.copy(bp);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1.28, 1);
        dummy.updateMatrix();
        bulbMeshRef.current.setMatrixAt(i, dummy.matrix);

        dummy.position.set(bp.x, bp.y, bp.z + 0.025);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        haloMeshRef.current.setMatrixAt(i, dummy.matrix);
      }
      bulbMeshRef.current.instanceMatrix.needsUpdate = true;
      haloMeshRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [festiveLayout]);

  const haloDummy = useMemo(() => new THREE.Object3D(), []);
  const elapsedRef = useRef(0);

  useFrame((_, delta) => {
    if (isHidden) return;
    const dt = Math.min(delta, 0.05);
    elapsedRef.current += dt;
    const t = elapsedRef.current;
    const tp = themeProgressRef.current;

    // 1. Theme-aware snow & fairy bulb glow (warm golden twinkle in Dark Mode; unlit warm glass bulbs in Light Mode)
    const darkOnFactor = Math.max(0, 1 - tp * 1.25);
    skinAssets.restingSnowMat.color.lerpColors(DARK_SNOW_COLOR, LIGHT_SNOW_COLOR, tp);
    skinAssets.fallingSnowMat.color.lerpColors(DARK_FLAKE_COLOR, LIGHT_FLAKE_COLOR, tp);
    skinAssets.fallingSnowMat.opacity = THREE.MathUtils.lerp(0.86, 0.78, tp);

    const globalTwinkle = 0.88 + 0.12 * Math.sin(t * 1.8);
    skinAssets.bulbMat.color.lerpColors(BULB_OFF_COLOR, BULB_LIT_COLOR, darkOnFactor);
    skinAssets.bulbMat.emissiveIntensity = 1.85 * darkOnFactor * globalTwinkle;
    skinAssets.haloMat.opacity = 0.62 * darkOnFactor * globalTwinkle;
    skinAssets.haloMat.visible = skinAssets.haloMat.opacity > 0.01;

    if (fairyFillLightRef.current) {
      fairyFillLightRef.current.intensity = 0.85 * darkOnFactor * globalTwinkle;
    }

    // Gentle per-bulb twinkle scale breathing on halos (only while lit in dark theme)
    if (haloMeshRef.current && darkOnFactor > 0.02) {
      const count = festiveLayout.bulbPositions.length;
      for (let i = 0; i < count; i++) {
        const bp = festiveLayout.bulbPositions[i];
        const pulse = 0.78 + 0.30 * Math.sin(t * 2.1 + festiveLayout.bulbPhases[i]);
        haloDummy.position.set(bp.x, bp.y, bp.z + 0.025);
        haloDummy.scale.setScalar(pulse);
        haloDummy.updateMatrix();
        haloMeshRef.current.setMatrixAt(i, haloDummy.matrix);
      }
      haloMeshRef.current.instanceMatrix.needsUpdate = true;
    }

    // 2. Gentle drifting 3D snowflakes
    const posArr = snowParticles.positions;
    const spanY = snowParticles.yMax - snowParticles.yMin;
    for (let i = 0; i < snowParticles.count; i++) {
      const idx = i * 3;
      let ny = posArr[idx + 1] - snowParticles.speeds[i] * dt;
      let nx =
        posArr[idx] + Math.sin(t * 0.55 + snowParticles.swaySeeds[i]) * 0.16 * dt;

      if (ny < snowParticles.yMin) {
        ny += spanY;
      }
      if (nx > 9.2) nx = -9.2;
      else if (nx < -9.2) nx = 9.2;

      posArr[idx] = nx;
      posArr[idx + 1] = ny;
    }
    snowParticles.geom.attributes.position.needsUpdate = true;
  });

  return (
    <group visible={!isHidden}>
      {/* Warm Holiday Fairy-Light Ambient Bounce across the shelf */}
      <pointLight
        ref={fairyFillLightRef}
        position={[0, featuredShelfY - 0.15, 2.2]}
        color="#ffcf82"
        intensity={0.7}
        distance={9.5}
        decay={1.6}
      />

      {/* Dense Evergreen Garland Core Swags */}
      {festiveLayout.coreGeometries.map((cg, idx) => (
        <mesh
          key={`garland-core-${idx}`}
          geometry={cg}
          material={skinAssets.pineMat}
          castShadow
          receiveShadow
        />
      ))}

      {/* Copper Fairy Wire Strands */}
      {festiveLayout.wireGeometries.map((wg, idx) => (
        <mesh key={`wire-${idx}`} geometry={wg} material={skinAssets.wireMat} />
      ))}

      {/* Instanced Evergreen Pine Garland Boughs */}
      <instancedMesh
        ref={pineMeshRef}
        args={[skinAssets.boughGeom, skinAssets.pineMat, festiveLayout.pineMatrices.length]}
        castShadow
        receiveShadow
      />

      {/* Instanced Crimson Holly Berries */}
      <instancedMesh
        ref={berryMeshRef}
        args={[skinAssets.berryGeom, skinAssets.berryMat, festiveLayout.berryMatrices.length]}
      />

      {/* Instanced Champagne-Gold & Ruby Ornaments */}
      <instancedMesh
        ref={goldBaubleRef}
        args={[
          skinAssets.baubleGeom,
          skinAssets.goldBaubleMat,
          festiveLayout.goldBaubleMatrices.length
        ]}
        castShadow
      />
      <instancedMesh
        ref={redBaubleRef}
        args={[
          skinAssets.baubleGeom,
          skinAssets.redBaubleMat,
          festiveLayout.redBaubleMatrices.length
        ]}
        castShadow
      />

      {/* Instanced Fairy Light Micro-Bulbs & Soft Golden Glow Halos */}
      <instancedMesh
        ref={bulbMeshRef}
        args={[skinAssets.bulbGeom, skinAssets.bulbMat, festiveLayout.bulbPositions.length]}
      />
      <instancedMesh
        ref={haloMeshRef}
        args={[skinAssets.haloGeom, skinAssets.haloMat, festiveLayout.bulbPositions.length]}
      />

      {/* Sculpted Resting Snowdrifts on Top Crown & Shelves */}
      {shelfSnowPatches.map((patch, idx) => (
        <mesh
          key={`snow-patch-${idx}`}
          position={patch.pos}
          geometry={patch.geom}
          material={skinAssets.restingSnowMat}
          receiveShadow
        />
      ))}

      {/* Gentle Falling 3D Snowflakes */}
      <points geometry={snowParticles.geom} material={skinAssets.fallingSnowMat} />
    </group>
  );
});
