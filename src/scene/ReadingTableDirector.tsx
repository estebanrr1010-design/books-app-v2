import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { SavedBook } from '../db';
import {
  SHELF_THICKNESS,
  getBookDimensions,
  getBookcaseFloorY,
  getFoilColors,
  getInstantCoverSrc
} from '../books/bookUtils';
import { audioManager } from '../audio/SoundSystem';
import {
  getCachedBookGpuTextures,
  getSharedFloorAssets,
  getSharedLightPoolTexture,
  getSharedPaperGrainBumpTexture
} from './pbrAssets';
import { BookMesh } from './BookMesh';
import { getSharedPineBoughTexture } from './festiveSkinUtils';
import type { QualityProfile } from './devicePerformance';
import {
  createCurvedAlcoveGeometries,
  createSculptedArmchairGeometries,
  createTurbulentFireMaterial,
  getSharedCozyParlorPbrAssets,
  schedulePrewarmCozyParlorAssets
} from './cozyFireplaceAssets';
import {
  MAX_FLIP_SHEETS,
  createArchGuideLineGeometry,
  createDeformableFlipSheetGeometry,
  createDeformableFrontCoverGeometry,
  createRestingTopPageGeometry,
  createSculptedPageStackGeometry,
  createSheetArchRibGeometry,
  getSharedTablePageTextureSet,
  schedulePrewarmTablePageTextures,
  updateArchGuideLineGeometry,
  updateDeformableFlipSheetGeometry,
  updateDeformableFrontCoverGeometry,
  updateRestingTopPageGeometry,
  updateSculptedPageStackGeometry,
  updateSheetArchRibGeometryFromSheet,
  type BookOpeningLabSettings
} from './bookOpeningPhysics';

export type ReadingTableStage =
  | 'idle'
  | 'flying-to-table'
  | 'choosing-mode'
  | 'reading-active'
  | 'confirm-stop'
  | 'flying-to-shelf';

export type ChronometerMode = 'timer' | 'stopwatch';

export interface ReadingTableSessionSpec {
  sessionId: number;
  book: SavedBook;
  shelfPos: [number, number, number];
  shelfLeanZ: number;
  startPos: [number, number, number];
  startQuat: [number, number, number, number];
  startScale: number;
}

// Definitive user-calibrated camera multipliers
const DEFINITIVE_FLIGHT_SCALE = 0.65;
const DEFINITIVE_CHOICE_SCALE = 0.90;
const DEFINITIVE_READING_SCALE = 0.85;

const DARK_TABLE_WOOD = new THREE.Color('#704f38');
const LIGHT_TABLE_WOOD = new THREE.Color('#e2ccb0');
const DARK_TABLE_TRIM = new THREE.Color('#5a3e2b');
const LIGHT_TABLE_TRIM = new THREE.Color('#cfaF8b');
const DARK_BLOTTER = new THREE.Color('#231e1a');
const LIGHT_BLOTTER = new THREE.Color('#342c26');
const DARK_STUDY_WAINSCOT = new THREE.Color('#7a5338');
const LIGHT_STUDY_WAINSCOT = new THREE.Color('#b88e68');
const DARK_STUDY_WALL = new THREE.Color('#68452d');
const LIGHT_STUDY_WALL = new THREE.Color('#a87f5a');
const DARK_MANTEL_WOOD = new THREE.Color('#6e482f');
const LIGHT_MANTEL_WOOD = new THREE.Color('#a67c56');
const DARK_ARMCHAIR_LEATHER = new THREE.Color('#a86840');
const LIGHT_ARMCHAIR_LEATHER = new THREE.Color('#ba764c');
const DARK_PARLOR_FLOOR = new THREE.Color('#5a402c');
const LIGHT_PARLOR_FLOOR = new THREE.Color('#ccb396');
const STUDY_BULB_LIT = new THREE.Color('#ffe3a6');
const STUDY_BULB_OFF = new THREE.Color('#c2b7a6');
const LAMP_SHADE_ON = new THREE.Color('#f7d89c');
const LAMP_SHADE_OFF = new THREE.Color('#e5ddd0');
const LAMP_BULB_ON = new THREE.Color('#fff5d6');
const LAMP_BULB_OFF = new THREE.Color('#cfc8bc');
const HEARTH_LIGHT_COLOR = new THREE.Color('#ff8c38');
const STUDY_FILL_COLOR = new THREE.Color('#ffe2b8');

const DOF_PASS_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.999, 1.0);
  }
`;

const DOF_HORIZ_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uInputTex;
  uniform float uStepX;
  uniform int uTapCount;
  varying vec2 vUv;

  vec3 warmCompressHDR(vec3 c) {
    float peak = max(c.r, max(c.g, c.b));
    return c / (1.0 + max(0.0, peak - 2.65) * 0.34);
  }

  void main() {
    vec3 acc = warmCompressHDR(texture2D(uInputTex, vUv).rgb);
    float wSum = 1.0;
    float tf = float(max(uTapCount, 2));
    float sigma2 = max(3.6, tf * tf * 0.26);

    // Adjacent taps stay <= 1.46 texels apart so hardware bilinear filtering blends 100% seamlessly (zero grid lines)!
    for (int i = 1; i <= 8; i++) {
      if (i > uTapCount) break;
      float fi = float(i);
      float off = (fi * 1.46 - 0.32) * uStepX;
      float w = exp(-(fi * fi) / sigma2) * 2.0;
      acc += warmCompressHDR(texture2D(uInputTex, vec2(clamp(vUv.x + off, 0.002, 0.998), vUv.y)).rgb) * w;
      acc += warmCompressHDR(texture2D(uInputTex, vec2(clamp(vUv.x - off, 0.002, 0.998), vUv.y)).rgb) * w;
      wSum += w * 2.0;
    }

    gl_FragColor = vec4(acc / wSum, 1.0);
  }
`;

const DOF_COMPOSITE_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uHorizTex;
  uniform float uStepY;
  uniform int uTapCount;
  varying vec2 vUv;

  void main() {
    vec3 acc = texture2D(uHorizTex, vUv).rgb;
    float wSum = 1.0;
    float tf = float(max(uTapCount, 2));
    float sigma2 = max(3.6, tf * tf * 0.26);

    for (int i = 1; i <= 8; i++) {
      if (i > uTapCount) break;
      float fi = float(i);
      float off = (fi * 1.46 - 0.32) * uStepY;
      float w = exp(-(fi * fi) / sigma2) * 2.0;
      acc += texture2D(uHorizTex, vec2(vUv.x, clamp(vUv.y + off, 0.002, 0.998))).rgb * w;
      acc += texture2D(uHorizTex, vec2(vUv.x, clamp(vUv.y - off, 0.002, 0.998))).rgb * w;
      wSum += w * 2.0;
    }

    gl_FragColor = vec4(acc / wSum, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// Neutral main shelf focus target
const VEC_SHELF_NEUTRAL_LOOK = new THREE.Vector3(0, 0, 0);

// Cozy study room table distance across from the bookcase (hidden while idle on the main shelf!)
const TABLE_CENTER_Z = 16.4;
const TABLE_SURFACE_OFFSET_Y = 3.02;

function smootherstep01(x: number): number {
  const t = THREE.MathUtils.clamp(x, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function easeInOutCubic(x: number): number {
  const t = THREE.MathUtils.clamp(x, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function smoothstepRange(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / Math.max(0.0001, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function evalCubicBezier(
  out: THREE.Vector3,
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  p2: THREE.Vector3,
  p3: THREE.Vector3,
  t: number
) {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;

  out.set(
    uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
    uuu * p0.z + 3 * uu * t * p1.z + 3 * u * tt * p2.z + ttt * p3.z
  );
}

// Module-cached procedural PBR textures for realistic joined-plank hardwood desk,
// stitched pebble-grain saddle leather blotter, woven linen lamp shade, spun brass,
// and horizontal stacked paper-leaf page edges (generated ONCE at zero runtime cost!).
let cachedStudyTableAssets: {
  deskWoodMap: THREE.CanvasTexture;
  deskWoodBump: THREE.CanvasTexture;
  deskWoodRough: THREE.CanvasTexture;
  leatherMap: THREE.CanvasTexture;
  leatherBump: THREE.CanvasTexture;
  shadeMap: THREE.CanvasTexture;
  shadeBump: THREE.CanvasTexture;
  horizPagesMap: THREE.CanvasTexture;
  horizPagesBump: THREE.CanvasTexture;
  brassRough: THREE.CanvasTexture;
} | null = null;

function getSharedStudyTableAssets() {
  if (cachedStudyTableAssets) return cachedStudyTableAssets;

  // deterministic pseudo-random helper so textures look artisanal and consistent
  let seed = 4219;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // 1. JOINED WIDE-PLANK HARDWOOD TABLETOP (1024x1024)
  const wCol = document.createElement('canvas');
  wCol.width = 1024;
  wCol.height = 1024;
  const cWC = wCol.getContext('2d')!;

  const wBmp = document.createElement('canvas');
  wBmp.width = 1024;
  wBmp.height = 1024;
  const cWB = wBmp.getContext('2d')!;
  cWB.fillStyle = '#808080';
  cWB.fillRect(0, 0, 1024, 1024);

  const wRgh = document.createElement('canvas');
  wRgh.width = 1024;
  wRgh.height = 1024;
  const cWR = wRgh.getContext('2d')!;
  cWR.fillStyle = '#787878';
  cWR.fillRect(0, 0, 1024, 1024);

  const plankCount = 6;
  const plankH = 1024 / plankCount;
  for (let p = 0; p < plankCount; p++) {
    const y0 = p * plankH;
    const toneShift = (rand() - 0.5) * 18;
    const baseR = Math.round(186 + toneShift);
    const baseG = Math.round(154 + toneShift * 0.85);
    const baseB = Math.round(122 + toneShift * 0.7);
    cWC.fillStyle = `rgb(${baseR},${baseG},${baseB})`;
    cWC.fillRect(0, y0, 1024, plankH + 1);

    // Organic cathedral grain waves & wood pores running horizontally along the tabletop width
    const phase = rand() * Math.PI * 2;
    const freq = 0.005 + rand() * 0.004;
    for (let i = 0; i < 140; i++) {
      const ly = y0 + rand() * plankH;
      const alpha = 0.03 + rand() * 0.075;
      const dark = rand() > 0.32;
      cWC.strokeStyle = dark
        ? `rgba(74, 48, 28, ${alpha})`
        : `rgba(232, 206, 175, ${alpha * 0.65})`;
      cWC.lineWidth = 0.8 + rand() * 2.4;
      cWC.beginPath();
      for (let x = 0; x <= 1024; x += 32) {
        const wave = Math.sin(x * freq + phase + i * 0.17) * (3.5 + (i % 5));
        const py = THREE.MathUtils.clamp(ly + wave, y0 + 1, y0 + plankH - 1);
        if (x === 0) cWC.moveTo(x, py);
        else cWC.lineTo(x, py);
      }
      cWC.stroke();

      // Matching wood-pore micro-grooves in bump & roughness maps
      cWB.strokeStyle = dark ? 'rgba(48,48,48,0.22)' : 'rgba(175,175,175,0.14)';
      cWB.lineWidth = 1.1;
      cWB.stroke();

      cWR.strokeStyle = dark ? 'rgba(165,165,165,0.18)' : 'rgba(95,95,95,0.15)';
      cWR.lineWidth = 1.4;
      cWR.stroke();
    }

    // Fine hardwood vessel pores
    for (let k = 0; k < 240; k++) {
      const px = rand() * 1000;
      const py = y0 + 3 + rand() * (plankH - 6);
      const pw = 8 + rand() * 26;
      cWC.fillStyle = 'rgba(58, 36, 20, 0.08)';
      cWC.fillRect(px, py, pw, 1.1);
      cWB.fillStyle = 'rgba(30, 30, 30, 0.35)';
      cWB.fillRect(px, py, pw, 1.1);
    }

    // Subtle beveled plank seam line
    if (p > 0) {
      cWC.fillStyle = 'rgba(42, 26, 14, 0.34)';
      cWC.fillRect(0, y0 - 1, 1024, 2);
      cWC.fillStyle = 'rgba(235, 210, 180, 0.12)';
      cWC.fillRect(0, y0 + 1, 1024, 1.2);
      cWB.fillStyle = 'rgb(28,28,28)';
      cWB.fillRect(0, y0 - 1, 1024, 2.5);
    }
  }

  // Subtle hand-rubbed satin edge patina vignette around the desktop perimeter
  const edgeVig = cWC.createRadialGradient(512, 512, 290, 512, 512, 710);
  edgeVig.addColorStop(0, 'rgba(255, 245, 230, 0.04)');
  edgeVig.addColorStop(0.75, 'rgba(50, 32, 18, 0.03)');
  edgeVig.addColorStop(1, 'rgba(36, 22, 12, 0.22)');
  cWC.fillStyle = edgeVig;
  cWC.fillRect(0, 0, 1024, 1024);

  const deskWoodMap = new THREE.CanvasTexture(wCol);
  deskWoodMap.colorSpace = THREE.SRGBColorSpace;
  deskWoodMap.anisotropy = 8;
  const deskWoodBump = new THREE.CanvasTexture(wBmp);
  const deskWoodRough = new THREE.CanvasTexture(wRgh);

  // 2. STITCHED PEBBLE-GRAIN SADDLE LEATHER DESK BLOTTER (512x512)
  const lCol = document.createElement('canvas');
  lCol.width = 512;
  lCol.height = 512;
  const cLC = lCol.getContext('2d')!;
  cLC.fillStyle = '#d8d0c5'; // neutral base tinted by material color
  cLC.fillRect(0, 0, 512, 512);

  const lBmp = document.createElement('canvas');
  lBmp.width = 512;
  lBmp.height = 512;
  const cLB = lBmp.getContext('2d')!;
  cLB.fillStyle = '#808080';
  cLB.fillRect(0, 0, 512, 512);

  // Organic pebble leather cells
  for (let i = 0; i < 4200; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const r = 1.1 + rand() * 2.1;
    cLB.fillStyle = rand() > 0.45 ? 'rgba(175,175,175,0.28)' : 'rgba(42,42,42,0.28)';
    cLB.beginPath();
    cLB.arc(x, y, r, 0, Math.PI * 2);
    cLB.fill();

    cLC.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.035)';
    cLC.fillRect(x, y, 2, 2);
  }

  // Blind-debossed inner groove & warm saddle-stitched perimeter thread
  cLB.strokeStyle = 'rgb(32,32,32)';
  cLB.lineWidth = 3;
  cLB.strokeRect(14, 18, 512 - 28, 512 - 36);

  cLC.strokeStyle = 'rgba(0, 0, 0, 0.28)';
  cLC.lineWidth = 2.5;
  cLC.strokeRect(14, 18, 512 - 28, 512 - 36);

  // Crisp cream-gold saddle stitches along the recessed groove!
  cLC.save();
  cLC.strokeStyle = 'rgba(232, 204, 158, 0.62)';
  cLC.lineWidth = 2.0;
  cLC.lineCap = 'round';
  cLC.setLineDash([5.5, 5.5]);
  cLC.strokeRect(14, 18, 512 - 28, 512 - 36);
  cLC.restore();

  const leatherMap = new THREE.CanvasTexture(lCol);
  leatherMap.colorSpace = THREE.SRGBColorSpace;
  leatherMap.anisotropy = 4;
  const leatherBump = new THREE.CanvasTexture(lBmp);

  // 3. WOVEN LINEN / PLEATED PARCHMENT LAMP SHADE (512x256)
  const sCol = document.createElement('canvas');
  sCol.width = 512;
  sCol.height = 256;
  const cSC = sCol.getContext('2d')!;
  const shadeGrad = cSC.createLinearGradient(0, 0, 0, 256);
  shadeGrad.addColorStop(0, '#ddd3c2');
  shadeGrad.addColorStop(0.52, '#fff9ec');
  shadeGrad.addColorStop(1, '#e7decb');
  cSC.fillStyle = shadeGrad;
  cSC.fillRect(0, 0, 512, 256);

  const sBmp = document.createElement('canvas');
  sBmp.width = 512;
  sBmp.height = 256;
  const cSB = sBmp.getContext('2d')!;
  cSB.fillStyle = '#808080';
  cSB.fillRect(0, 0, 512, 256);

  // Subtle vertical pleated ribs & horizontal linen weave
  for (let x = 0; x < 512; x += 8) {
    cSC.fillStyle = 'rgba(95, 72, 45, 0.045)';
    cSC.fillRect(x, 0, 2, 256);
    cSB.fillStyle = 'rgba(165, 165, 165, 0.35)';
    cSB.fillRect(x, 0, 3, 256);
    cSB.fillStyle = 'rgba(55, 55, 55, 0.32)';
    cSB.fillRect(x + 3, 0, 2, 256);
  }
  for (let y = 0; y < 256; y += 3) {
    cSC.fillStyle = y % 6 === 0 ? 'rgba(110, 86, 58, 0.03)' : 'rgba(255, 255, 255, 0.03)';
    cSC.fillRect(0, y, 512, 1);
    cSB.fillStyle = 'rgba(120, 120, 120, 0.18)';
    cSB.fillRect(0, y, 512, 1);
  }

  const shadeMap = new THREE.CanvasTexture(sCol);
  shadeMap.colorSpace = THREE.SRGBColorSpace;
  const shadeBump = new THREE.CanvasTexture(sBmp);

  // 4. HORIZONTAL STACKED PAPER-LEAF PAGE EDGES (512x256)
  const pCol = document.createElement('canvas');
  pCol.width = 512;
  pCol.height = 256;
  const cPC = pCol.getContext('2d')!;
  cPC.fillStyle = '#f6efe0';
  cPC.fillRect(0, 0, 512, 256);

  const pBmp = document.createElement('canvas');
  pBmp.width = 512;
  pBmp.height = 256;
  const cPB = pBmp.getContext('2d')!;
  cPB.fillStyle = '#808080';
  cPB.fillRect(0, 0, 512, 256);

  for (let y = 0; y < 256; y += 2) {
    const shade = 0.04 + rand() * 0.15;
    cPC.fillStyle = `rgba(98, 76, 48, ${shade})`;
    cPC.fillRect(0, y, 512, 1);

    const bv = Math.floor(105 + rand() * 120);
    cPB.fillStyle = `rgb(${bv},${bv},${bv})`;
    cPB.fillRect(0, y, 512, 1);
    cPB.fillStyle = 'rgb(40,40,40)';
    cPB.fillRect(0, y + 1, 512, 1);
  }
  const pageEdgeVig = cPC.createLinearGradient(0, 0, 512, 0);
  pageEdgeVig.addColorStop(0, 'rgba(65, 48, 28, 0.16)');
  pageEdgeVig.addColorStop(0.14, 'rgba(65, 48, 28, 0)');
  pageEdgeVig.addColorStop(0.86, 'rgba(65, 48, 28, 0)');
  pageEdgeVig.addColorStop(1, 'rgba(65, 48, 28, 0.14)');
  cPC.fillStyle = pageEdgeVig;
  cPC.fillRect(0, 0, 512, 256);

  const horizPagesMap = new THREE.CanvasTexture(pCol);
  horizPagesMap.colorSpace = THREE.SRGBColorSpace;
  const horizPagesBump = new THREE.CanvasTexture(pBmp);

  // 5. SPUN BRUSHED BRASS ROUGHNESS MAP (256x256)
  const bRgh = document.createElement('canvas');
  bRgh.width = 256;
  bRgh.height = 256;
  const cBR = bRgh.getContext('2d')!;
  cBR.fillStyle = '#5c5c5c';
  cBR.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y++) {
    const v = Math.floor(70 + rand() * 48);
    cBR.fillStyle = `rgb(${v},${v},${v})`;
    cBR.fillRect(0, y, 256, 1);
  }
  const brassRough = new THREE.CanvasTexture(bRgh);

  cachedStudyTableAssets = {
    deskWoodMap,
    deskWoodBump,
    deskWoodRough,
    leatherMap,
    leatherBump,
    shadeMap,
    shadeBump,
    horizPagesMap,
    horizPagesBump,
    brassRough
  };
  return cachedStudyTableAssets;
}

// Turned multi-step ogee brass lamp base & flared empire lamp shade LatheGeometries
function createTurnedLampGeometries() {
  // 1. Stepped turned brass base profile
  const basePts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, 0.0),
    new THREE.Vector2(0.48, 0.0),
    new THREE.Vector2(0.48, 0.026),
    new THREE.Vector2(0.44, 0.044),
    new THREE.Vector2(0.39, 0.052),
    new THREE.Vector2(0.34, 0.085),
    new THREE.Vector2(0.22, 0.105),
    new THREE.Vector2(0.15, 0.135),
    new THREE.Vector2(0.085, 0.165),
    new THREE.Vector2(0.052, 0.21),
    new THREE.Vector2(0.042, 0.22)
  ];
  const baseGeom = new THREE.LatheGeometry(basePts, 36);
  baseGeom.computeVertexNormals();

  // 2. Smoothly curved empire/bell lamp shade profile
  const shadePts: THREE.Vector2[] = [];
  const steps = 14;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps; // 0 = bottom wide lip (-0.23), 1 = top brass gallery (+0.23)
    const y = -0.23 + u * 0.46;
    // Gentle inward bell curve
    const r = THREE.MathUtils.lerp(0.55, 0.165, Math.pow(u, 0.86));
    shadePts.push(new THREE.Vector2(r, y));
  }
  const shadeGeom = new THREE.LatheGeometry(shadePts, 40);
  shadeGeom.computeVertexNormals();

  return { baseGeom, shadeGeom };
}

/**
 * Lightweight outer director shell:
 * - While idle on the main shelf, mounts ONLY the 3 zero-intensity constant-count pointLights
 *   (so clicking Timer NEVER recompiles main-shelf shaders!) and schedules idle background texture prewarm.
 * - Lazily mounts the 180-mesh parlor/table scene & DoF render targets only when a table session starts!
 */
export const ReadingTableDirector = React.memo(function ReadingTableDirector(props: {
  session: ReadingTableSessionSpec | null;
  stage: ReadingTableStage;
  totalShelves: number;
  neutralCamZ?: number;
  isFestive?: boolean;
  quality?: QualityProfile;
  labSettings?: BookOpeningLabSettings;
  themeProgressRef: React.MutableRefObject<number>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  controlsRef: React.RefObject<any>;
  onFlightToTableComplete: () => void;
  onSelectMode: (mode: ChronometerMode) => void;
  onFlightToShelfComplete: () => void;
}) {
  const [hasActivatedScene, setHasActivatedScene] = useState<boolean>(
    () => props.stage !== 'idle' || Boolean(props.labSettings?.enabled)
  );

  useEffect(() => {
    schedulePrewarmTablePageTextures();
    schedulePrewarmCozyParlorAssets();
  }, []);

  useEffect(() => {
    if ((props.stage !== 'idle' || props.labSettings?.enabled) && !hasActivatedScene) {
      setHasActivatedScene(true);
    }
  }, [props.stage, props.labSettings?.enabled, hasActivatedScene]);

  const floorY = getBookcaseFloorY(props.totalShelves);
  const tableTopY = floorY + TABLE_SURFACE_OFFSET_Y;

  if (!hasActivatedScene && props.stage === 'idle' && !props.labSettings?.enabled) {
    return (
      <>
        <pointLight
          position={[-1.56, tableTopY + 1.48, TABLE_CENTER_Z + 0.58]}
          color="#ffc876"
          intensity={0}
          distance={10.5}
          decay={1.55}
        />
        <pointLight
          position={[-0.50, floorY + 2.15, 25.47]}
          color="#ff8c38"
          intensity={0}
          distance={24}
          decay={1.28}
        />
        <pointLight
          position={[1.1, floorY + 11.4, 19.6]}
          color="#ffecd2"
          intensity={0}
          distance={32}
          decay={1.24}
        />
      </>
    );
  }

  return <ReadingTableActiveScene {...props} />;
});

const ReadingTableActiveScene = React.memo(function ReadingTableActiveScene({
  session,
  stage,
  totalShelves,
  neutralCamZ = 9.94,
  isFestive = false,
  quality,
  labSettings,
  themeProgressRef,
  controlsRef,
  onFlightToTableComplete,
  onSelectMode,
  onFlightToShelfComplete
}: {
  session: ReadingTableSessionSpec | null;
  stage: ReadingTableStage;
  totalShelves: number;
  neutralCamZ?: number;
  isFestive?: boolean;
  quality?: QualityProfile;
  labSettings?: BookOpeningLabSettings;
  themeProgressRef: React.MutableRefObject<number>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  controlsRef: React.RefObject<any>;
  onFlightToTableComplete: () => void;
  onSelectMode: (mode: ChronometerMode) => void;
  onFlightToShelfComplete: () => void;
}) {
  const shadowsEnabled = quality?.shadowsEnabled ?? true;
  const dofSamples = quality?.dofSamples ?? 0;
  const dofMaxDim = quality?.dofMaxDim ?? 520;
  const dofStaticFps = quality?.dofStaticFps ?? 28;
  const dofTaps = quality?.dofTapsPerSide ?? 6;
  const fireSheetCount = quality?.fireSheetCount ?? 3;
  const sparkCount = quality?.sparkCount ?? 10;

  const studyAssets = useMemo(() => getSharedStudyTableAssets(), []);
  const parlorPbr = useMemo(() => getSharedCozyParlorPbrAssets(), []);
  const floorAssets = useMemo(() => getSharedFloorAssets(), []);
  const paperBump = useMemo(() => getSharedPaperGrainBumpTexture(), []);
  const lightPoolTex = useMemo(() => getSharedLightPoolTexture(), []);
  const lampGeoms = useMemo(() => createTurnedLampGeometries(), []);
  const armchairGeoms = useMemo(() => createSculptedArmchairGeometries(), []);
  const alcoveGeoms = useMemo(
    () => createCurvedAlcoveGeometries(17.55, 7.85, 10.15, 4.05, 10.5),
    []
  );

  useEffect(() => {
    return () => {
      lampGeoms.baseGeom.dispose();
      lampGeoms.shadeGeom.dispose();
      armchairGeoms.dispose();
      alcoveGeoms.dispose();
    };
  }, [lampGeoms, armchairGeoms, alcoveGeoms]);

  const floorY = getBookcaseFloorY(totalShelves);
  const tableTopY = floorY + TABLE_SURFACE_OFFSET_Y;

  const tableMats = useMemo(() => {
    const tableWood = new THREE.MeshStandardMaterial({
      map: studyAssets.deskWoodMap,
      bumpMap: studyAssets.deskWoodBump,
      bumpScale: 0.018,
      roughnessMap: studyAssets.deskWoodRough,
      color: DARK_TABLE_WOOD.clone(),
      roughness: 0.40,
      metalness: 0.02
    });

    const tableTrim = new THREE.MeshStandardMaterial({
      map: studyAssets.deskWoodMap,
      bumpMap: studyAssets.deskWoodBump,
      bumpScale: 0.012,
      roughnessMap: studyAssets.deskWoodRough,
      color: DARK_TABLE_TRIM.clone(),
      roughness: 0.34,
      metalness: 0.04
    });

    const blotterMat = new THREE.MeshStandardMaterial({
      map: studyAssets.leatherMap,
      bumpMap: studyAssets.leatherBump,
      bumpScale: 0.012,
      color: DARK_BLOTTER.clone(),
      roughness: 0.80,
      metalness: 0.03
    });

    const brassMat = new THREE.MeshStandardMaterial({
      color: '#c4a26e',
      roughnessMap: studyAssets.brassRough,
      metalness: 0.88,
      roughness: 0.24
    });

    const darkFeltMat = new THREE.MeshStandardMaterial({
      color: '#171412',
      roughness: 0.95,
      metalness: 0.0
    });

    const lampShadeMat = new THREE.MeshStandardMaterial({
      map: studyAssets.shadeMap,
      bumpMap: studyAssets.shadeBump,
      bumpScale: 0.008,
      color: LAMP_SHADE_ON.clone(),
      emissive: new THREE.Color('#ffbe6b'),
      emissiveMap: studyAssets.shadeMap,
      emissiveIntensity: 0.50,
      roughness: 0.46,
      metalness: 0.04,
      side: THREE.DoubleSide
    });

    const lampInnerLinerMat = new THREE.MeshStandardMaterial({
      color: '#fff4dc',
      emissive: new THREE.Color('#ffd38a'),
      emissiveIntensity: 0.85,
      roughness: 0.32,
      side: THREE.BackSide
    });

    const lampBulbMat = new THREE.MeshBasicMaterial({
      color: LAMP_BULB_ON.clone()
    });

    const lampPoolMat = new THREE.MeshBasicMaterial({
      map: lightPoolTex,
      color: '#ffd48e',
      transparent: true,
      opacity: 0.46,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    const shadowMat = new THREE.MeshBasicMaterial({
      map: floorAssets.rectContactShadow,
      transparent: true,
      opacity: 0.65,
      depthWrite: false
    });

    // Fast satin MeshStandardMaterials for blurred parlor backdrop (55% lighter GPU fragment cost & 0 physical shader stalls on Timer click!)
    const parlorFloorMat = new THREE.MeshStandardMaterial({
      map: floorAssets.floorMap,
      bumpMap: floorAssets.floorBump,
      bumpScale: 0.024,
      roughnessMap: floorAssets.floorRoughness,
      color: DARK_PARLOR_FLOOR.clone(),
      roughness: 0.38,
      metalness: 0.03
    });

    const studyWainscotMat = new THREE.MeshStandardMaterial({
      map: parlorPbr.boiserieMap,
      normalMap: parlorPbr.boiserieNormal,
      normalScale: new THREE.Vector2(0.75, 0.75),
      color: DARK_STUDY_WAINSCOT.clone(),
      roughness: 0.48,
      metalness: 0.02,
      side: THREE.DoubleSide
    });

    const studyUpperWallMat = new THREE.MeshStandardMaterial({
      map: parlorPbr.boiserieMap,
      normalMap: parlorPbr.boiserieNormal,
      normalScale: new THREE.Vector2(0.68, 0.68),
      color: DARK_STUDY_WALL.clone(),
      roughness: 0.68,
      metalness: 0.01,
      side: THREE.DoubleSide
    });

    const mantelWoodMat = new THREE.MeshStandardMaterial({
      map: studyAssets.deskWoodMap,
      bumpMap: studyAssets.deskWoodBump,
      bumpScale: 0.022,
      roughnessMap: studyAssets.deskWoodRough,
      color: DARK_MANTEL_WOOD.clone(),
      emissive: new THREE.Color('#2a1205'),
      emissiveIntensity: 0.16,
      roughness: 0.34,
      metalness: 0.04
    });

    const maroonRugMat = new THREE.MeshStandardMaterial({
      map: parlorPbr.rugMap,
      normalMap: parlorPbr.rugNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: parlorPbr.rugRough,
      color: '#c43844',
      roughness: 0.92,
      metalness: 0.0
    });

    const rugFringeMat = new THREE.MeshStandardMaterial({
      color: '#dfd0b4',
      bumpMap: paperBump,
      bumpScale: 0.015,
      roughness: 0.90
    });

    const hearthStoneMat = new THREE.MeshStandardMaterial({
      map: parlorPbr.stoneMap,
      normalMap: parlorPbr.stoneNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: parlorPbr.stoneRough,
      color: '#b29b88',
      emissive: new THREE.Color('#3b1807'),
      emissiveIntensity: 0.18,
      roughness: 0.78,
      metalness: 0.02
    });

    const fireboxBrickMat = new THREE.MeshStandardMaterial({
      map: parlorPbr.stoneMap,
      normalMap: parlorPbr.stoneNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      color: '#1b130f',
      emissive: new THREE.Color('#5c1f06'),
      emissiveIntensity: 0.55,
      roughness: 0.92
    });

    const castIronMat = new THREE.MeshStandardMaterial({
      color: '#1e1b19',
      roughnessMap: studyAssets.brassRough,
      roughness: 0.44,
      metalness: 0.78
    });

    const charredLogMat = new THREE.MeshStandardMaterial({
      map: parlorPbr.barkMap,
      normalMap: parlorPbr.barkNormal,
      normalScale: new THREE.Vector2(0.9, 0.9),
      emissiveMap: parlorPbr.barkEmissive,
      emissive: new THREE.Color('#ff6e1a'),
      emissiveIntensity: 1.55,
      color: '#3b281c',
      roughness: 0.88
    });

    const splitLogEndMat = new THREE.MeshStandardMaterial({
      color: '#c29666',
      bumpMap: studyAssets.deskWoodBump,
      bumpScale: 0.022,
      roughness: 0.80
    });

    const emberBedMat = new THREE.MeshBasicMaterial({
      map: parlorPbr.coalBedMap,
      color: '#ff8a36',
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    const fireShaderMats = [
      createTurbulentFireMaterial(0.17, 2.25),
      createTurbulentFireMaterial(1.43, 2.05),
      createTurbulentFireMaterial(2.89, 2.15),
      createTurbulentFireMaterial(4.31, 1.85)
    ];

    const sparkMat = new THREE.MeshBasicMaterial({
      map: parlorPbr.sparkMap,
      color: '#ffcc6e',
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide
    });

    const fireFloorPoolMat = new THREE.MeshBasicMaterial({
      map: lightPoolTex,
      color: '#ff8d38',
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    const sconceGlassMat = new THREE.MeshStandardMaterial({
      map: studyAssets.shadeMap,
      color: '#ffebc4',
      emissive: new THREE.Color('#ffb85c'),
      emissiveIntensity: 1.35,
      roughness: 0.28,
      metalness: 0.02
    });

    const sconceWallPoolMat = new THREE.MeshBasicMaterial({
      map: lightPoolTex,
      color: '#ffc675',
      transparent: true,
      opacity: 0.44,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    const paintingMat = new THREE.MeshStandardMaterial({
      map: parlorPbr.paintingMap,
      bumpMap: paperBump,
      bumpScale: 0.006,
      roughness: 0.52,
      metalness: 0.04
    });

    // Rich full-grain distressed chestnut / cognac brown aniline leather (fast satin-matte MeshStandardMaterial — zero flickering glints!)
    const armchairLeatherMat = new THREE.MeshStandardMaterial({
      map: parlorPbr.leatherMap,
      normalMap: parlorPbr.leatherNormal,
      normalScale: new THREE.Vector2(0.36, 0.36),
      roughnessMap: parlorPbr.leatherRough,
      color: DARK_ARMCHAIR_LEATHER.clone(),
      roughness: 0.64,
      metalness: 0.02,
      envMapIntensity: 0.28
    });

    const armchairTuftedLeatherMat = new THREE.MeshStandardMaterial({
      map: parlorPbr.tuftedLeatherMap,
      normalMap: parlorPbr.tuftedLeatherNormal,
      normalScale: new THREE.Vector2(0.42, 0.42),
      roughnessMap: parlorPbr.tuftedLeatherRough,
      color: DARK_ARMCHAIR_LEATHER.clone(),
      roughness: 0.66,
      metalness: 0.02,
      envMapIntensity: 0.26
    });

    const armchairPillowMat = new THREE.MeshStandardMaterial({
      bumpMap: paperBump,
      bumpScale: 0.014,
      color: '#5a1822',
      roughness: 0.84,
      metalness: 0.01
    });

    const armchairThrowMat = new THREE.MeshStandardMaterial({
      bumpMap: paperBump,
      bumpScale: 0.016,
      color: '#d8c5aa',
      roughness: 0.88
    });

    const pineTex = getSharedPineBoughTexture();
    const festivePineMat = new THREE.MeshStandardMaterial({
      map: pineTex,
      bumpMap: pineTex,
      bumpScale: 0.024,
      color: '#769f7d',
      roughness: 0.76,
      metalness: 0.02
    });

    const festiveBerryMat = new THREE.MeshStandardMaterial({
      color: '#cc1f28',
      roughness: 0.16,
      metalness: 0.10
    });

    const festiveBulbMat = new THREE.MeshStandardMaterial({
      color: '#ffe3a6',
      emissive: '#ffd280',
      emissiveIntensity: 1.75,
      roughness: 0.24,
      metalness: 0.08
    });

    const festiveHaloMat = new THREE.MeshBasicMaterial({
      map: lightPoolTex,
      color: '#ffcc78',
      transparent: true,
      opacity: 0.56,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide
    });

    return {
      tableWood,
      tableTrim,
      blotterMat,
      brassMat,
      darkFeltMat,
      lampShadeMat,
      lampInnerLinerMat,
      lampBulbMat,
      lampPoolMat,
      shadowMat,
      parlorFloorMat,
      studyWainscotMat,
      studyUpperWallMat,
      mantelWoodMat,
      maroonRugMat,
      rugFringeMat,
      hearthStoneMat,
      fireboxBrickMat,
      castIronMat,
      charredLogMat,
      splitLogEndMat,
      emberBedMat,
      fireShaderMats,
      sparkMat,
      fireFloorPoolMat,
      sconceGlassMat,
      sconceWallPoolMat,
      paintingMat,
      armchairLeatherMat,
      armchairTuftedLeatherMat,
      armchairPillowMat,
      armchairThrowMat,
      festivePineMat,
      festiveBerryMat,
      festiveBulbMat,
      festiveHaloMat,
      dispose: () => {
        tableWood.dispose();
        tableTrim.dispose();
        blotterMat.dispose();
        brassMat.dispose();
        darkFeltMat.dispose();
        lampShadeMat.dispose();
        lampInnerLinerMat.dispose();
        lampBulbMat.dispose();
        lampPoolMat.dispose();
        shadowMat.dispose();
        parlorFloorMat.dispose();
        studyWainscotMat.dispose();
        studyUpperWallMat.dispose();
        mantelWoodMat.dispose();
        maroonRugMat.dispose();
        rugFringeMat.dispose();
        hearthStoneMat.dispose();
        fireboxBrickMat.dispose();
        castIronMat.dispose();
        charredLogMat.dispose();
        splitLogEndMat.dispose();
        emberBedMat.dispose();
        fireShaderMats.forEach((m) => m.dispose());
        sparkMat.dispose();
        fireFloorPoolMat.dispose();
        sconceGlassMat.dispose();
        sconceWallPoolMat.dispose();
        paintingMat.dispose();
        armchairLeatherMat.dispose();
        armchairTuftedLeatherMat.dispose();
        armchairPillowMat.dispose();
        armchairThrowMat.dispose();
        festivePineMat.dispose();
        festiveBerryMat.dispose();
        festiveBulbMat.dispose();
        festiveHaloMat.dispose();
      }
    };
  }, [studyAssets, parlorPbr, floorAssets, paperBump, lightPoolTex]);

  useEffect(() => {
    return () => {
      tableMats.dispose();
    };
  }, [tableMats]);

  const lampFillPointRef = useRef<THREE.PointLight>(null!);
  const studyWallFillRef = useRef<THREE.PointLight>(null!);
  const parlorKeyLightRef = useRef<THREE.PointLight>(null!);
  const studyBackdropGroupRef = useRef<THREE.Group>(null!);
  const foregroundTableGroupRef = useRef<THREE.Group>(null!);
  const dofQuadMeshRef = useRef<THREE.Mesh>(null!);
  const libraryFloorMeshRef = useRef<THREE.Object3D | null>(null);
  const mainShelfGroupRef = useRef<THREE.Object3D | null>(null);
  const fallingSnowObjsRef = useRef<THREE.Object3D[]>([]);
  const sparkMeshRefs = useRef<Array<THREE.Mesh | null>>([]);
  const firePoolMeshRef = useRef<THREE.Mesh>(null!);
  const emberBedMeshRef = useRef<THREE.Mesh>(null!);
  const dofBlurProgressRef = useRef(0);
  const dofCaptureAccumRef = useRef(1);
  const flyingBookWrapRef = useRef<THREE.Group>(null!);
  const tableOpenBookGroupRef = useRef<THREE.Group>(null!);
  const leftStackMeshRef = useRef<THREE.Mesh>(null!);
  const rightStackMeshRef = useRef<THREE.Mesh>(null!);
  const leftTopPageMeshRef = useRef<THREE.Mesh>(null!);
  const rightTopPageMeshRef = useRef<THREE.Mesh>(null!);
  const leftEndpaperMeshRef = useRef<THREE.Mesh>(null!);
  const rightEndpaperMeshRef = useRef<THREE.Mesh>(null!);
  const spineBackstripMeshRef = useRef<THREE.Group>(null!);
  const paperbackSpineStripRef = useRef<THREE.Mesh>(null!);
  const flipSheetMeshRefs = useRef<Array<THREE.Mesh | null>>([]);
  const archGuideLinesRef = useRef<THREE.LineSegments>(null!);
  const sheetRibLineRefs = useRef<Array<THREE.LineSegments | null>>([]);
  const ribbonMeshRef = useRef<THREE.Mesh>(null!);
  const dummyPointerRef = useRef({ x: 0, y: 0 });
  const lookMat = useMemo(() => new THREE.Matrix4(), []);
  const curLookTargetRef = useRef(new THREE.Vector3(0, 0.45, 0));

  const [hoveredChoice, setHoveredChoice] = React.useState<'timer' | 'stopwatch' | null>(null);
  const [pressedChoice, setPressedChoice] = React.useState<'timer' | 'stopwatch' | null>(null);
  const pressTimeoutRef = useRef<number | null>(null);

  const activeChoiceHighlight =
    stage === 'choosing-mode' ? pressedChoice ?? hoveredChoice : null;

  useEffect(() => {
    if (stage !== 'choosing-mode') {
      document.body.style.cursor = 'default';
    }
    return () => {
      if (pressTimeoutRef.current !== null) {
        window.clearTimeout(pressTimeoutRef.current);
      }
    };
  }, [stage]);

  const activeBook = session?.book ?? null;
  const bindingOverride = labSettings?.bindingOverride ?? 'auto';

  const bookSpec = useMemo(() => {
    if (!activeBook) return null;
    const dim = getBookDimensions(activeBook);
    const isHardcover =
      bindingOverride === 'paperback'
        ? false
        : bindingOverride === 'hardcover'
        ? true
        : dim.isHardcover;

    const pageW = Math.max(1.18, dim.depth * 0.86);
    const pageH = Math.max(1.72, dim.height * 0.86);
    const stackThick = Math.max(0.048, dim.thickness * 0.42);
    const coverThick = isHardcover ? 0.030 : 0.0085;
    // Paperbacks have flush-cut card covers; Hardcovers have classic overhanging board squares!
    const coverW = isHardcover ? pageW + 0.068 : pageW + 0.004;
    const coverH = isHardcover ? pageH + 0.105 : pageH + 0.006;

    const spineColor = activeBook.extractedColor || activeBook.color || '#4a372c';
    const foil = getFoilColors(spineColor, activeBook.foilStyle || 'auto');

    return {
      dim,
      isHardcover,
      pageW,
      pageH,
      coverW,
      coverH,
      coverThick,
      stackThick,
      spineColor,
      ribbonColor: foil.isMetallic ? '#a8383b' : '#7b5b3e',
      zeroBookOffsetY: -(-1.25 + SHELF_THICKNESS / 2 + dim.height / 2)
    };
  }, [activeBook, bindingOverride]);

  const openTableGeoms = useMemo(() => {
    const frontCover = createDeformableFrontCoverGeometry();
    const leftStack = createSculptedPageStackGeometry('left');
    const rightStack = createSculptedPageStackGeometry('right');
    const leftPage = createRestingTopPageGeometry();
    const rightPage = createRestingTopPageGeometry();
    const flipSheets = Array.from({ length: MAX_FLIP_SHEETS }, () =>
      createDeformableFlipSheetGeometry()
    );
    const archGuide = createArchGuideLineGeometry();
    const sheetRibs = Array.from({ length: MAX_FLIP_SHEETS }, () =>
      createSheetArchRibGeometry()
    );

    return {
      frontCover,
      leftStack,
      rightStack,
      leftPage,
      rightPage,
      flipSheets,
      archGuide,
      sheetRibs,
      dispose: () => {
        frontCover.dispose();
        leftStack.dispose();
        rightStack.dispose();
        leftPage.dispose();
        rightPage.dispose();
        flipSheets.forEach((g) => g.dispose());
        archGuide.dispose();
        sheetRibs.forEach((g) => g.dispose());
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      openTableGeoms.dispose();
    };
  }, [openTableGeoms]);

  // Pre-warmed module-cached textures (0.0ms on Timer click!)
  const pageTextures = useMemo(() => getSharedTablePageTextureSet(), []);

  const openBookMats = useMemo(() => {
    const coverColor = bookSpec?.spineColor ?? '#4a372c';
    const isHard = bookSpec?.isHardcover ?? true;

    const coverBoardMat = new THREE.MeshStandardMaterial({
      color: coverColor,
      bumpMap: paperBump,
      bumpScale: isHard ? 0.009 : 0.004,
      roughness: isHard ? 0.56 : 0.36,
      metalness: 0.03
    });

    const innerCoverMat = new THREE.MeshStandardMaterial({
      color: isHard ? '#ece3d2' : '#f2ede2',
      bumpMap: paperBump,
      bumpScale: 0.005,
      roughness: 0.86,
      metalness: 0.0
    });

    const endpaperTrimMat = new THREE.MeshStandardMaterial({
      color: '#efe7d6',
      bumpMap: paperBump,
      bumpScale: 0.005,
      roughness: 0.88
    });

    const pageEdgeMat = new THREE.MeshStandardMaterial({
      map: studyAssets.horizPagesMap,
      bumpMap: studyAssets.horizPagesBump,
      bumpScale: 0.016,
      color: '#f7f0e2',
      roughness: 0.85
    });

    const headbandMat = new THREE.MeshStandardMaterial({
      color: '#c9a05b',
      roughness: 0.62,
      metalness: 0.16
    });

    const ribbonMat = new THREE.MeshStandardMaterial({
      color: bookSpec?.ribbonColor ?? '#9e363a',
      roughness: 0.48,
      side: THREE.DoubleSide
    });

    const leftSurfaceMat = new THREE.MeshStandardMaterial({
      map: pageTextures.timerNormal,
      bumpMap: paperBump,
      bumpScale: 0.006,
      roughness: 0.88,
      metalness: 0.0,
      vertexColors: true
    });

    const rightSurfaceMat = new THREE.MeshStandardMaterial({
      map: pageTextures.stopwatchNormal,
      bumpMap: paperBump,
      bumpScale: 0.006,
      roughness: 0.88,
      metalness: 0.0,
      vertexColors: true
    });

    const riffleVersoFrontMat = new THREE.MeshStandardMaterial({
      map: pageTextures.rifflePage,
      bumpMap: paperBump,
      bumpScale: 0.005,
      roughness: 0.86,
      metalness: 0.0,
      vertexColors: true,
      side: THREE.FrontSide
    });

    const riffleRectoBackMat = new THREE.MeshStandardMaterial({
      map: pageTextures.rifflePage,
      bumpMap: paperBump,
      bumpScale: 0.005,
      roughness: 0.86,
      metalness: 0.0,
      vertexColors: true,
      side: THREE.BackSide
    });

    const finalVersoFrontMat = new THREE.MeshStandardMaterial({
      map: pageTextures.timerNormal,
      bumpMap: paperBump,
      bumpScale: 0.005,
      roughness: 0.86,
      metalness: 0.0,
      vertexColors: true,
      side: THREE.FrontSide
    });

    const archGuideLineMat = new THREE.LineBasicMaterial({
      color: '#eab66a',
      transparent: true,
      opacity: 0.56,
      depthWrite: false
    });

    const sheetRibLineMat = new THREE.LineBasicMaterial({
      color: '#a5e8b6',
      transparent: true,
      opacity: 0.92,
      depthWrite: false
    });

    let ownedCoverTex: THREE.Texture | null = null;
    const cachedBookGpu = activeBook ? getCachedBookGpuTextures(activeBook) : { coverTex: null };
    if (cachedBookGpu.coverTex) {
      // Zero-latency reuse of already-uploaded GPU book cover texture!
      coverBoardMat.color.set('#ffffff');
      coverBoardMat.map = cachedBookGpu.coverTex;
    } else {
      const coverSrc = activeBook ? getInstantCoverSrc(activeBook) : '';
      if (coverSrc) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          const tex = new THREE.Texture(img);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.needsUpdate = true;
          ownedCoverTex = tex;
          coverBoardMat.color.set('#ffffff');
          coverBoardMat.map = tex;
          coverBoardMat.needsUpdate = true;
        };
        img.src = coverSrc;
      }
    }

    return {
      coverBoardMat,
      innerCoverMat,
      frontCoverMultiMat: [coverBoardMat, innerCoverMat],
      endpaperTrimMat,
      pageEdgeMat,
      headbandMat,
      ribbonMat,
      leftSurfaceMat,
      rightSurfaceMat,
      finalVersoFrontMat,
      riffleSheetMultiMat: [riffleVersoFrontMat, riffleRectoBackMat],
      finalFlipSheetMultiMat: [finalVersoFrontMat, riffleRectoBackMat],
      archGuideLineMat,
      sheetRibLineMat,
      dispose: () => {
        ownedCoverTex?.dispose();
        coverBoardMat.dispose();
        innerCoverMat.dispose();
        endpaperTrimMat.dispose();
        pageEdgeMat.dispose();
        headbandMat.dispose();
        ribbonMat.dispose();
        leftSurfaceMat.dispose();
        rightSurfaceMat.dispose();
        riffleVersoFrontMat.dispose();
        riffleRectoBackMat.dispose();
        finalVersoFrontMat.dispose();
        archGuideLineMat.dispose();
        sheetRibLineMat.dispose();
      }
    };
  }, [
    bookSpec?.spineColor,
    bookSpec?.ribbonColor,
    bookSpec?.isHardcover,
    activeBook,
    paperBump,
    studyAssets,
    pageTextures
  ]);

  useEffect(() => {
    return () => {
      openBookMats.dispose();
    };
  }, [openBookMats]);

  // Real-time separable 2D HDR Gaussian Bokeh Depth-of-Field pipeline for the cozy fireplace parlor backdrop!
  const dofPipeline = useMemo(() => {
    const rtOpts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
      depthBuffer: true
    };
    const sceneRT = new THREE.WebGLRenderTarget(340, 560, {
      ...rtOpts,
      ...(dofSamples > 0 ? { samples: dofSamples } : {})
    });
    const horizRT = new THREE.WebGLRenderTarget(340, 560, {
      ...rtOpts,
      depthBuffer: false
    });

    const horizMat = new THREE.ShaderMaterial({
      vertexShader: DOF_PASS_VERTEX_SHADER,
      fragmentShader: DOF_HORIZ_FRAGMENT_SHADER,
      uniforms: {
        uInputTex: { value: sceneRT.texture },
        uStepX: { value: 1 / 340 },
        uTapCount: { value: dofTaps }
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });

    const compositeMat = new THREE.ShaderMaterial({
      vertexShader: DOF_PASS_VERTEX_SHADER,
      fragmentShader: DOF_COMPOSITE_FRAGMENT_SHADER,
      uniforms: {
        uHorizTex: { value: horizRT.texture },
        uStepY: { value: 1 / 560 },
        uTapCount: { value: dofTaps }
      },
      transparent: false,
      depthTest: false,
      depthWrite: false,
      toneMapped: true
    });

    const quadGeom = new THREE.PlaneGeometry(2, 2);
    const horizScene = new THREE.Scene();
    horizScene.add(new THREE.Mesh(quadGeom, horizMat));
    const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    return {
      sceneRT,
      horizRT,
      horizMat,
      compositeMat,
      quadGeom,
      horizScene,
      orthoCam,
      dispose: () => {
        sceneRT.dispose();
        horizRT.dispose();
        horizMat.dispose();
        compositeMat.dispose();
        quadGeom.dispose();
      }
    };
  }, [dofSamples, dofTaps]);

  useEffect(() => {
    return () => {
      if (libraryFloorMeshRef.current) {
        libraryFloorMeshRef.current.visible = true;
      }
      if (mainShelfGroupRef.current) {
        mainShelfGroupRef.current.visible = true;
      }
      for (let i = 0; i < fallingSnowObjsRef.current.length; i++) {
        fallingSnowObjsRef.current[i].visible = true;
      }
      audioManager.setFireplaceActive(false);
      dofPipeline.dispose();
    };
  }, [dofPipeline]);

  // Synchronize soothing crackling fireplace audio with active reading table sessions
  useEffect(() => {
    const isReadingSession = stage === 'reading-active' || stage === 'confirm-stop';
    audioManager.setFireplaceActive(isReadingSession);
  }, [stage]);

  const activeChoiceHighlightRef = useRef<'timer' | 'stopwatch' | null>(null);
  useEffect(() => {
    activeChoiceHighlightRef.current = activeChoiceHighlight;
  }, [activeChoiceHighlight]);

  const triggerChoiceSelection = (mode: ChronometerMode) => {
    if (stage !== 'choosing-mode' || pressedChoice !== null) return;
    setPressedChoice(mode);
    setHoveredChoice(null);
    audioManager.playButtonHum();
    document.body.style.cursor = 'default';

    pressTimeoutRef.current = window.setTimeout(() => {
      setPressedChoice(null);
      audioManager.playPageTurn();
      onSelectMode(mode);
    }, 170);
  };

  const stageElapsedRef = useRef(0);
  const camTransitionElapsedRef = useRef(0);
  const prevStageRef = useRef<ReadingTableStage>('idle');
  const prevSessionIdRef = useRef<number>(-1);
  const prevCamPresetRef = useRef<string>('default');
  const prevReplayNonceRef = useRef<number>(0);
  const openTimelineRef = useRef(0);
  const openTargetRef = useRef(1);
  const lastPoseGeomKeyRef = useRef<string>('');
  const sheetProgressScratchRef = useRef<Float32Array>(new Float32Array(MAX_FLIP_SHEETS));
  const sheetRustleMaskRef = useRef<number>(0);
  const lastRustleTimeRef = useRef<number>(0);
  const completedToTableRef = useRef(false);
  const completedToShelfRef = useRef(false);
  const playedLandingThumpRef = useRef(false);
  const playedOpenRustleRef = useRef(false);
  const lastThemeRef = useRef(-1);
  const lastStageActiveRef = useRef<boolean>(false);

  const p0Vec = useMemo(() => new THREE.Vector3(), []);
  const p1Vec = useMemo(() => new THREE.Vector3(), []);
  const p2Vec = useMemo(() => new THREE.Vector3(), []);
  const p3Vec = useMemo(() => new THREE.Vector3(), []);
  const flightPos = useMemo(() => new THREE.Vector3(), []);
  const camStartPosRef = useRef(new THREE.Vector3(0, 0.45, 9.0));
  const camStartLookRef = useRef(new THREE.Vector3(0, 0.45, 5.0));
  const stageStartCamPosRef = useRef(new THREE.Vector3(0, 0.45, 9.0));
  const stageStartLookRef = useRef(new THREE.Vector3(0, 0.45, 5.0));
  const closeEndCamPosRef = useRef(new THREE.Vector3());
  const closeEndLookRef = useRef(new THREE.Vector3());
  const capturedReturnStartRef = useRef(false);
  const camForwardScratch = useMemo(() => new THREE.Vector3(), []);
  const lookBlendScratch = useMemo(() => new THREE.Vector3(), []);
  const camGoalPos = useMemo(() => new THREE.Vector3(), []);
  const camGoalLook = useMemo(() => new THREE.Vector3(), []);
  const tableOverviewLook = useMemo(() => new THREE.Vector3(), []);
  const shelfNeutralCamScratch = useMemo(() => new THREE.Vector3(), []);
  const startQuat = useMemo(() => new THREE.Quaternion(), []);
  const endQuat = useMemo(() => new THREE.Quaternion(), []);
  const curQuat = useMemo(() => new THREE.Quaternion(), []);
  const eulerScratch = useMemo(() => new THREE.Euler(), []);

  // Synchronously seed exact live pose on React commit so Frame 0 has zero 1-frame blink or jump!
  useLayoutEffect(() => {
    if (!session || stage === 'idle') {
      if (flyingBookWrapRef.current) flyingBookWrapRef.current.visible = false;
      if (tableOpenBookGroupRef.current) tableOpenBookGroupRef.current.visible = false;
      return;
    }
    if (stage === 'flying-to-table' && flyingBookWrapRef.current) {
      flyingBookWrapRef.current.position.set(...session.startPos);
      flyingBookWrapRef.current.quaternion.set(...session.startQuat);
      flyingBookWrapRef.current.scale.setScalar(session.startScale);
      flyingBookWrapRef.current.visible = true;
      if (tableOpenBookGroupRef.current) {
        tableOpenBookGroupRef.current.visible = false;
      }
    }
  }, [session, stage]);

  const applyRealisticBookOpeningPose = (
    timelineU: number,
    currentStage: ReadingTableStage
  ) => {
    if (!bookSpec) return;
    const u = THREE.MathUtils.clamp(timelineU, 0, 1);

    const N = THREE.MathUtils.clamp(
      Math.round(labSettings?.flipPageCount ?? 5),
      2,
      MAX_FLIP_SHEETS
    );
    const style = labSettings?.stylePreset ?? 'rigid-arch';
    const pageRigidity = THREE.MathUtils.clamp(labSettings?.pageRigidity ?? 0.0, 0, 1);
    const archHeight = THREE.MathUtils.clamp(labSettings?.archHeight ?? 0.75, 0.75, 1.45);
    const showViz = Boolean(labSettings?.enabled && labSettings?.showArchVisualizer);

    // 1. Front cover swings open along its circular spine arch
    const coverEndU =
      style === 'rigid-arch' ? 0.42 : style === 'crisp-fan' ? 0.40 : 0.46;
    const coverP = THREE.MathUtils.clamp(u / coverEndU, 0, 1);

    // 2. Wide radial peacock-fan stagger so multiple rigid pages arch simultaneously above the spine!
    const firstSheetStart = 0.08;
    const sheetWin =
      style === 'rigid-arch' ? 0.60 : style === 'crisp-fan' ? 0.54 : 0.45;
    const staggerSpan = Math.max(0.001, 1.0 - firstSheetStart - sheetWin);

    const sheetP = sheetProgressScratchRef.current;
    let departedSum = 0;
    let arrivedSum = 0;
    let rightOverhangSpan = 0;
    let rightOverhangShadow = 0;
    let leftOverhangSpan = 0;
    let leftOverhangShadow = 0;

    if (coverP > 0.01 && coverP < 0.99) {
      const covAng = Math.PI * (1 - coverP);
      const covCos = Math.cos(covAng);
      const covAir = Math.sin(coverP * Math.PI);
      if (covCos < 0) {
        rightOverhangSpan = Math.max(rightOverhangSpan, -covCos);
        rightOverhangShadow = Math.max(rightOverhangShadow, covAir * 0.8);
      } else {
        leftOverhangSpan = Math.max(leftOverhangSpan, covCos);
        leftOverhangShadow = Math.max(leftOverhangShadow, covAir * 0.8);
      }
    }

    for (let i = 0; i < N; i++) {
      const frac = N > 1 ? i / (N - 1) : 0;
      const organicFrac = Math.pow(frac, style === 'breeze-riffle' ? 0.92 : 1.0);
      const startU = firstSheetStart + organicFrac * staggerSpan;
      const rawP = (u - startU) / sheetWin;
      const clampedP = THREE.MathUtils.clamp(rawP, 0, 1);
      sheetP[i] = clampedP;

      departedSum += smoothstepRange(0.01, 0.35, clampedP);
      arrivedSum += smoothstepRange(0.72, 0.99, clampedP);

      if (clampedP > 0.005 && clampedP < 0.995) {
        const ang = Math.PI * (1 - clampedP);
        const c = Math.cos(ang);
        const sAir = Math.sin(clampedP * Math.PI);
        if (c < 0) {
          rightOverhangSpan = Math.max(rightOverhangSpan, -c);
          rightOverhangShadow = Math.max(rightOverhangShadow, sAir);
        } else {
          leftOverhangSpan = Math.max(leftOverhangSpan, c);
          leftOverhangShadow = Math.max(leftOverhangShadow, sAir);
        }
      }

      // Gentle staggered paper-turn audio rustles (throttled >= 185ms so it sounds natural)
      if (rawP > 0.06 && rawP < 0.86 && labSettings?.manualScrubU == null) {
        const bit = 1 << i;
        if ((sheetRustleMaskRef.current & bit) === 0) {
          sheetRustleMaskRef.current |= bit;
          const now = performance.now();
          if (now - lastRustleTimeRef.current > 185) {
            lastRustleTimeRef.current = now;
            audioManager.playPageTurn();
          }
        }
      }
    }

    const departedFrac = departedSum / N;
    const arrivedFrac = arrivedSum / N;

    // 4. Seamless page texture reveal synchronized with the final flipping sheet (N - 1)
    const isChoiceView = currentStage === 'choosing-mode';
    const highlight = activeChoiceHighlightRef.current;
    const targetLeftFinalTex = isChoiceView
      ? highlight === 'timer'
        ? pageTextures.timerActive
        : pageTextures.timerNormal
      : pageTextures.blankLeft;
    const targetRightFinalTex = isChoiceView
      ? highlight === 'stopwatch'
        ? pageTextures.stopwatchActive
        : pageTextures.stopwatchNormal
      : pageTextures.blankRight;

    const lastSheetP = sheetP[N - 1] ?? 1;
    openBookMats.finalVersoFrontMat.map = targetLeftFinalTex;
    openBookMats.leftSurfaceMat.map =
      lastSheetP >= 0.985 ? targetLeftFinalTex : pageTextures.rifflePage;
    openBookMats.rightSurfaceMat.map =
      lastSheetP > 0.015 ? targetRightFinalTex : pageTextures.rifflePage;

    // Skip vertex deformation & normal recomputation when the book has completely settled (0.00ms steady-state CPU!)
    const poseGeomKey = `${session?.sessionId ?? 0}:${activeBook?.id ?? 0}:${bookSpec.isHardcover ? 'H' : 'P'}:${bookSpec.pageW.toFixed(3)}:${bookSpec.stackThick.toFixed(3)}:${N}:${style}:${pageRigidity.toFixed(3)}:${archHeight.toFixed(3)}:${showViz ? 'V1' : 'V0'}:${u.toFixed(4)}`;
    if (poseGeomKey === lastPoseGeomKeyRef.current) {
      return;
    }
    lastPoseGeomKeyRef.current = poseGeomKey;

    // 3. Dynamic curved page-stack transfer & S-arch swell (zero rectangular blocks!)
    const fullStack = bookSpec.stackThick;
    const rightStackThick = THREE.MathUtils.lerp(fullStack * 1.92, fullStack * 1.02, departedFrac);
    const leftStackThick = THREE.MathUtils.lerp(0.004, fullStack * 0.98, arrivedFrac);

    const maxArch =
      (bookSpec.isHardcover ? 0.072 : 0.085) * THREE.MathUtils.clamp(archHeight, 0.8, 1.25);
    const rightSplayT = smoothstepRange(0.10, 0.86, u);
    const leftSplayT = smoothstepRange(0.04, 1.0, arrivedFrac);

    const rightArchAmp = THREE.MathUtils.lerp(0.003, maxArch, rightSplayT);
    const leftArchAmp = THREE.MathUtils.lerp(0.003, maxArch, leftSplayT);
    const rightFanSlant = THREE.MathUtils.lerp(0.02, 0.28, rightSplayT);
    const leftFanSlant = THREE.MathUtils.lerp(0.04, 0.28, leftSplayT);

    const rightBaseY = bookSpec.coverThick;
    const leftBaseY = bookSpec.coverThick;

    const closedSpineTopY =
      rightBaseY + fullStack * 1.92 + 0.008 + bookSpec.coverThick * 0.5;
    const openRestTopY = bookSpec.coverThick * 0.5;

    updateDeformableFrontCoverGeometry(
      openTableGeoms.frontCover,
      bookSpec.coverW,
      bookSpec.coverH,
      bookSpec.coverThick,
      coverP,
      closedSpineTopY,
      openRestTopY,
      bookSpec.isHardcover,
      pageRigidity,
      archHeight
    );

    updateSculptedPageStackGeometry(
      openTableGeoms.rightStack,
      'right',
      bookSpec.pageW,
      bookSpec.pageH,
      rightStackThick,
      rightArchAmp,
      rightFanSlant
    );
    updateRestingTopPageGeometry(
      openTableGeoms.rightPage,
      'right',
      bookSpec.pageW,
      bookSpec.pageH,
      rightBaseY,
      rightStackThick,
      rightArchAmp,
      rightFanSlant,
      rightOverhangSpan,
      rightOverhangShadow
    );

    const showLeftPages = arrivedFrac > 0.015 && coverP > 0.68;
    if (leftStackMeshRef.current) {
      leftStackMeshRef.current.visible = showLeftPages;
    }
    if (leftTopPageMeshRef.current) {
      leftTopPageMeshRef.current.visible = showLeftPages;
    }

    if (showLeftPages) {
      updateSculptedPageStackGeometry(
        openTableGeoms.leftStack,
        'left',
        bookSpec.pageW,
        bookSpec.pageH,
        leftStackThick,
        leftArchAmp,
        leftFanSlant
      );
      updateRestingTopPageGeometry(
        openTableGeoms.leftPage,
        'left',
        bookSpec.pageW,
        bookSpec.pageH,
        leftBaseY,
        leftStackThick,
        leftArchAmp,
        leftFanSlant,
        leftOverhangSpan,
        leftOverhangShadow
      );
    }

    // Update 3D semicircular radial arch guide above the spine when Arch Visualizer is ON!
    if (archGuideLinesRef.current) {
      archGuideLinesRef.current.visible = showViz;
      if (showViz) {
        const pivotY = rightBaseY + rightStackThick * 0.34 + 0.018;
        updateArchGuideLineGeometry(
          openTableGeoms.archGuide,
          bookSpec.pageW,
          bookSpec.pageH,
          pivotY,
          archHeight
        );
      }
    }

    // 5. Update 3D radial-arch flipping sheets & live glowing arch ribs (0 .. MAX_FLIP_SHEETS - 1)
    for (let i = 0; i < MAX_FLIP_SHEETS; i++) {
      const mesh = flipSheetMeshRefs.current[i];
      const ribLine = sheetRibLineRefs.current[i];
      if (!mesh) continue;
      if (i >= N) {
        mesh.visible = false;
        if (ribLine) ribLine.visible = false;
        continue;
      }

      const p = sheetP[i];
      const isInFlight = p > 0.003 && p < 0.996;
      mesh.visible = isInFlight;
      if (!isInFlight) {
        if (ribLine) ribLine.visible = false;
        continue;
      }

      mesh.material =
        i === N - 1 ? openBookMats.finalFlipSheetMultiMat : openBookMats.riffleSheetMultiMat;

      updateDeformableFlipSheetGeometry(
        openTableGeoms.flipSheets[i],
        bookSpec.pageW,
        bookSpec.pageH,
        p,
        rightBaseY,
        rightStackThick,
        rightArchAmp,
        leftBaseY,
        Math.max(0.004, leftStackThick),
        leftArchAmp,
        rightFanSlant,
        pageRigidity,
        archHeight,
        N - 1 - i
      );

      if (ribLine) {
        ribLine.visible = showViz;
        if (showViz) {
          updateSheetArchRibGeometryFromSheet(
            openTableGeoms.sheetRibs[i],
            openTableGeoms.flipSheets[i]
          );
        }
      }
    }

    // 6. Hardcover vs Paperback spine, pastedowns & ribbon details
    if (leftEndpaperMeshRef.current) {
      leftEndpaperMeshRef.current.visible = bookSpec.isHardcover && coverP > 0.95;
    }
    if (rightEndpaperMeshRef.current) {
      rightEndpaperMeshRef.current.visible = bookSpec.isHardcover;
    }
    if (spineBackstripMeshRef.current) {
      spineBackstripMeshRef.current.visible = bookSpec.isHardcover;
    }
    if (paperbackSpineStripRef.current) {
      paperbackSpineStripRef.current.visible = !bookSpec.isHardcover;
      const closedMidY = (closedSpineTopY + bookSpec.coverThick * 0.5) * 0.5;
      const closedSpanH = Math.max(bookSpec.coverThick, closedSpineTopY);
      const splayT = smootherstep01(coverP);
      paperbackSpineStripRef.current.position.set(
        THREE.MathUtils.lerp(0.005, 0, splayT),
        THREE.MathUtils.lerp(closedMidY, bookSpec.coverThick * 0.5, splayT),
        0
      );
      paperbackSpineStripRef.current.scale.set(
        THREE.MathUtils.lerp(0.35, 1.0, splayT),
        THREE.MathUtils.lerp(closedSpanH / Math.max(0.002, bookSpec.coverThick), 1.0, splayT),
        1
      );
    }
    if (ribbonMeshRef.current) {
      ribbonMeshRef.current.visible = bookSpec.isHardcover && u > 0.78;
      if (ribbonMeshRef.current.visible) {
        const gutterY =
          rightBaseY + Math.min(leftStackThick, rightStackThick) * 0.42 + 0.014;
        ribbonMeshRef.current.position.y = gutterY;
      }
    }
  };

  useFrame((state, delta) => {
    const { camera, size } = state;
    const dt = Math.min(delta, 0.05);
    const tp = themeProgressRef.current;
    const isActive = stage !== 'idle';
    const nowTime = state.clock.elapsedTime;

    // 1. Update Reading Table, Cozy Hearth & Study Lamp materials + constant-count lights (0 shader recompile on Timer click!)
    if (
      Math.abs(tp - lastThemeRef.current) > 0.0005 ||
      isActive !== lastStageActiveRef.current
    ) {
      lastThemeRef.current = tp;
      lastStageActiveRef.current = isActive;
      tableMats.tableWood.color.lerpColors(DARK_TABLE_WOOD, LIGHT_TABLE_WOOD, tp);
      tableMats.tableTrim.color.lerpColors(DARK_TABLE_TRIM, LIGHT_TABLE_TRIM, tp);
      tableMats.blotterMat.color.lerpColors(DARK_BLOTTER, LIGHT_BLOTTER, tp);
      tableMats.parlorFloorMat.color.lerpColors(DARK_PARLOR_FLOOR, LIGHT_PARLOR_FLOOR, tp);
      tableMats.studyWainscotMat.color.lerpColors(DARK_STUDY_WAINSCOT, LIGHT_STUDY_WAINSCOT, tp);
      tableMats.studyUpperWallMat.color.lerpColors(DARK_STUDY_WALL, LIGHT_STUDY_WALL, tp);
      tableMats.mantelWoodMat.color.lerpColors(DARK_MANTEL_WOOD, LIGHT_MANTEL_WOOD, tp);
      tableMats.armchairLeatherMat.color.lerpColors(DARK_ARMCHAIR_LEATHER, LIGHT_ARMCHAIR_LEATHER, tp);
      tableMats.armchairTuftedLeatherMat.color.lerpColors(DARK_ARMCHAIR_LEATHER, LIGHT_ARMCHAIR_LEATHER, tp);
      tableMats.shadowMat.opacity = THREE.MathUtils.lerp(0.66, 0.30, tp);

      const lampOnFactor = Math.max(0, 1 - tp * 1.18);
      tableMats.lampShadeMat.color.lerpColors(LAMP_SHADE_OFF, LAMP_SHADE_ON, lampOnFactor);
      tableMats.lampShadeMat.emissiveIntensity = 0.56 * lampOnFactor;
      tableMats.lampInnerLinerMat.emissiveIntensity = 0.90 * lampOnFactor;
      tableMats.lampBulbMat.color.lerpColors(LAMP_BULB_OFF, LAMP_BULB_ON, lampOnFactor);
      tableMats.lampPoolMat.opacity = 0.52 * lampOnFactor;
      tableMats.sconceGlassMat.emissiveIntensity = THREE.MathUtils.lerp(1.45, 0.45, tp);
      tableMats.sconceWallPoolMat.opacity = THREE.MathUtils.lerp(0.46, 0.14, tp);
      tableMats.festiveBulbMat.color.lerpColors(STUDY_BULB_OFF, STUDY_BULB_LIT, lampOnFactor);
      tableMats.festiveBulbMat.emissiveIntensity = 1.75 * lampOnFactor;
      tableMats.festiveHaloMat.opacity = 0.56 * lampOnFactor;
      tableMats.festiveHaloMat.visible = tableMats.festiveHaloMat.opacity > 0.01;

      if (lampFillPointRef.current) {
        lampFillPointRef.current.intensity = isActive ? 3.85 * lampOnFactor : 0;
      }
      if (parlorKeyLightRef.current) {
        parlorKeyLightRef.current.intensity = isActive
          ? THREE.MathUtils.lerp(10.5, 14.5, tp)
          : 0;
      }
    }

    // Live turbulent GLSL crackling fire, glowing bark fissures, rising sparks & calm, flicker-free warm hearth glow!
    if (isActive) {
      // Gentle, slow organic hearth breath so room furniture & leather never strobe or flicker!
      const calmHearthBreath =
        Math.sin(nowTime * 1.85) * 0.32 +
        Math.sin(nowTime * 3.10 + 1.2) * 0.18;

      if (studyWallFillRef.current) {
        const baseHearthInt = THREE.MathUtils.lerp(15.2, 9.5, tp);
        studyWallFillRef.current.color.lerpColors(HEARTH_LIGHT_COLOR, STUDY_FILL_COLOR, tp * 0.22);
        studyWallFillRef.current.intensity = Math.max(3.0, baseHearthInt + calmHearthBreath * 0.65);
      }
      tableMats.mantelWoodMat.emissiveIntensity = THREE.MathUtils.lerp(0.15, 0.04, tp);
      tableMats.hearthStoneMat.emissiveIntensity = THREE.MathUtils.lerp(0.19, 0.06, tp);
      tableMats.charredLogMat.emissiveIntensity = 1.48 + calmHearthBreath * 0.16;

      for (let i = 0; i < tableMats.fireShaderMats.length; i++) {
        const fm = tableMats.fireShaderMats[i];
        fm.uniforms.uTime.value = nowTime;
        fm.uniforms.uIntensity.value = (2.02 - i * 0.11) + calmHearthBreath * 0.12;
      }

      if (firePoolMeshRef.current) {
        tableMats.fireFloorPoolMat.opacity =
          THREE.MathUtils.lerp(0.55, 0.30, tp) + calmHearthBreath * 0.035;
      }

      if (emberBedMeshRef.current) {
        tableMats.emberBedMat.opacity = 0.90 + Math.sin(nowTime * 2.6) * 0.06;
      }

      for (let i = 0; i < sparkMeshRefs.current.length; i++) {
        const sp = sparkMeshRefs.current[i];
        if (!sp) continue;
        const speed = 0.42 + (i % 5) * 0.08;
        const cycle = (nowTime * speed + i * 0.19) % 1;
        const spreadX = ((i * 37) % 11 - 5) * 0.15;
        const curlX = Math.sin(cycle * Math.PI * 2.8 + i * 1.9) * 0.16;
        sp.position.set(
          spreadX + curlX,
          1.12 + cycle * 2.25,
          -0.06 + ((i % 3) - 1) * 0.10
        );
        const fade = Math.sin(cycle * Math.PI);
        sp.scale.setScalar(0.045 + fade * 0.065);
      }
    } else {
      if (studyWallFillRef.current && studyWallFillRef.current.intensity !== 0) {
        studyWallFillRef.current.intensity = 0;
      }
      if (parlorKeyLightRef.current && parlorKeyLightRef.current.intensity !== 0) {
        parlorKeyLightRef.current.intensity = 0;
      }
    }

    if (!libraryFloorMeshRef.current || !mainShelfGroupRef.current) {
      const snowFound: THREE.Object3D[] = [];
      state.scene.traverse((obj) => {
        if (obj.userData?.isLibraryFloor) {
          libraryFloorMeshRef.current = obj;
        } else if (obj.userData?.isMainShelfGroup) {
          mainShelfGroupRef.current = obj;
        } else if (obj.userData?.isFallingSnow) {
          snowFound.push(obj);
        }
      });
      if (snowFound.length > 0) {
        fallingSnowObjsRef.current = snowFound;
      }
    }

    const resetBackdropDofToSharp = (keepBackdropVisible: boolean) => {
      dofBlurProgressRef.current = 0;
      dofCaptureAccumRef.current = 1;
      if (dofQuadMeshRef.current) dofQuadMeshRef.current.visible = false;
      if (libraryFloorMeshRef.current) libraryFloorMeshRef.current.visible = true;
      if (mainShelfGroupRef.current) mainShelfGroupRef.current.visible = true;
      for (let i = 0; i < fallingSnowObjsRef.current.length; i++) {
        fallingSnowObjsRef.current[i].visible = true;
      }
      if (studyBackdropGroupRef.current) {
        studyBackdropGroupRef.current.visible = keepBackdropVisible && camera.position.z < 27.5;
      }
    };

    const applyBackdropDofAfterCamera = (
      isCamMoving: boolean,
      targetBlurStrength: number,
      includeMainShelf = false,
      includeParlorBackdrop = true
    ) => {
      if (
        targetBlurStrength <= 0.012 ||
        !studyBackdropGroupRef.current ||
        !foregroundTableGroupRef.current ||
        !dofQuadMeshRef.current
      ) {
        resetBackdropDofToSharp(isActive);
        return;
      }

      dofBlurProgressRef.current = THREE.MathUtils.damp(
        dofBlurProgressRef.current,
        targetBlurStrength,
        isCamMoving ? 9.5 : 5.5,
        dt
      );
      const blurStrength = Math.max(0.06, dofBlurProgressRef.current);

      // Adaptive static refresh rate (18fps low / 28fps balanced / 42fps high) — foreground UI & book still run at full 60fps!
      dofCaptureAccumRef.current += dt;
      if (isCamMoving || dofCaptureAccumRef.current >= 1 / dofStaticFps) {
        dofCaptureAccumRef.current = 0;

        state.gl.getDrawingBufferSize(DOF_DRAW_SIZE_SCRATCH);
        const minEdge = Math.max(1, Math.min(DOF_DRAW_SIZE_SCRATCH.x, DOF_DRAW_SIZE_SCRATCH.y));
        const isHighTier = !quality || quality.tier === 'high';
        const rtScale = isHighTier
          ? THREE.MathUtils.clamp(580 / minEdge, 0.40, 0.68)
          : THREE.MathUtils.clamp((38 * dofTaps + 44) / minEdge, 0.18, 0.62);
        const targetW = THREE.MathUtils.clamp(
          Math.round(DOF_DRAW_SIZE_SCRATCH.x * rtScale),
          isHighTier ? 340 : 150,
          dofMaxDim
        );
        const targetH = THREE.MathUtils.clamp(
          Math.round(DOF_DRAW_SIZE_SCRATCH.y * rtScale),
          isHighTier ? 340 : 150,
          dofMaxDim
        );
        if (
          Math.abs(dofPipeline.sceneRT.width - targetW) > 8 ||
          Math.abs(dofPipeline.sceneRT.height - targetH) > 8
        ) {
          dofPipeline.sceneRT.setSize(targetW, targetH);
          dofPipeline.horizRT.setSize(targetW, targetH);
        }

        // Behind-camera world culling: skip rendering the 300k-triangle bookcase & garlands when camera faces +Z at the fireplace!
        studyBackdropGroupRef.current.visible = includeParlorBackdrop;
        if (libraryFloorMeshRef.current) libraryFloorMeshRef.current.visible = true;
        if (mainShelfGroupRef.current) mainShelfGroupRef.current.visible = includeMainShelf;
        foregroundTableGroupRef.current.visible = false;
        dofQuadMeshRef.current.visible = false;

        for (let i = 0; i < fallingSnowObjsRef.current.length; i++) {
          fallingSnowObjsRef.current[i].visible = false;
        }

        const prevRT = state.gl.getRenderTarget();
        const prevAutoClear = state.gl.autoClear;
        state.gl.autoClear = true;

        state.gl.setRenderTarget(dofPipeline.sceneRT);
        state.gl.clear();
        state.gl.render(state.scene, camera);

        dofPipeline.horizMat.uniforms.uTapCount.value = dofTaps;
        dofPipeline.compositeMat.uniforms.uTapCount.value = dofTaps;
        dofPipeline.horizMat.uniforms.uStepX.value =
          (1 / dofPipeline.sceneRT.width) * blurStrength;
        state.gl.setRenderTarget(dofPipeline.horizRT);
        state.gl.clear();
        state.gl.render(dofPipeline.horizScene, dofPipeline.orthoCam);

        state.gl.setRenderTarget(prevRT);
        state.gl.autoClear = prevAutoClear;

        dofPipeline.compositeMat.uniforms.uStepY.value =
          (1 / dofPipeline.horizRT.height) * blurStrength;
      }

      for (let i = 0; i < fallingSnowObjsRef.current.length; i++) {
        fallingSnowObjsRef.current[i].visible = false;
      }

      foregroundTableGroupRef.current.visible = true;
      studyBackdropGroupRef.current.visible = false;
      if (libraryFloorMeshRef.current) libraryFloorMeshRef.current.visible = false;
      if (mainShelfGroupRef.current) mainShelfGroupRef.current.visible = false;
      dofQuadMeshRef.current.visible = true;
    };

    if (!isActive || !session) {
      resetBackdropDofToSharp(false);
    }

    // 2. Stage & Lab Replay / Camera Preset transition bookkeeping
    const curSessionId = session?.sessionId ?? -1;
    const activeCamPreset =
      labSettings?.enabled && stage === 'choosing-mode'
        ? labSettings.cameraPreset
        : 'default';

    if (prevStageRef.current !== stage || prevSessionIdRef.current !== curSessionId) {
      prevStageRef.current = stage;
      prevSessionIdRef.current = curSessionId;
      prevCamPresetRef.current = activeCamPreset;
      stageElapsedRef.current = 0;
      camTransitionElapsedRef.current = 0;

      stageStartCamPosRef.current.copy(camera.position);
      stageStartLookRef.current.copy(curLookTargetRef.current);

      if (stage === 'flying-to-table') {
        openTimelineRef.current = 0;
        openTargetRef.current = 1;
        sheetRustleMaskRef.current = 0;
        completedToTableRef.current = false;
        playedLandingThumpRef.current = false;
        playedOpenRustleRef.current = false;
        camStartPosRef.current.copy(camera.position);

        if (session) {
          p0Vec.set(...session.startPos);
          const d0 = Math.max(2.5, camera.position.distanceTo(p0Vec));
          camera.getWorldDirection(camForwardScratch);
          // Point along the camera's EXACT current optical axis so Frame 0 has 0.00° rotation snap!
          camStartLookRef.current
            .copy(camera.position)
            .addScaledVector(camForwardScratch, d0);
          curLookTargetRef.current.copy(camStartLookRef.current);
          stageStartLookRef.current.copy(camStartLookRef.current);
        }
      } else if (stage === 'choosing-mode') {
        openTargetRef.current = 1;
        sheetRustleMaskRef.current = 0;
      } else if (stage === 'flying-to-shelf') {
        completedToShelfRef.current = false;
        capturedReturnStartRef.current = false;
      }
    } else if (prevCamPresetRef.current !== activeCamPreset) {
      prevCamPresetRef.current = activeCamPreset;
      camTransitionElapsedRef.current = 0;
      stageStartCamPosRef.current.copy(camera.position);
      stageStartLookRef.current.copy(curLookTargetRef.current);
    }

    const curReplayNonce = labSettings?.replayNonce ?? 0;
    if (curReplayNonce !== prevReplayNonceRef.current) {
      prevReplayNonceRef.current = curReplayNonce;
      sheetRustleMaskRef.current = 0;
      lastRustleTimeRef.current = 0;
      if (labSettings?.playDirection === 'close') {
        openTimelineRef.current = 1;
        openTargetRef.current = 0;
      } else {
        openTimelineRef.current = 0;
        openTargetRef.current = 1;
      }
      audioManager.playPageTurn();
    }

    if (!session || stage === 'idle' || !bookSpec) {
      if (flyingBookWrapRef.current) flyingBookWrapRef.current.visible = false;
      if (tableOpenBookGroupRef.current) tableOpenBookGroupRef.current.visible = false;
      return;
    }

    stageElapsedRef.current += dt;
    camTransitionElapsedRef.current += dt;
    const t = stageElapsedRef.current;
    const camT = camTransitionElapsedRef.current;

    const aspect = size.height > 0 ? size.width / size.height : 1.4;
    const portraitT = THREE.MathUtils.clamp((1.05 - aspect) / 0.58, 0, 1);
    const perspCam = camera as THREE.PerspectiveCamera;
    if (Math.abs(perspCam.fov - 45) > 0.04) {
      perspCam.fov = 45;
      perspCam.updateProjectionMatrix();
    }

    const flightScale = DEFINITIVE_FLIGHT_SCALE;
    const choiceScale = DEFINITIVE_CHOICE_SCALE;
    const readingScale = DEFINITIVE_READING_SCALE;
    const tableBookRestY = tableTopY + 0.112 + bookSpec.dim.thickness / 2;

    // -----------------------------------------------------------------
    // STAGE 1: SEAMLESS ZERO-JUMP BOOK FLIGHT + DEFINITIVE 0.65x TRACKING CAMERA
    // -----------------------------------------------------------------
    if (stage === 'flying-to-table') {
      const flightDur = 3.75;
      const u = THREE.MathUtils.clamp(t / flightDur, 0, 1);
      const e = smootherstep01(u);

      if (flyingBookWrapRef.current) flyingBookWrapRef.current.visible = true;
      if (tableOpenBookGroupRef.current) tableOpenBookGroupRef.current.visible = false;

      p0Vec.set(...session.startPos);
      p1Vec.set(
        session.startPos[0] * 0.4 + 2.15,
        Math.max(session.startPos[1] + 0.4, tableTopY + 2.45),
        THREE.MathUtils.lerp(session.startPos[2], TABLE_CENTER_Z, 0.34)
      );
      p2Vec.set(
        1.10,
        tableTopY + 1.55,
        THREE.MathUtils.lerp(session.startPos[2], TABLE_CENTER_Z, 0.78)
      );
      p3Vec.set(-bookSpec.coverW * 0.5, tableBookRestY, TABLE_CENTER_Z);
      evalCubicBezier(flightPos, p0Vec, p1Vec, p2Vec, p3Vec, e);

      // Start from the book's EXACT live quaternion & scale (zero jump on Frame 0!)
      startQuat.set(...session.startQuat);
      const mBasis = SCRATCH_BASIS_MAT;
      mBasis.makeBasis(VEC_LOCAL_X_TO_UP, VEC_LOCAL_Y_TO_NORTH, VEC_LOCAL_Z_TO_LEFT);
      endQuat.setFromRotationMatrix(mBasis);
      curQuat.slerpQuaternions(startQuat, endQuat, e);

      if (flyingBookWrapRef.current) {
        flyingBookWrapRef.current.position.copy(flightPos);
        flyingBookWrapRef.current.quaternion.copy(curQuat);
        flyingBookWrapRef.current.scale.setScalar(
          THREE.MathUtils.lerp(session.startScale, 0.88, e)
        );
      }

      if (u > 0.93 && !playedLandingThumpRef.current) {
        playedLandingThumpRef.current = true;
        audioManager.playThump();
      }

      // Balanced middle-ground orbital tracking camera at 45° FOV (adjustable live via flightScale!)
      const turnSin = Math.sin(e * Math.PI);
      const orbitSideX = THREE.MathUtils.lerp(7.85, 9.25, portraitT) * flightScale;
      const arrivalBackZ = THREE.MathUtils.lerp(7.55, 8.85, portraitT) * flightScale;
      const arrivalY =
        tableTopY +
        THREE.MathUtils.lerp(3.95, 4.65, portraitT) * THREE.MathUtils.lerp(1, flightScale, 0.7);
      const arrivalZ = TABLE_CENTER_Z - arrivalBackZ;

      const camX = THREE.MathUtils.lerp(camStartPosRef.current.x, 0, e) + turnSin * orbitSideX;
      const camY =
        THREE.MathUtils.lerp(camStartPosRef.current.y, arrivalY, e) +
        turnSin * THREE.MathUtils.lerp(0.65, 0.95, portraitT);
      const camZ =
        THREE.MathUtils.lerp(camStartPosRef.current.z, arrivalZ, e) -
        turnSin * (1.35 * flightScale);

      camera.position.set(camX, camY, camZ);

      // C1-continuous look target: exact initial optical ray -> gliding book -> centered table touchdown
      const lockToBook = smootherstep01(THREE.MathUtils.clamp(u / 0.24, 0, 1));
      lookBlendScratch.lerpVectors(camStartLookRef.current, flightPos, lockToBook);

      const settleBlend = smootherstep01(THREE.MathUtils.clamp((u - 0.68) / 0.32, 0, 1));
      tableOverviewLook.set(0, tableTopY + 0.16, TABLE_CENTER_Z);
      curLookTargetRef.current.lerpVectors(lookBlendScratch, tableOverviewLook, settleBlend);

      lookMat.lookAt(camera.position, curLookTargetRef.current, VEC_LOCAL_X_TO_UP);
      camera.quaternion.setFromRotationMatrix(lookMat);

      if (controlsRef.current) {
        controlsRef.current.target.copy(curLookTargetRef.current);
      }

      // Start soft rack-focus blur early during the flight (u = 0.14 -> 0.40) behind the razor-sharp flying book,
      // while culling behind-camera shelf/parlor subtrees during the orbital swing!
      const arrivalTableBlur = smoothstepRange(0.14, 0.40, u) * 1.06;
      applyBackdropDofAfterCamera(true, arrivalTableBlur, u < 0.66, u > 0.15);

      if (u >= 1 && !completedToTableRef.current) {
        completedToTableRef.current = true;
        onFlightToTableComplete();
      }
      return;
    }

    const style = labSettings?.stylePreset ?? 'rigid-arch';
    const baseOpenDur =
      style === 'rigid-arch' ? 1.76 : style === 'crisp-fan' ? 1.56 : 1.46;
    const openDur = baseOpenDur / Math.max(0.40, labSettings?.openSpeed ?? 0.95);
    const manualScrubU =
      labSettings?.enabled && labSettings?.manualScrubU != null
        ? THREE.MathUtils.clamp(labSettings.manualScrubU, 0, 1)
        : null;

    // -----------------------------------------------------------------
    // STAGE 2: REALISTIC RIGID-ARCH BOOK OPENING + RADIAL PAGE FAN
    // -----------------------------------------------------------------
    if (stage === 'choosing-mode') {
      if (!playedOpenRustleRef.current) {
        playedOpenRustleRef.current = true;
        lastRustleTimeRef.current = performance.now();
        audioManager.playPageTurn();
      }

      if (manualScrubU !== null) {
        openTimelineRef.current = manualScrubU;
      } else if (openTargetRef.current > openTimelineRef.current) {
        openTimelineRef.current = Math.min(1, openTimelineRef.current + dt / openDur);
      } else if (openTargetRef.current < openTimelineRef.current) {
        openTimelineRef.current = Math.max(0, openTimelineRef.current - dt / (openDur * 0.85));
      }

      if (flyingBookWrapRef.current) flyingBookWrapRef.current.visible = false;
      if (tableOpenBookGroupRef.current) tableOpenBookGroupRef.current.visible = true;
      applyRealisticBookOpeningPose(openTimelineRef.current, stage);

      const camBlend = smootherstep01(THREE.MathUtils.clamp(camT / 0.78, 0, 1));
      const deskShiftX = THREE.MathUtils.lerp(0.52, 0.0, portraitT);
      if (activeCamPreset === 'arch-profile') {
        // Low eye-level Front Arch elevation looking straight down the spine gutter at the 180° radial page fan!
        const archBackZ = THREE.MathUtils.lerp(3.85, 5.45, portraitT);
        const archCamY = THREE.MathUtils.lerp(1.06, 1.48, portraitT);
        camGoalPos.set(deskShiftX * 0.65, tableTopY + archCamY, TABLE_CENTER_Z - archBackZ);
        camGoalLook.set(deskShiftX, tableTopY + 0.62, TABLE_CENTER_Z - 0.12);
      } else if (activeCamPreset === 'closeup-34') {
        const c34BackZ = THREE.MathUtils.lerp(3.25, 4.65, portraitT);
        const c34SideX = THREE.MathUtils.lerp(-1.15, -1.48, portraitT);
        const c34HeightY = THREE.MathUtils.lerp(2.25, 3.28, portraitT);
        camGoalPos.set(
          c34SideX + deskShiftX * 0.45,
          tableTopY + c34HeightY,
          TABLE_CENTER_Z - c34BackZ
        );
        camGoalLook.set(deskShiftX * 0.85, tableTopY + 0.34, TABLE_CENTER_Z + 0.03);
      } else if (activeCamPreset === 'low-angle') {
        const lowZ = THREE.MathUtils.lerp(4.45, 6.45, portraitT) * readingScale;
        const lowY = THREE.MathUtils.lerp(1.42, 1.98, portraitT) * readingScale;
        camGoalPos.set(deskShiftX * 0.5, tableTopY + lowY, TABLE_CENTER_Z - lowZ);
        camGoalLook.set(deskShiftX * 0.8, tableTopY + 0.32, TABLE_CENTER_Z + 0.05);
      } else {
        // Elevated 3/4-overhead close view (~58° elevation, -12.5° gentle right-front 3/4 angle),
        // dynamically distanced so the entire angled open book fits comfortably on any phone screen!
        const halfFovTan = 0.41421356; // tan(22.5°)
        const projectedBookW = bookSpec.coverW * 1.96 + bookSpec.coverH * 0.19;
        const projectedBookH = bookSpec.coverH * 0.88 + 0.85;
        const fitWidthDist =
          projectedBookW / (2 * halfFovTan * Math.max(0.32, aspect) * 0.78);
        const fitHeightDist = projectedBookH / (2 * halfFovTan * 0.62);
        const choiceDist = Math.max(6.28 * choiceScale, fitWidthDist, fitHeightDist);

        camGoalLook.set(0, tableTopY + 0.14, TABLE_CENTER_Z + 0.03);
        camGoalPos.set(
          camGoalLook.x - 0.1147 * choiceDist,
          camGoalLook.y + 0.848 * choiceDist,
          camGoalLook.z - 0.5174 * choiceDist
        );
      }

      camera.position.lerpVectors(stageStartCamPosRef.current, camGoalPos, camBlend);
      curLookTargetRef.current.lerpVectors(stageStartLookRef.current, camGoalLook, camBlend);
      lookMat.lookAt(camera.position, curLookTargetRef.current, VEC_LOCAL_X_TO_UP);
      camera.quaternion.setFromRotationMatrix(lookMat);

      if (controlsRef.current) {
        controlsRef.current.target.copy(curLookTargetRef.current);
      }

      // Keep background behind & around the table softly out of focus during Timer / Stopwatch choice too (shelf culled behind camera)!
      applyBackdropDofAfterCamera(camBlend < 0.998, 1.06, false, true);
      return;
    }

    // -----------------------------------------------------------------
    // STAGE 3 & 4: MIDDLE-GROUND LOW-ANGLE STUDY TABLE VIEW (Centered Open Book + Table!)
    // -----------------------------------------------------------------
    if (stage === 'reading-active' || stage === 'confirm-stop') {
      if (openTargetRef.current > openTimelineRef.current) {
        openTimelineRef.current = Math.min(1, openTimelineRef.current + dt / openDur);
      } else if (openTargetRef.current < openTimelineRef.current) {
        openTimelineRef.current = Math.max(0, openTimelineRef.current - dt / (openDur * 0.85));
      }

      if (flyingBookWrapRef.current) flyingBookWrapRef.current.visible = false;
      if (tableOpenBookGroupRef.current) tableOpenBookGroupRef.current.visible = true;
      applyRealisticBookOpeningPose(openTimelineRef.current, stage);

      // Middle-ground low-angle distance at 45° FOV: 6.20 desktop / 9.20 portrait phone,
      // calibrated so the open book stays centered while revealing the spacious distant parlor, maroon Persian rug, brown leather armchair & crackling hearth!
      const lowDistZ = THREE.MathUtils.lerp(6.20, 9.20, portraitT) * readingScale;
      const lowHeightY = THREE.MathUtils.lerp(2.24, 2.94, portraitT) * readingScale;
      const lowLookY = tableTopY + THREE.MathUtils.lerp(0.68, 0.52, portraitT);
      const camBlend = smootherstep01(THREE.MathUtils.clamp(t / 0.90, 0, 1));

      camGoalPos.set(0, tableTopY + lowHeightY, TABLE_CENTER_Z - lowDistZ);
      camGoalLook.set(0, lowLookY, TABLE_CENTER_Z + 0.10);

      camera.position.lerpVectors(stageStartCamPosRef.current, camGoalPos, camBlend);
      curLookTargetRef.current.lerpVectors(stageStartLookRef.current, camGoalLook, camBlend);
      lookMat.lookAt(camera.position, curLookTargetRef.current, VEC_LOCAL_X_TO_UP);
      camera.quaternion.setFromRotationMatrix(lookMat);

      if (controlsRef.current) {
        controlsRef.current.target.copy(curLookTargetRef.current);
      }

      // Always keep the cozy curved parlor behind the table softly out of focus during active reading & stop confirmation (shelf culled behind camera)!
      applyBackdropDofAfterCamera(camBlend < 0.998, 1.22, false, true);
      return;
    }

    // -----------------------------------------------------------------
    // STAGE 5: NATURAL RIFFLE BOOK CLOSE + BALANCED RETURN FLIGHT TO SHELF
    // -----------------------------------------------------------------
    if (stage === 'flying-to-shelf') {
      const closeDur = 0.84;
      const returnFlightDur = 3.35;
      const closeBackZ = THREE.MathUtils.lerp(7.2, 8.6, portraitT) * flightScale;
      const closeHeightY =
        THREE.MathUtils.lerp(3.2, 4.1, portraitT) * THREE.MathUtils.lerp(1, flightScale, 0.7);

      if (t < closeDur) {
        const closeU = THREE.MathUtils.clamp(t / closeDur, 0, 1);
        const openP = 1 - easeInOutCubic(closeU);
        const closeBlend = smootherstep01(closeU);
        openTimelineRef.current = openP;

        if (tableOpenBookGroupRef.current) tableOpenBookGroupRef.current.visible = true;
        if (flyingBookWrapRef.current) flyingBookWrapRef.current.visible = false;
        applyRealisticBookOpeningPose(openP, stage);

        camGoalPos.set(0, tableTopY + closeHeightY, TABLE_CENTER_Z - closeBackZ);
        camGoalLook.set(0, tableTopY + 0.20, TABLE_CENTER_Z);

        camera.position.lerpVectors(stageStartCamPosRef.current, camGoalPos, closeBlend);
        curLookTargetRef.current.lerpVectors(stageStartLookRef.current, camGoalLook, closeBlend);
        lookMat.lookAt(camera.position, curLookTargetRef.current, VEC_LOCAL_X_TO_UP);
        camera.quaternion.setFromRotationMatrix(lookMat);
        applyBackdropDofAfterCamera(true, 1.06, false, true);
        return;
      }

      if (!capturedReturnStartRef.current) {
        capturedReturnStartRef.current = true;
        closeEndCamPosRef.current.copy(camera.position);
        closeEndLookRef.current.copy(curLookTargetRef.current);
      }

      if (tableOpenBookGroupRef.current) tableOpenBookGroupRef.current.visible = false;
      if (flyingBookWrapRef.current) flyingBookWrapRef.current.visible = true;

      const u = THREE.MathUtils.clamp((t - closeDur) / returnFlightDur, 0, 1);
      const e = smootherstep01(u);

      p0Vec.set(-bookSpec.coverW * 0.5, tableBookRestY, TABLE_CENTER_Z);
      p1Vec.set(
        2.10,
        tableTopY + 2.15,
        THREE.MathUtils.lerp(TABLE_CENTER_Z, session.shelfPos[2], 0.26)
      );
      p2Vec.set(
        THREE.MathUtils.lerp(2.2, session.shelfPos[0], 0.55),
        Math.max(session.shelfPos[1] + 0.45, tableTopY + 2.30),
        THREE.MathUtils.lerp(TABLE_CENTER_Z, session.shelfPos[2], 0.72)
      );
      p3Vec.set(...session.shelfPos);
      evalCubicBezier(flightPos, p0Vec, p1Vec, p2Vec, p3Vec, e);

      const mBasis = SCRATCH_BASIS_MAT;
      mBasis.makeBasis(VEC_LOCAL_X_TO_UP, VEC_LOCAL_Y_TO_NORTH, VEC_LOCAL_Z_TO_LEFT);
      startQuat.setFromRotationMatrix(mBasis);
      endQuat.setFromEuler(eulerScratch.set(0, 0, session.shelfLeanZ));
      curQuat.slerpQuaternions(startQuat, endQuat, e);

      if (flyingBookWrapRef.current) {
        flyingBookWrapRef.current.position.copy(flightPos);
        flyingBookWrapRef.current.quaternion.copy(curQuat);
        flyingBookWrapRef.current.scale.setScalar(THREE.MathUtils.lerp(0.88, 1.0, e));
      }

      shelfNeutralCamScratch.set(0, 0.15, neutralCamZ);
      const turnSin = Math.sin(e * Math.PI);
      const orbitSideX = THREE.MathUtils.lerp(7.6, 8.9, portraitT) * flightScale;

      const camX = THREE.MathUtils.lerp(closeEndCamPosRef.current.x, 0, e) + turnSin * orbitSideX;
      const camY =
        THREE.MathUtils.lerp(closeEndCamPosRef.current.y, shelfNeutralCamScratch.y, e) +
        turnSin * THREE.MathUtils.lerp(0.55, 0.85, portraitT);
      const camZ = THREE.MathUtils.lerp(closeEndCamPosRef.current.z, shelfNeutralCamScratch.z, e);
      camera.position.set(camX, camY, camZ);

      const lockBook = smootherstep01(THREE.MathUtils.clamp(u / 0.2, 0, 1));
      lookBlendScratch.lerpVectors(closeEndLookRef.current, flightPos, lockBook);
      const shelfFocusBlend = smootherstep01(THREE.MathUtils.clamp((u - 0.56) / 0.44, 0, 1));
      curLookTargetRef.current.lerpVectors(
        lookBlendScratch,
        VEC_SHELF_NEUTRAL_LOOK,
        shelfFocusBlend
      );

      lookMat.lookAt(camera.position, curLookTargetRef.current, VEC_LOCAL_X_TO_UP);
      camera.quaternion.setFromRotationMatrix(lookMat);

      if (controlsRef.current) {
        controlsRef.current.target.copy(curLookTargetRef.current);
      }

      // Maintain smooth backdrop blur while departing the table, pulling focus back onto the shelf near arrival (u = 0.60 -> 0.86)!
      const departTableBlur = (1 - smoothstepRange(0.60, 0.86, u)) * 1.06;
      applyBackdropDofAfterCamera(true, departTableBlur, u > 0.34, u < 0.85);

      if (u >= 1 && !completedToShelfRef.current) {
        completedToShelfRef.current = true;
        audioManager.playThump();
        onFlightToShelfComplete();
      }
    }
  });

  const legHeight = TABLE_SURFACE_OFFSET_Y - 0.14;
  const legCenterY = floorY + legHeight / 2;
  const tableW = 5.65;
  const tableD = 3.86;
  // Intimate curved reading alcove brought closer (~z = 27.7 apex, curving around to z ~ 18.2 on left & right!)
  const wainscotH = 4.05;
  const fireplaceCenterX = -0.50;
  const fireplaceFrontZ = 26.92;

  const studyRailPineRef = useRef<THREE.InstancedMesh>(null!);

  const studyRailGarland = useMemo(() => {
    const railY = floorY + wainscotH + 0.08;
    const swags = 6;
    const pts: THREE.Vector3[] = [];
    const bulbs: Array<[number, number, number]> = [];
    const berries: Array<[number, number, number]> = [];
    const ornaments: Array<[number, number, number]> = [];
    const sprigMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    const steps = 68;
    const maxGarlandAng = Math.PI * 0.44;

    let seed = 44123;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const ang = THREE.MathUtils.lerp(maxGarlandAng, -maxGarlandAng, u);
      const localU = u >= 1 ? 0 : (u * swags) % 1;
      const arch = Math.pow(Math.sin(localU * Math.PI), 0.84);
      const wallPt = alcoveGeoms.sampleWallPoint(ang, 0.22 + arch * 0.06);
      const x = wallPt.x;
      const y = railY - arch * 0.44;
      const z = wallPt.z;
      pts.push(new THREE.Vector3(x, y, z));

      const skipChimney = x > fireplaceCenterX - 2.45 && x < fireplaceCenterX + 2.45 && z > 25.4;
      if (skipChimney) continue;

      for (let t = 0; t < 4; t++) {
        const angle = i * 1.65 + (t * Math.PI) / 2 + rand() * 0.5;
        const rr = 0.06 + rand() * 0.06;
        dummy.position.set(
          x + (rand() - 0.5) * 0.08,
          y + Math.sin(angle) * rr,
          z - Math.abs(Math.cos(angle)) * rr * 0.8
        );
        dummy.rotation.set(
          Math.sin(angle) * 0.85,
          wallPt.rotY + (rand() - 0.5) * 0.9,
          Math.PI / 2 + (rand() - 0.5) * 0.9
        );
        const sc = 0.95 + rand() * 0.45;
        dummy.scale.set(sc * 0.9, sc * 1.45, sc * 0.9);
        dummy.updateMatrix();
        sprigMatrices.push(dummy.matrix.clone());
      }

      const inX = Math.sin(wallPt.rotY) * 0.16;
      const inZ = Math.cos(wallPt.rotY) * 0.16;
      if (i % 4 === 1) {
        bulbs.push([x + inX, y + (i % 2 === 0 ? 0.07 : -0.06), z + inZ]);
      }
      if (i > 1 && i < steps - 1 && i % 8 === 0) {
        berries.push([x + inX - 0.05, y + 0.05, z + inZ]);
        berries.push([x + inX + 0.05, y + 0.04, z + inZ]);
        berries.push([x + inX, y + 0.11, z + inZ]);
      }
      if (i % 16 === 8) {
        ornaments.push([x + inX, y - 0.13, z + inZ]);
      }
    }

    const curve = new THREE.CatmullRomCurve3(pts);
    const tubeGeom = new THREE.TubeGeometry(curve, 72, 0.09, 10, false);
    const sprigGeom = new THREE.ConeGeometry(0.125, 0.34, 7);
    return { tubeGeom, sprigGeom, sprigMatrices, bulbs, berries, ornaments };
  }, [floorY, wainscotH, fireplaceCenterX, alcoveGeoms]);

  useEffect(() => {
    if (studyRailPineRef.current) {
      for (let i = 0; i < studyRailGarland.sprigMatrices.length; i++) {
        studyRailPineRef.current.setMatrixAt(i, studyRailGarland.sprigMatrices[i]);
      }
      studyRailPineRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [studyRailGarland, isFestive]);

  useEffect(() => {
    return () => {
      studyRailGarland.tubeGeom.dispose();
      studyRailGarland.sprigGeom.dispose();
    };
  }, [studyRailGarland]);

  return (
    <>
      {/* Constant-count study & parlor lights stay mounted at intensity=0 during idle so pressing Timer NEVER triggers WebGL shader recompilation! */}
      <pointLight
        ref={lampFillPointRef}
        position={[-1.56, tableTopY + 1.48, TABLE_CENTER_Z + 0.58]}
        color="#ffc876"
        intensity={0}
        distance={10.5}
        decay={1.55}
      />
      <pointLight
        ref={studyWallFillRef}
        position={[fireplaceCenterX, floorY + 2.15, fireplaceFrontZ - 1.45]}
        color="#ff8c38"
        intensity={0}
        distance={24}
        decay={1.28}
      />
      <pointLight
        ref={parlorKeyLightRef}
        position={[1.1, floorY + 11.4, 19.6]}
        color="#ffecd2"
        intensity={0}
        distance={32}
        decay={1.24}
      />

      {/* Fullscreen clip-space Depth-of-Field quad (opaque renderOrder -50, depthWrite false) so sharp foreground book & table render seamlessly on top! */}
      <mesh
        ref={dofQuadMeshRef}
        visible={false}
        renderOrder={-50}
        frustumCulled={false}
        geometry={dofPipeline.quadGeom}
        material={dofPipeline.compositeMat}
      />

      <group visible={stage !== 'idle'}>
        {/* =================================================================
            COZY WRAP-AROUND CURVED FIREPLACE PARLOR BACKDROP
            Curved Coffered Walnut Boiserie Alcove, Brass Wall Sconces, Limestone Hearth,
            Turbulent GLSL Crackling Fire, Welded One-Piece Chestnut Brown Leather Armchair
            on the Left & Deep Dark-Red Simple-Stitched Woven Wool Rug!
            ================================================================= */}
        <group ref={studyBackdropGroupRef}>

        {/* Solid Wide-Plank Satin Oak Parlor Floor */}
        <mesh
          position={[0, floorY - 0.002, 22.0]}
          rotation={[-Math.PI / 2, 0, 0]}
          material={tableMats.parlorFloorMat}
          receiveShadow
        >
          <planeGeometry args={[36, 24]} />
        </mesh>

        {/* Curved Wrap-Around Coffered Walnut Boiserie Walls, Chair-Rail, Baseboard & Crown Cornice */}
        <group position={[0, floorY, 0]}>
          <mesh geometry={alcoveGeoms.upperWallGeom} material={tableMats.studyUpperWallMat} />
          <mesh geometry={alcoveGeoms.wainscotGeom} material={tableMats.studyWainscotMat} />
          <mesh geometry={alcoveGeoms.chairRailGeom} material={tableMats.tableTrim} />
          <mesh geometry={alcoveGeoms.baseboardGeom} material={tableMats.tableTrim} />
          <mesh geometry={alcoveGeoms.crownCorniceGeom} material={tableMats.mantelWoodMat} />
        </group>

        {/* Curved Alcove Fluted Hardwood Wall Pilasters Following the Wrap-Around Arc */}
        {[-1.28, -0.88, -0.48, 0.36, 0.78, 1.22].map((ang, pIdx) => {
          const pt = alcoveGeoms.sampleWallPoint(ang, 0.14);
          return (
            <group
              key={`pilaster-${pIdx}`}
              position={[pt.x, floorY + 5.8, pt.z]}
              rotation={[0, pt.rotY + Math.PI, 0]}
            >
              <mesh material={tableMats.mantelWoodMat}>
                <boxGeometry args={[0.38, 11.6, 0.26]} />
              </mesh>
              <mesh position={[0, -5.52, -0.04]} material={tableMats.tableTrim}>
                <boxGeometry args={[0.48, 0.54, 0.32]} />
              </mesh>
            </group>
          );
        })}

        {/* Overhead Exposed Timber Ceiling Beams */}
        {[19.8, 22.6, 25.4].map((bz, bIdx) => (
          <mesh
            key={`ceiling-beam-${bIdx}`}
            position={[0, floorY + 9.8, bz]}
            material={tableMats.mantelWoodMat}
          >
            <boxGeometry args={[24, 0.44, 0.48]} />
          </mesh>
        ))}

        {/* Warm Brass & Frosted-Amber Glass Wall Sconces Mounted Along the Curved Boiserie Wall */}
        {[-0.41, 0.29].map((sAng, sIdx) => {
          const sPt = alcoveGeoms.sampleWallPoint(sAng, 0.18);
          return (
            <group
              key={`wall-sconce-${sIdx}`}
              position={[sPt.x, floorY + 5.20, sPt.z]}
              rotation={[0, sPt.rotY + Math.PI, 0]}
            >
              <mesh position={[0, 0.14, -0.04]} rotation={[0, Math.PI, 0]} material={tableMats.sconceWallPoolMat}>
                <planeGeometry args={[2.6, 2.9]} />
              </mesh>
              <mesh rotation={[Math.PI / 2, 0, 0]} material={tableMats.brassMat}>
                <cylinderGeometry args={[0.16, 0.18, 0.06, 18]} />
              </mesh>
              <mesh position={[0, -0.09, -0.17]} rotation={[0.52, 0, 0]} material={tableMats.brassMat}>
                <cylinderGeometry args={[0.026, 0.030, 0.35, 12]} />
              </mesh>
              <mesh position={[0, 0.02, -0.30]} material={tableMats.brassMat}>
                <cylinderGeometry args={[0.10, 0.065, 0.08, 16]} />
              </mesh>
              <mesh position={[0, 0.24, -0.30]} material={tableMats.sconceGlassMat}>
                <cylinderGeometry args={[0.15, 0.10, 0.42, 18]} />
              </mesh>
            </group>
          );
        })}

        {/* =================================================================
            DEEP DARK-RED / OXBLOOD WOVEN WOOL RUG WITH SIMPLE STITCHINGS
            Front stitched edge placed at z ~ 17.35 so the bound edge & simple stitchings
            show clearly on the oak floor beneath the desk on both phone and desktop!
            ================================================================= */}
        <group position={[0.10, floorY, 21.90]}>
          <mesh
            position={[0, 0.006, 0]}
            rotation={[-Math.PI / 2, 0, 0]}
            material={tableMats.shadowMat}
          >
            <planeGeometry args={[8.0, 9.5]} />
          </mesh>
          <mesh
            position={[0, 0.020, 0]}
            geometry={armchairGeoms.rugSlabGeom}
            material={tableMats.maroonRugMat}
            receiveShadow
          />
        </group>

        {/* Shimmering Warm Hearth Firelight Pool Across the Dark-Red Rug & Oak Planks */}
        <mesh
          ref={firePoolMeshRef}
          position={[fireplaceCenterX, floorY + 0.038, fireplaceFrontZ - 2.35]}
          rotation={[-Math.PI / 2, 0, 0]}
          material={tableMats.fireFloorPoolMat}
        >
          <planeGeometry args={[7.8, 6.2]} />
        </mesh>

        {/* =================================================================
            DRESSED LIMESTONE & CARVED WALNUT LIBRARY FIREPLACE WITH GLSL FIRE
            ================================================================= */}
        <group position={[fireplaceCenterX, floorY, fireplaceFrontZ]}>
          {/* Raised Bullnose Dressed-Limestone Hearth Slab + Contact Shadow */}
          <mesh
            position={[0, 0.010, -0.55]}
            rotation={[-Math.PI / 2, 0, 0]}
            material={tableMats.shadowMat}
          >
            <planeGeometry args={[5.8, 2.4]} />
          </mesh>
          <mesh position={[0, 0.23, -0.42]} material={tableMats.hearthStoneMat} receiveShadow>
            <boxGeometry args={[5.15, 0.46, 1.72]} />
          </mesh>

          {/* Coffered Hardwood Chimney Breast Overmantel Extending Up to Ceiling Beams */}
          <mesh position={[0, 7.85, 0.16]} material={tableMats.mantelWoodMat}>
            <boxGeometry args={[4.48, 6.8, 0.82]} />
          </mesh>

          {/* Gilded / Carved Walnut Overmantel Picture Frame & Pastoral Sunset Oil Painting */}
          <mesh position={[0, 6.25, -0.26]} material={tableMats.brassMat}>
            <boxGeometry args={[2.96, 1.98, 0.09]} />
          </mesh>
          <mesh position={[0, 6.25, -0.30]} material={tableMats.mantelWoodMat}>
            <boxGeometry args={[2.76, 1.78, 0.05]} />
          </mesh>
          <mesh position={[0, 6.25, -0.335]} rotation={[0, Math.PI, 0]} material={tableMats.paintingMat}>
            <planeGeometry args={[2.46, 1.48]} />
          </mesh>

          {/* Antique Tambour Mantel Clock & Brass Candlesticks on the Mantel Shelf */}
          <group position={[0, 4.62, -0.34]}>
            <mesh position={[0, 0.18, 0]} material={tableMats.mantelWoodMat}>
              <boxGeometry args={[0.74, 0.36, 0.24]} />
            </mesh>
            <mesh position={[0, 0.36, 0]} rotation={[Math.PI / 2, 0, 0]} material={tableMats.mantelWoodMat}>
              <cylinderGeometry args={[0.24, 0.24, 0.24, 18]} />
            </mesh>
            <mesh position={[0, 0.36, -0.125]} rotation={[Math.PI / 2, 0, 0]} material={tableMats.brassMat}>
              <cylinderGeometry args={[0.16, 0.16, 0.02, 18]} />
            </mesh>
            {[-1.65, 1.65].map((cx, cIdx) => (
              <group key={`candlestick-${cIdx}`} position={[cx, 0, 0.02]}>
                <mesh position={[0, 0.18, 0]} material={tableMats.brassMat}>
                  <cylinderGeometry args={[0.035, 0.095, 0.36, 14]} />
                </mesh>
                <mesh position={[0, 0.48, 0]} material={tableMats.rugFringeMat}>
                  <cylinderGeometry args={[0.032, 0.034, 0.28, 12]} />
                </mesh>
              </group>
            ))}
          </group>

          {/* Soot-Darkened Recessed Masonry Firebox & Cast-Iron Reflective Fireback */}
          <mesh position={[0, 2.08, 0.42]} material={tableMats.fireboxBrickMat}>
            <boxGeometry args={[2.76, 3.28, 0.18]} />
          </mesh>
          <mesh position={[0, 1.92, 0.31]} material={tableMats.castIronMat}>
            <boxGeometry args={[2.12, 2.55, 0.05]} />
          </mesh>
          {[-1, 1].map((side) => (
            <mesh
              key={`fb-cheek-${side}`}
              position={[side * 1.34, 2.08, -0.02]}
              rotation={[0, side * 0.20, 0]}
              material={tableMats.fireboxBrickMat}
            >
              <boxGeometry args={[0.24, 3.28, 0.98]} />
            </mesh>
          ))}

          {/* Normal-Mapped Dressed Ashlar Limestone Jambs, Keystone & Lintel */}
          {[-1, 1].map((side) => (
            <mesh
              key={`stone-jamb-${side}`}
              position={[side * 1.68, 2.10, -0.10]}
              material={tableMats.hearthStoneMat}
            >
              <boxGeometry args={[0.74, 3.32, 0.84]} />
            </mesh>
          ))}
          <mesh position={[0, 3.92, -0.10]} material={tableMats.hearthStoneMat}>
            <boxGeometry args={[4.10, 0.64, 0.86]} />
          </mesh>
          {/* Sculpted Trapezoidal Center Keystone */}
          <mesh position={[0, 3.94, -0.16]} material={tableMats.hearthStoneMat}>
            <boxGeometry args={[0.52, 0.74, 0.92]} />
          </mesh>

          {/* Hand-Carved Walnut Surround Columns, Fluted Corbels & Stepped Bullnose Mantel Shelf */}
          {[-1, 1].map((side) => (
            <React.Fragment key={`mantel-col-${side}`}>
              <mesh position={[side * 2.18, 2.34, -0.18]} material={tableMats.mantelWoodMat}>
                <boxGeometry args={[0.46, 3.82, 0.94]} />
              </mesh>
              <mesh position={[side * 2.06, 4.18, -0.38]} material={tableMats.tableTrim}>
                <boxGeometry args={[0.38, 0.42, 0.48]} />
              </mesh>
            </React.Fragment>
          ))}
          <mesh position={[0, 4.50, -0.28]} material={tableMats.mantelWoodMat}>
            <boxGeometry args={[5.24, 0.28, 1.16]} />
          </mesh>
          <mesh position={[0, 4.30, -0.24]} material={tableMats.tableTrim}>
            <boxGeometry args={[4.86, 0.16, 1.00]} />
          </mesh>

          {/* Wrought-Iron Hearth Grate, Brass-Finial Andirons & Split Bark Logs with Glowing Ember Cracks */}
          {[-0.92, 0.92].map((ax, aIdx) => (
            <group key={`andiron-${aIdx}`} position={[ax, 0.46, -0.22]}>
              <mesh position={[0, 0.34, 0.18]} material={tableMats.castIronMat}>
                <boxGeometry args={[0.10, 0.10, 0.82]} />
              </mesh>
              <mesh position={[0, 0.58, -0.18]} material={tableMats.castIronMat}>
                <cylinderGeometry args={[0.052, 0.072, 0.92, 14]} />
              </mesh>
              <mesh position={[0, 1.10, -0.18]} material={tableMats.brassMat}>
                <sphereGeometry args={[0.105, 14, 14]} />
              </mesh>
            </group>
          ))}
          <mesh position={[0, 1.08, -0.02]} material={tableMats.castIronMat}>
            <boxGeometry args={[2.22, 0.08, 0.66]} />
          </mesh>

          {/* Fractured Glowing Charcoal & Molten Ember Bed */}
          <mesh
            ref={emberBedMeshRef}
            position={[0, 1.18, -0.04]}
            rotation={[-Math.PI / 3.4, 0, 0]}
            material={tableMats.emberBedMat}
          >
            <planeGeometry args={[2.35, 1.12]} />
          </mesh>

          {[
            { pos: [-0.40, 1.34, 0.04] as [number, number, number], rot: [0.08, 0.24, 1.48] as [number, number, number], len: 1.56, r: 0.17 },
            { pos: [0.42, 1.36, -0.05] as [number, number, number], rot: [-0.10, -0.28, 1.62] as [number, number, number], len: 1.52, r: 0.165 },
            { pos: [0.02, 1.64, -0.02] as [number, number, number], rot: [0.16, 0.12, 1.54] as [number, number, number], len: 1.66, r: 0.175 },
            { pos: [-0.24, 1.88, 0.02] as [number, number, number], rot: [-0.18, 0.38, 1.36] as [number, number, number], len: 1.28, r: 0.145 }
          ].map((lg, lIdx) => (
            <group key={`fire-log-${lIdx}`} position={lg.pos} rotation={lg.rot}>
              <mesh material={tableMats.charredLogMat}>
                <cylinderGeometry args={[lg.r, lg.r * 1.06, lg.len, 16]} />
              </mesh>
              <mesh position={[0, lg.len * 0.502, 0]} material={tableMats.splitLogEndMat}>
                <cylinderGeometry args={[lg.r * 0.88, lg.r * 0.88, 0.01, 14]} />
              </mesh>
            </group>
          ))}

          {/* Staggered Real-Time GLSL Turbulent FBM Crackling Flame Sheets (scaled to device tier!) */}
          {[
            { x: -0.44, y: 2.28, z: -0.05, w: 1.32, h: 1.78, ry: 0.14, matIdx: 0 },
            { x: 0.08, y: 2.42, z: -0.02, w: 1.58, h: 2.02, ry: -0.08, matIdx: 1 },
            { x: 0.46, y: 2.26, z: -0.04, w: 1.26, h: 1.72, ry: -0.18, matIdx: 2 },
            { x: -0.12, y: 2.34, z: 0.07, w: 1.44, h: 1.88, ry: 0.28, matIdx: 3 }
          ]
            .slice(0, fireSheetCount)
            .map((fl, fIdx) => (
              <mesh
                key={`turbulent-flame-${fIdx}`}
                position={[fl.x, fl.y, fl.z]}
                rotation={[0, fl.ry, 0]}
                material={tableMats.fireShaderMats[fl.matIdx]}
              >
                <planeGeometry args={[fl.w, fl.h]} />
              </mesh>
            ))}

          {/* Rising Crackling Golden Micro-Sparks (scaled to device tier!) */}
          {Array.from({ length: sparkCount }).map((_, sIdx) => (
            <mesh
              key={`fire-spark-${sIdx}`}
              ref={(el) => {
                sparkMeshRefs.current[sIdx] = el;
              }}
              position={[0, 1.6, -0.05]}
              material={tableMats.sparkMat}
            >
              <planeGeometry args={[1, 1]} />
            </mesh>
          ))}
        </group>

        {/* Wrought-Iron & Walnut Stacked Split Firewood Rack Beside the Right Hearth Jamb */}
        <group position={[fireplaceCenterX - 2.98, floorY, fireplaceFrontZ - 0.55]} rotation={[0, -0.24, 0]}>
          <mesh position={[0, 0.86, 0]} material={tableMats.castIronMat}>
            <boxGeometry args={[1.04, 1.68, 0.74]} />
          </mesh>
          {[
            [-0.25, 0.34], [0.02, 0.33], [0.27, 0.35],
            [-0.15, 0.62], [0.15, 0.61],
            [-0.23, 0.90], [0.06, 0.91], [0.27, 0.89],
            [-0.10, 1.18], [0.18, 1.19]
          ].map(([lx, ly], idx) => (
            <group key={`stacked-log-${idx}`} position={[lx, ly, -0.04]} rotation={[Math.PI / 2, 0, 0]}>
              <mesh material={tableMats.tableTrim}>
                <cylinderGeometry args={[0.12, 0.12, 0.70, 12]} />
              </mesh>
              <mesh position={[0, -0.352, 0]} material={tableMats.splitLogEndMat}>
                <cylinderGeometry args={[0.102, 0.102, 0.012, 12]} />
              </mesh>
            </group>
          ))}
        </group>

        {/* =================================================================
            STRUCTURALLY WELDED ONE-PIECE CHESTNUT-BROWN LEATHER WINGBACK ARMCHAIR
            Every cushion, arm, wing & backrest is welded in unified Chair Space!
            ================================================================= */}
        <group position={[2.22, floorY, 24.35]} rotation={[0, 0.54, 0]}>
          {/* Soft Ambient-Occlusion Floor Contact Shadow under Armchair */}
          <mesh
            position={[0, 0.025, 0]}
            rotation={[-Math.PI / 2, 0, 0]}
            material={tableMats.shadowMat}
          >
            <planeGeometry args={[2.75, 2.75]} />
          </mesh>

          {/* 4 Lathe-Turned Mahogany Legs Embedded Solidly into the Seat Base Frame */}
          {[
            [-0.70, -0.64],
            [0.70, -0.64],
            [-0.68, 0.62],
            [0.68, 0.62]
          ].map(([cx, cz], lIdx) => (
            <group key={`chair-leg-${lIdx}`} position={[cx, 0, cz]}>
              <mesh geometry={armchairGeoms.legGeom} material={tableMats.mantelWoodMat} />
              <mesh position={[0, 0.045, 0]} material={tableMats.brassMat}>
                <cylinderGeometry args={[0.064, 0.052, 0.085, 14]} />
              </mesh>
            </group>
          ))}

          {/* Solid Upholstered Leather Seat Base Frame & Tucked Crowned Seat Cushion */}
          <mesh
            position={[0, 0.86, 0.0]}
            geometry={armchairGeoms.seatDeckGeom}
            material={tableMats.armchairLeatherMat}
          />
          <mesh
            position={[0, 1.28, -0.10]}
            geometry={armchairGeoms.seatCushionGeom}
            material={tableMats.armchairLeatherMat}
          />

          {/* Monolithic Full-Height Reclined Chesterfield Tufted Backrest (Welded y = 0.58..3.86!) */}
          <mesh
            geometry={armchairGeoms.backrestGeom}
            material={tableMats.armchairTuftedLeatherMat}
          />

          {/* Welded Left & Right Wingback Side Cheeks (Built directly in Chair Space — zero floating gaps!) */}
          <mesh geometry={armchairGeoms.leftWingGeom} material={tableMats.armchairLeatherMat} />
          <mesh geometry={armchairGeoms.rightWingGeom} material={tableMats.armchairLeatherMat} />

          {/* Welded Left & Right Rolled Chesterfield Scroll Armrests (Welded into seat base & backrest!) */}
          <mesh geometry={armchairGeoms.leftArmGeom} material={tableMats.armchairLeatherMat} />
          <mesh geometry={armchairGeoms.rightArmGeom} material={tableMats.armchairLeatherMat} />

          {/* Plump Dark Oxblood Lumbar Cushion Tucked Snugly Against the Tufted Backrest */}
          <mesh
            position={[0, 1.72, 0.25]}
            rotation={[-0.22, 0, 0]}
            geometry={armchairGeoms.pillowGeom}
            material={tableMats.armchairPillowMat}
          />
        </group>

        {/* Turned Walnut Parlor Pedestal Side Table Beside the Leather Armchair */}
        <group position={[3.95, floorY, 24.55]}>
          <mesh position={[0, 0.024, 0]} rotation={[-Math.PI / 2, 0, 0]} material={tableMats.shadowMat}>
            <planeGeometry args={[1.65, 1.65]} />
          </mesh>
          <mesh position={[0, 0.08, 0]} material={tableMats.mantelWoodMat}>
            <cylinderGeometry args={[0.44, 0.50, 0.14, 20]} />
          </mesh>
          <mesh position={[0, 0.90, 0]} material={tableMats.mantelWoodMat}>
            <cylinderGeometry args={[0.085, 0.12, 1.56, 16]} />
          </mesh>
          <mesh position={[0, 1.70, 0]} material={tableMats.mantelWoodMat}>
            <cylinderGeometry args={[0.72, 0.68, 0.09, 24]} />
          </mesh>
          <mesh position={[-0.14, 1.79, -0.05]} rotation={[0, 0.3, 0]} material={tableMats.armchairPillowMat}>
            <boxGeometry args={[0.40, 0.085, 0.29]} />
          </mesh>
          <mesh position={[0.20, 1.82, 0.10]} material={tableMats.rugFringeMat}>
            <cylinderGeometry args={[0.078, 0.066, 0.15, 14]} />
          </mesh>
        </group>

        {/* Optional Cozy Study-Room Christmas Chair-Rail Garland & Warm Fairy Lights Behind the Table */}
        {isFestive && (
          <group>
            <mesh geometry={studyRailGarland.tubeGeom} material={tableMats.festivePineMat} />
            <instancedMesh
              key={`rail-pine-${studyRailGarland.sprigMatrices.length}`}
              ref={studyRailPineRef}
              args={[
                studyRailGarland.sprigGeom,
                tableMats.festivePineMat,
                studyRailGarland.sprigMatrices.length
              ]}
              frustumCulled={false}
            />
            {studyRailGarland.berries.map(([bx, by, bz], idx) => (
              <mesh key={`sb-${idx}`} position={[bx, by, bz]} material={tableMats.festiveBerryMat}>
                <sphereGeometry args={[0.065, 10, 10]} />
              </mesh>
            ))}
            {studyRailGarland.ornaments.map(([ox, oy, oz], idx) => (
              <mesh key={`so-${idx}`} position={[ox, oy, oz]} material={tableMats.brassMat}>
                <sphereGeometry args={[0.105, 12, 12]} />
              </mesh>
            ))}
            {studyRailGarland.bulbs.map(([lx, ly, lz], idx) => (
              <React.Fragment key={`sl-${idx}`}>
                <mesh position={[lx, ly, lz]} scale={[1, 1.25, 1]} material={tableMats.festiveBulbMat}>
                  <sphereGeometry args={[0.064, 10, 10]} />
                </mesh>
                <mesh position={[lx, ly, lz - 0.04]} material={tableMats.festiveHaloMat}>
                  <planeGeometry args={[0.88, 0.88]} />
                </mesh>
              </React.Fragment>
            ))}
          </group>
        )}
      </group>

      {/* =================================================================
          RAZOR-SHARP FOREGROUND READING TABLE, LAMP & DEFORMABLE OPEN BOOK
          ================================================================= */}
      <group ref={foregroundTableGroupRef}>

      {/* Subtle Holiday Holly & Pine Accent Sprig Beside the Brass Desk Lamp on the Right */}
      {isFestive && (
        <group position={[-2.42, tableTopY + 0.095, TABLE_CENTER_Z + 0.36]} rotation={[0, 0.5, 0]}>
          <mesh position={[-0.12, 0.03, 0.02]} rotation={[1.38, 0.2, -0.8]} material={tableMats.festivePineMat}>
            <coneGeometry args={[0.11, 0.36, 7]} />
          </mesh>
          <mesh position={[0.10, 0.03, -0.02]} rotation={[1.42, -0.25, 0.75]} material={tableMats.festivePineMat}>
            <coneGeometry args={[0.10, 0.34, 7]} />
          </mesh>
          <mesh position={[-0.03, 0.065, 0.03]} material={tableMats.festiveBerryMat}>
            <sphereGeometry args={[0.038, 10, 10]} />
          </mesh>
          <mesh position={[0.04, 0.062, 0.02]} material={tableMats.festiveBerryMat}>
            <sphereGeometry args={[0.036, 10, 10]} />
          </mesh>
          <mesh position={[0.0, 0.072, -0.03]} material={tableMats.festiveBerryMat}>
            <sphereGeometry args={[0.038, 10, 10]} />
          </mesh>
        </group>
      )}

      {/* Floor Contact Shadow beneath the 4-legged Study Desk */}
      <mesh
        position={[0, floorY + 0.006, TABLE_CENTER_Z]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={tableMats.shadowMat}
      >
        <planeGeometry args={[tableW + 2.0, tableD + 1.8]} />
      </mesh>

      {/* =================================================================
          REALISTIC ARCHITECTURAL HARDWOOD STUDY TABLE (Joined Planks, Drawers & Stitched Blotter)
          ================================================================= */}
      <group position={[0, tableTopY, TABLE_CENTER_Z]}>
        {/* Solid Joined-Plank Tabletop Slab */}
        <mesh material={tableMats.tableWood} castShadow={shadowsEnabled} receiveShadow={shadowsEnabled}>
          <boxGeometry args={[tableW, 0.15, tableD]} />
        </mesh>

        {/* Recessed Shadow-Gap Sub-Top Reveal */}
        <mesh position={[0, -0.105, 0]} material={tableMats.tableTrim}>
          <boxGeometry args={[tableW - 0.26, 0.06, tableD - 0.26]} />
        </mesh>

        {/* 4-Sided Mitered Bullnose Hardwood Edge Moldings (Front, Back, Left, Right) */}
        {[-1, 1].map((zSide) => (
          <mesh
            key={`edge-z-${zSide}`}
            position={[0, 0, zSide * (tableD / 2)]}
            rotation={[0, 0, Math.PI / 2]}
            material={tableMats.tableTrim}
            receiveShadow
          >
            <cylinderGeometry args={[0.075, 0.075, tableW + 0.06, 16]} />
          </mesh>
        ))}
        {[-1, 1].map((xSide) => (
          <mesh
            key={`edge-x-${xSide}`}
            position={[xSide * (tableW / 2), 0, 0]}
            rotation={[Math.PI / 2, 0, 0]}
            material={tableMats.tableTrim}
            receiveShadow
          >
            <cylinderGeometry args={[0.075, 0.075, tableD + 0.06, 16]} />
          </mesh>
        ))}

        {/* Sculpted Under-Desk Apron Box & Two Recessed Study Drawers with Turned Brass Knobs */}
        <mesh position={[0, -0.29, 0]} material={tableMats.tableTrim}>
          <boxGeometry args={[tableW - 0.88, 0.34, tableD - 0.84]} />
        </mesh>

        {[-1.12, 1.12].map((drawerX, dIdx) => (
          <group
            key={`drawer-${dIdx}`}
            position={[drawerX, -0.29, -(tableD / 2 - 0.41)]}
          >
            {/* Beveled Shaker Drawer Face */}
            <mesh material={tableMats.tableWood}>
              <boxGeometry args={[1.95, 0.24, 0.04]} />
            </mesh>
            {/* Brass Escutcheon Backplate & Turned Brass Pull Knob */}
            <mesh position={[0, 0, -0.025]} rotation={[Math.PI / 2, 0, 0]} material={tableMats.brassMat}>
              <cylinderGeometry args={[0.055, 0.055, 0.012, 16]} />
            </mesh>
            <mesh position={[0, 0, -0.052]} rotation={[Math.PI / 2, 0, 0]} material={tableMats.brassMat}>
              <cylinderGeometry args={[0.026, 0.036, 0.045, 14]} />
            </mesh>
            <mesh position={[0, 0, -0.076]} material={tableMats.brassMat}>
              <sphereGeometry args={[0.042, 14, 14]} />
            </mesh>
          </group>
        ))}

        {/* Stitched Pebble-Grain Saddle-Leather Desk Blotter Pad with Beveled Brass Side Rails */}
        <mesh position={[0, 0.086, 0.0]} material={tableMats.blotterMat} receiveShadow>
          <boxGeometry args={[3.76, 0.022, 2.66]} />
        </mesh>
        {[-1, 1].map((xSide) => (
          <mesh
            key={`blotter-rail-${xSide}`}
            position={[xSide * 1.885, 0.088, 0.0]}
            material={tableMats.brassMat}
          >
            <boxGeometry args={[0.032, 0.026, 2.68]} />
          </mesh>
        ))}
      </group>

      {/* 4 Turned & Tapered Hardwood Legs with Upper Corner Blocks, Brass Neck Rings & Foot Ferrules */}
      {[
        [-tableW / 2 + 0.50, TABLE_CENTER_Z - tableD / 2 + 0.48],
        [tableW / 2 - 0.50, TABLE_CENTER_Z - tableD / 2 + 0.48],
        [-tableW / 2 + 0.50, TABLE_CENTER_Z + tableD / 2 - 0.48],
        [tableW / 2 - 0.50, TABLE_CENTER_Z + tableD / 2 - 0.48]
      ].map(([lx, lz], idx) => (
        <group key={`leg-${idx}`} position={[lx, legCenterY, lz]}>
          {/* Upper Square Joinery Post */}
          <mesh position={[0, legHeight / 2 - 0.20, 0]} material={tableMats.tableTrim}>
            <boxGeometry args={[0.25, 0.40, 0.25]} />
          </mesh>
          {/* Turned Brass Collar Ring */}
          <mesh position={[0, legHeight / 2 - 0.42, 0]} material={tableMats.brassMat}>
            <cylinderGeometry args={[0.132, 0.132, 0.035, 16]} />
          </mesh>
          {/* Tapered Turned Hardwood Leg Shaft */}
          <mesh position={[0, -0.18, 0]} material={tableMats.tableWood} receiveShadow>
            <cylinderGeometry args={[0.124, 0.078, legHeight - 0.42, 16]} />
          </mesh>
          {/* Stepped Brushed-Brass Foot Ferrule & Dark Felt Floor Pad */}
          <mesh position={[0, -legHeight / 2 + 0.11, 0]} material={tableMats.brassMat}>
            <cylinderGeometry args={[0.084, 0.078, 0.20, 16]} />
          </mesh>
          <mesh position={[0, -legHeight / 2 + 0.008, 0]} material={tableMats.darkFeltMat}>
            <cylinderGeometry args={[0.082, 0.086, 0.016, 16]} />
          </mesh>
        </group>
      ))}

      {/* =================================================================
          ARTICULATED BRASS & WOVEN-PARCHMENT STUDY LAMP ON RIGHT SIDE OF DESK
          (Mirrored cleanly to -X so the left armchair view is 100% unobstructed!)
          ================================================================= */}
      <group position={[-2.08, tableTopY + 0.076, TABLE_CENTER_Z + 0.92]} rotation={[0, 0.48, 0]}>
        {/* Felt Base Cushion */}
        <mesh position={[0, 0.006, 0]} material={tableMats.darkFeltMat}>
          <cylinderGeometry args={[0.485, 0.485, 0.012, 32]} />
        </mesh>

        {/* Lathe-Turned Multi-Step Ogee Brass Plinth Base */}
        <mesh geometry={lampGeoms.baseGeom} material={tableMats.brassMat} receiveShadow />

        {/* Physical Miniature Brass Toggle Switch on Base */}
        <group position={[0.26, 0.06, -0.16]}>
          <mesh material={tableMats.brassMat}>
            <cylinderGeometry args={[0.032, 0.038, 0.025, 12]} />
          </mesh>
          <mesh position={[0, 0.03, 0]} rotation={[0.28, 0, 0.2]} material={tableMats.brassMat}>
            <cylinderGeometry args={[0.010, 0.013, 0.055, 10]} />
          </mesh>
        </group>

        {/* Lower Vertical Spun-Brass Column */}
        <mesh position={[0, 0.88, 0]} material={tableMats.brassMat}>
          <cylinderGeometry args={[0.036, 0.042, 1.34, 16]} />
        </mesh>

        {/* Machined Brass Knuckle Hinge Joint & Knurled Thumbscrew */}
        <group position={[0, 1.55, 0]}>
          <mesh rotation={[Math.PI / 2, 0, 0]} material={tableMats.brassMat}>
            <cylinderGeometry args={[0.062, 0.062, 0.13, 18]} />
          </mesh>
          <mesh position={[0, 0, 0.08]} rotation={[Math.PI / 2, 0, 0]} material={tableMats.brassMat}>
            <cylinderGeometry args={[0.034, 0.034, 0.04, 14]} />
          </mesh>
        </group>

        {/* Angled Upper Brass Boom Arm */}
        <mesh
          position={[0.27, 1.72, -0.16]}
          rotation={[0.32, 0, -1.02]}
          material={tableMats.brassMat}
        >
          <cylinderGeometry args={[0.028, 0.032, 0.68, 14]} />
        </mesh>

        {/* Swivel Brass Ball-Joint & Curved Empire Parchment Shade */}
        <group position={[0.58, 1.66, -0.34]} rotation={[0.22, 0, -0.34]}>
          {/* Top Swivel Sphere & Ventilated Brass Gallery Cap */}
          <mesh position={[0, 0.30, 0]} material={tableMats.brassMat}>
            <sphereGeometry args={[0.048, 14, 14]} />
          </mesh>
          <mesh position={[0, 0.245, 0]} material={tableMats.brassMat}>
            <cylinderGeometry args={[0.075, 0.172, 0.09, 24]} />
          </mesh>

          {/* Rolled Solid-Brass Top & Bottom Shade Rim Rings */}
          <mesh position={[0, 0.228, 0]} rotation={[Math.PI / 2, 0, 0]} material={tableMats.brassMat}>
            <torusGeometry args={[0.166, 0.014, 10, 32]} />
          </mesh>
          <mesh position={[0, -0.228, 0]} rotation={[Math.PI / 2, 0, 0]} material={tableMats.brassMat}>
            <torusGeometry args={[0.548, 0.016, 12, 40]} />
          </mesh>

          {/* Woven Linen-Parchment Curved Empire Shade */}
          <mesh geometry={lampGeoms.shadeGeom} material={tableMats.lampShadeMat} />

          {/* Warm Inner Porcelain Reflector Liner */}
          <mesh
            scale={[0.985, 0.985, 0.985]}
            geometry={lampGeoms.shadeGeom}
            material={tableMats.lampInnerLinerMat}
          />

          {/* Brass Bulb Socket & Warm Edison Bulb */}
          <mesh position={[0, 0.13, 0]} material={tableMats.brassMat}>
            <cylinderGeometry args={[0.048, 0.052, 0.12, 16]} />
          </mesh>
          <mesh position={[0, 0.01, 0]} material={tableMats.lampBulbMat}>
            <sphereGeometry args={[0.105, 16, 16]} />
          </mesh>
        </group>
      </group>

      {/* Warm Desk Lamp Light Pool on Tabletop (Automatically dims OFF in Light Mode!) */}
      <mesh
        position={[-0.42, tableTopY + 0.10, TABLE_CENTER_Z + 0.10]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={tableMats.lampPoolMat}
      >
        <planeGeometry args={[5.2, 3.6]} />
      </mesh>

      {/* CLOSED FLYING BOOK (Shelf <-> Table Transit) — tagged isSelectedBook so Spotlight blur pass excludes it! */}
      <group ref={flyingBookWrapRef} userData={{ isSelectedBook: true }}>
        {activeBook && bookSpec && (
          <group position={[0, bookSpec.zeroBookOffsetY, 0]}>
            <BookMesh
              book={activeBook}
              shelfX={0}
              shelfRow={0}
              leanAngleZ={0}
              totalShelves={1}
              isSelected={false}
              isFlipped={false}
              isBookOpen={false}
              showDetailsSheet={false}
              entryCount={0}
              pageTurnSignal={0}
              isDeleting={false}
              isHighlighted={false}
              isPlacing={false}
              isHovered={false}
              isNeighborHovered={false}
              isEditingOrAdding={true}
              isBrowseMode={false}
              isMobile={false}
              hasSelection={false}
              shadowsEnabled={shadowsEnabled}
              placementMode="glide"
              ghostNormPos={null}
              pointerPos={dummyPointerRef}
              onHover={() => {}}
              onUnhover={() => {}}
              onSelect={() => {}}
            />
          </group>
        )}
      </group>

      {/* =================================================================
          LIFE-LIKE DEFORMABLE 3D OPEN BOOK SPREAD WITH NATURAL PAGE-FLIP CASCADE
          Paperback = thin flush-cut flexible card cover & glued spine (zero boards/headbands!)
          Hardcover = overhanging cloth/board squares, woven head/tailbands & silk ribbon!
          ================================================================= */}
      {bookSpec && (
        <group
          ref={tableOpenBookGroupRef}
          position={[0, tableTopY + 0.098, TABLE_CENTER_Z]}
          visible={false}
        >
          {/* Hardcover Rounded Spine Casing & Woven Head/Tailbands (Hidden for Paperbacks!) */}
          <group ref={spineBackstripMeshRef} visible={bookSpec.isHardcover}>
            <mesh
              position={[0, 0.016, 0]}
              rotation={[Math.PI / 2, 0, 0]}
              material={openBookMats.coverBoardMat}
            >
              <cylinderGeometry args={[0.048, 0.048, bookSpec.coverH, 16]} />
            </mesh>
            {[-1, 1].map((endDir) => (
              <mesh
                key={`hb-${endDir}`}
                position={[0, 0.028, endDir * (bookSpec.pageH / 2 - 0.005)]}
                rotation={[Math.PI / 2, 0, 0]}
                material={openBookMats.headbandMat}
              >
                <cylinderGeometry args={[0.032, 0.032, 0.022, 12]} />
              </mesh>
            ))}
          </group>

          {/* Paperback Flush Glued Card Spine Strip (Visible ONLY for Paperbacks!) */}
          <mesh
            ref={paperbackSpineStripRef}
            visible={!bookSpec.isHardcover}
            position={[0, bookSpec.coverThick * 0.5, 0]}
            material={openBookMats.coverBoardMat}
          >
            <boxGeometry args={[0.022, bookSpec.coverThick, bookSpec.pageH - 0.014]} />
          </mesh>

          {/* Silk Bookmark Ribbon (Hardcovers only!) */}
          <mesh
            ref={ribbonMeshRef}
            visible={false}
            position={[0, bookSpec.stackThick + 0.032, -0.09]}
            rotation={[-Math.PI / 2, 0, 0.025]}
            material={openBookMats.ribbonMat}
          >
            <planeGeometry args={[0.032, bookSpec.pageH + 0.22]} />
          </mesh>

          {/* DEFORMABLE FRONT COVER (Peels open from right closed book onto left blotter; bends flexibly for Paperbacks!) */}
          <mesh
            geometry={openTableGeoms.frontCover}
            material={openBookMats.frontCoverMultiMat}
            receiveShadow
            frustumCulled={false}
          />

          {/* Hardcover Left Inner Endpaper Pastedown Border */}
          <mesh
            ref={leftEndpaperMeshRef}
            visible={false}
            position={[bookSpec.coverW / 2 - 0.012, bookSpec.coverThick + 0.001, 0]}
            material={openBookMats.endpaperTrimMat}
          >
            <boxGeometry
              args={[
                Math.max(0.2, bookSpec.coverW - 0.045),
                0.002,
                Math.max(0.2, bookSpec.coverH - 0.045)
              ]}
            />
          </mesh>

          {/* RIGHT BACK COVER (Thin flush card for Paperback; overhanging board for Hardcover!) */}
          <mesh
            position={[-bookSpec.coverW / 2, bookSpec.coverThick * 0.5, 0]}
            material={openBookMats.coverBoardMat}
            receiveShadow
          >
            <boxGeometry args={[bookSpec.coverW, bookSpec.coverThick, bookSpec.coverH]} />
          </mesh>

          {/* Hardcover Right Inner Endpaper Pastedown Border */}
          <mesh
            ref={rightEndpaperMeshRef}
            visible={bookSpec.isHardcover}
            position={[-(bookSpec.coverW / 2 - 0.012), bookSpec.coverThick + 0.001, 0]}
            material={openBookMats.endpaperTrimMat}
          >
            <boxGeometry
              args={[
                Math.max(0.2, bookSpec.coverW - 0.045),
                0.002,
                Math.max(0.2, bookSpec.coverH - 0.045)
              ]}
            />
          </mesh>

          {/* CONTINUOUS SCULPTED CURVED LEFT PAGE STACK (+X) */}
          <mesh
            ref={leftStackMeshRef}
            position={[0, bookSpec.coverThick, 0]}
            geometry={openTableGeoms.leftStack}
            material={openBookMats.pageEdgeMat}
            receiveShadow
            frustumCulled={false}
          />

          {/* CONTINUOUS SCULPTED CURVED RIGHT PAGE STACK (-X) */}
          <mesh
            ref={rightStackMeshRef}
            position={[0, bookSpec.coverThick, 0]}
            geometry={openTableGeoms.rightStack}
            material={openBookMats.pageEdgeMat}
            receiveShadow
            frustumCulled={false}
          />

          {/* LEFT RESTING TOP READING PAGE (Timer Choice / Blank Left) */}
          <mesh
            ref={leftTopPageMeshRef}
            geometry={openTableGeoms.leftPage}
            material={openBookMats.leftSurfaceMat}
            receiveShadow
            frustumCulled={false}
            onPointerOver={(e) => {
              if (stage !== 'choosing-mode') return;
              e.stopPropagation();
              setHoveredChoice('timer');
              document.body.style.cursor = 'pointer';
            }}
            onPointerOut={() => {
              if (stage !== 'choosing-mode') return;
              setHoveredChoice((prev) => (prev === 'timer' ? null : prev));
              document.body.style.cursor = 'default';
            }}
            onPointerDown={(e) => {
              if (stage !== 'choosing-mode') return;
              e.stopPropagation();
              triggerChoiceSelection('timer');
            }}
          />

          {/* RIGHT RESTING TOP READING PAGE (Stopwatch Choice / Blank Right) */}
          <mesh
            ref={rightTopPageMeshRef}
            geometry={openTableGeoms.rightPage}
            material={openBookMats.rightSurfaceMat}
            receiveShadow
            frustumCulled={false}
            onPointerOver={(e) => {
              if (stage !== 'choosing-mode') return;
              e.stopPropagation();
              setHoveredChoice('stopwatch');
              document.body.style.cursor = 'pointer';
            }}
            onPointerOut={() => {
              if (stage !== 'choosing-mode') return;
              setHoveredChoice((prev) => (prev === 'stopwatch' ? null : prev));
              document.body.style.cursor = 'default';
            }}
            onPointerDown={(e) => {
              if (stage !== 'choosing-mode') return;
              e.stopPropagation();
              triggerChoiceSelection('stopwatch');
            }}
          />

          {/* STAGGERED 3D RADIAL-ARCH FLIPPING PAGE SHEETS */}
          {openTableGeoms.flipSheets.map((sheetGeom, idx) => (
            <mesh
              key={`flip-sheet-${idx}`}
              ref={(el) => {
                flipSheetMeshRefs.current[idx] = el;
              }}
              visible={false}
              geometry={sheetGeom}
              material={openBookMats.riffleSheetMultiMat}
              receiveShadow
              frustumCulled={false}
            />
          ))}

          {/* 3D RIGID ARCH TRAJECTORY & LIVE PAGE-RIB VISUALIZER (Toggled in Book Opening Lab!) */}
          <lineSegments
            ref={archGuideLinesRef}
            visible={false}
            geometry={openTableGeoms.archGuide}
            material={openBookMats.archGuideLineMat}
            frustumCulled={false}
          />
          {openTableGeoms.sheetRibs.map((ribGeom, idx) => (
            <lineSegments
              key={`sheet-rib-${idx}`}
              ref={(el) => {
                sheetRibLineRefs.current[idx] = el;
              }}
              visible={false}
              geometry={ribGeom}
              material={openBookMats.sheetRibLineMat}
              frustumCulled={false}
            />
          ))}
        </group>
      )}
      </group>
      </group>
    </>
  );
});

const DOF_DRAW_SIZE_SCRATCH = new THREE.Vector2();
const SCRATCH_BASIS_MAT = new THREE.Matrix4();
const VEC_LOCAL_X_TO_UP = new THREE.Vector3(0, 1, 0);
const VEC_LOCAL_Y_TO_NORTH = new THREE.Vector3(0, 0, 1);
const VEC_LOCAL_Z_TO_LEFT = new THREE.Vector3(1, 0, 0);
