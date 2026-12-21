import * as THREE from 'three';

export type OpeningCameraPreset =
  | 'default'
  | 'arch-profile'
  | 'closeup-34'
  | 'low-angle'
  | 'overhead';
export type BindingOverride = 'auto' | 'paperback' | 'hardcover';
export type OpeningStylePreset = 'rigid-arch' | 'crisp-fan' | 'breeze-riffle';

export interface BookOpeningLabSettings {
  enabled: boolean;
  cameraPreset: OpeningCameraPreset;
  bindingOverride: BindingOverride;
  stylePreset: OpeningStylePreset;
  flipPageCount: number; // 2..8
  openSpeed: number; // 0.45..1.65
  pageRigidity: number; // 0.0..1.0 (0 = soft curl, 0.86 = crisp rigid arch, 1.0 = stiff board arch)
  archHeight: number; // 0.75..1.40
  showArchVisualizer: boolean;
  manualScrubU: number | null; // null = live playback; 0..1 = paused/scrubbed arch position
  replayNonce: number;
  playDirection: 'open' | 'close';
}

export const DEFAULT_BOOK_OPENING_LAB_SETTINGS: BookOpeningLabSettings = {
  enabled: false,
  cameraPreset: 'default',
  bindingOverride: 'auto',
  stylePreset: 'rigid-arch',
  flipPageCount: 5,
  openSpeed: 0.95,
  pageRigidity: 0.0,
  archHeight: 0.75,
  showArchVisualizer: false,
  manualScrubU: null,
  replayNonce: 0,
  playDirection: 'open'
};

export const MAX_FLIP_SHEETS = 8;
const SHEET_SEG_U = 22;
const SHEET_SEG_V = 6;
const STACK_SEG_U = 20;
const COVER_SEG_U = 18;
const COVER_SEG_V = 4;
export const ARCH_GUIDE_ARC_SEGS = 44;

const SCRATCH_THETA_R = new Float32Array(SHEET_SEG_U);
const SCRATCH_THETA_L = new Float32Array(SHEET_SEG_U);
const SCRATCH_LEN_R = new Float32Array(SHEET_SEG_U);
const SCRATCH_LEN_L = new Float32Array(SHEET_SEG_U);

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

export function smootherstep01(x: number): number {
  const t = clamp01(x);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function smoothstepEdge(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / Math.max(0.0001, e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Organic open-book S-arch profile at normalized distance u in [0..1] from spine to fore-edge.
 * At u = 0 (spine binding gutter), arch = 0 so every leaf stems from the shared spine crease!
 */
export function evalRestingPageArch(u: number, archAmp: number): number {
  if (u <= 0) return 0;
  const s = Math.sin(Math.pow(u, 0.78) * Math.PI) * archAmp - Math.pow(u, 2.35) * (archAmp * 0.14);
  return Math.max(0, s);
}

/**
 * Effective stack thickness profile from u = 0 (pinched slightly at binding hinge) to u = 1 (full fanned thickness).
 */
export function evalStackHeightAtU(u: number, stackThick: number, archAmp: number): number {
  const spineTaper = 0.34 + 0.66 * smoothstepEdge(0.0, 0.18, u);
  return stackThick * spineTaper + evalRestingPageArch(u, archAmp);
}

// ============================================================================
// 1. ZERO-FREEZE MODULE-CACHED ARCHIVAL PAGE TEXTURES (Pre-warmed once, 0ms on Timer click!)
// ============================================================================

export interface SharedTablePageTextureSet {
  timerNormal: THREE.CanvasTexture;
  timerActive: THREE.CanvasTexture;
  stopwatchNormal: THREE.CanvasTexture;
  stopwatchActive: THREE.CanvasTexture;
  blankLeft: THREE.CanvasTexture;
  blankRight: THREE.CanvasTexture;
  rifflePage: THREE.CanvasTexture;
}

let cachedBasePaperCanvas: HTMLCanvasElement | null = null;
let cachedPageTextureSet: SharedTablePageTextureSet | null = null;
let prewarmScheduled = false;

const TEX_W = 816;
const TEX_H = 1176;

function getSharedBasePaperCanvas(): HTMLCanvasElement {
  if (cachedBasePaperCanvas) return cachedBasePaperCanvas;
  const cv = document.createElement('canvas');
  cv.width = TEX_W;
  cv.height = TEX_H;
  const ctx = cv.getContext('2d')!;

  ctx.fillStyle = '#f6efe0';
  ctx.fillRect(0, 0, TEX_W, TEX_H);

  let seed = 41927;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Subtle laid-paper watermark lines
  ctx.fillStyle = 'rgba(120, 96, 68, 0.018)';
  for (let y = 6; y < TEX_H; y += 10) {
    ctx.fillRect(0, y, TEX_W, 1.4);
  }

  // Warm cotton-rag fibers (baked once and blitted via drawImage in <0.2ms!)
  for (let i = 0; i < 650; i++) {
    const fx = rand() * TEX_W;
    const fy = rand() * TEX_H;
    ctx.fillStyle =
      rand() > 0.5 ? 'rgba(115, 90, 62, 0.030)' : 'rgba(255, 252, 245, 0.045)';
    ctx.fillRect(fx, fy, 2, 2);
  }

  // Top & bottom subtle paper edge vignette
  const tbGrad = ctx.createLinearGradient(0, 0, 0, TEX_H);
  tbGrad.addColorStop(0, 'rgba(72, 54, 35, 0.06)');
  tbGrad.addColorStop(0.07, 'rgba(72, 54, 35, 0)');
  tbGrad.addColorStop(0.93, 'rgba(72, 54, 35, 0)');
  tbGrad.addColorStop(1, 'rgba(72, 54, 35, 0.07)');
  ctx.fillStyle = tbGrad;
  ctx.fillRect(0, 0, TEX_W, TEX_H);

  cachedBasePaperCanvas = cv;
  return cv;
}

function buildSinglePageTexture(
  kind: 'choice-timer' | 'choice-stopwatch' | 'blank-left' | 'blank-right' | 'riffle',
  isInvertedActive: boolean
): THREE.CanvasTexture {
  const basePaper = getSharedBasePaperCanvas();
  const cv = document.createElement('canvas');
  cv.width = TEX_W;
  cv.height = TEX_H;
  const ctx = cv.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  ctx.drawImage(basePaper, 0, 0);

  const isLeftSide = kind === 'choice-timer' || kind === 'blank-left';
  const pageCurveGrad = isLeftSide
    ? ctx.createLinearGradient(0, 0, TEX_W, 0)
    : ctx.createLinearGradient(TEX_W, 0, 0, 0);

  pageCurveGrad.addColorStop(0.0, 'rgba(68, 50, 32, 0.075)');
  pageCurveGrad.addColorStop(0.08, 'rgba(68, 50, 32, 0.01)');
  pageCurveGrad.addColorStop(0.46, 'rgba(255, 252, 244, 0.055)');
  pageCurveGrad.addColorStop(0.84, 'rgba(56, 40, 24, 0.04)');
  pageCurveGrad.addColorStop(0.94, 'rgba(44, 30, 18, 0.12)');
  pageCurveGrad.addColorStop(1.0, 'rgba(32, 21, 12, 0.23)');
  ctx.fillStyle = pageCurveGrad;
  ctx.fillRect(0, 0, TEX_W, TEX_H);

  if (kind === 'riffle') {
    // Subtle editorial typeset lines on flipping flyleaves so turning pages look genuinely printed!
    const marginX = Math.round(TEX_W * 0.15);
    const colW = TEX_W - marginX * 2;
    ctx.fillStyle = 'rgba(72, 56, 40, 0.10)';
    ctx.fillRect(marginX, 138, colW * 0.45, 5);
    ctx.fillStyle = 'rgba(72, 56, 40, 0.068)';
    for (let row = 0; row < 21; row++) {
      if (row === 8 || row === 15) continue;
      const y = 196 + row * 40;
      const wFrac = row === 7 || row === 14 || row === 20 ? 0.62 : 0.94 + ((row * 7) % 5) * 0.012;
      ctx.fillRect(marginX, y, colW * wFrac, 4.2);
    }
  } else if (kind === 'blank-left' || kind === 'blank-right') {
    const marginX = Math.round(TEX_W * 0.14);
    ctx.strokeStyle = 'rgba(94, 75, 54, 0.16)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(marginX, 126);
    ctx.lineTo(TEX_W - marginX, 126);
    ctx.stroke();

    ctx.fillStyle = 'rgba(94, 75, 54, 0.40)';
    ctx.font = '500 29px "Plus Jakarta Sans", Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText(kind === 'blank-left' ? 'i' : 'ii', TEX_W * 0.5, TEX_H - 102);
  } else {
    const cx = isLeftSide ? TEX_W * 0.475 : TEX_W * 0.525;
    const cy = TEX_H * 0.445;
    const baseR = Math.round(Math.min(TEX_W * 0.34, 272));
    const radius = isInvertedActive ? baseR + 6 : baseR;

    // Fast GPU-friendly radial drop shadow (replaces expensive CPU shadowBlur=46!)
    if (isInvertedActive) {
      const shGrad = ctx.createRadialGradient(cx, cy + 9, radius * 0.88, cx, cy + 9, radius + 28);
      shGrad.addColorStop(0, 'rgba(20, 16, 13, 0.24)');
      shGrad.addColorStop(1, 'rgba(20, 16, 13, 0)');
      ctx.fillStyle = shGrad;
      ctx.beginPath();
      ctx.arc(cx, cy + 9, radius + 28, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = isInvertedActive ? '#151210' : '#fdfbf5';
    ctx.fill();
    ctx.lineWidth = 7.0;
    ctx.strokeStyle = '#151210';
    ctx.stroke();

    const iconScale = baseR / 96;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(iconScale, iconScale);
    const fg = isInvertedActive ? '#fdfaf3' : '#151210';
    ctx.strokeStyle = fg;
    ctx.fillStyle = fg;
    ctx.lineWidth = 4.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (kind === 'choice-timer') {
      ctx.beginPath();
      ctx.moveTo(-34, -40);
      ctx.lineTo(34, -40);
      ctx.moveTo(-34, 40);
      ctx.lineTo(34, 40);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(-28, -40);
      ctx.bezierCurveTo(-28, -11, -5, -5, 0, 0);
      ctx.bezierCurveTo(5, 5, 28, 11, 28, 40);
      ctx.moveTo(28, -40);
      ctx.bezierCurveTo(28, -11, 5, -5, 0, 0);
      ctx.bezierCurveTo(-5, 5, -28, 11, -28, 40);
      ctx.stroke();

      ctx.globalAlpha = isInvertedActive ? 0.92 : 0.80;
      ctx.beginPath();
      ctx.moveTo(-21, 35);
      ctx.quadraticCurveTo(0, 18, 21, 35);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(0, 5, 39, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, -34);
      ctx.lineTo(0, -47);
      ctx.moveTo(-13, -47);
      ctx.lineTo(13, -47);
      ctx.moveTo(27, -22);
      ctx.lineTo(37, -32);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, 5);
      ctx.lineTo(0, -20);
      ctx.moveTo(0, 5);
      ctx.lineTo(18, 15);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 5, 4.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.save();
    ctx.fillStyle = '#151210';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = '700 62px "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(kind === 'choice-timer' ? 'Timer' : 'Stopwatch', cx, cy + baseR + 44);
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export function getSharedTablePageTextureSet(): SharedTablePageTextureSet {
  if (cachedPageTextureSet) return cachedPageTextureSet;
  cachedPageTextureSet = {
    timerNormal: buildSinglePageTexture('choice-timer', false),
    timerActive: buildSinglePageTexture('choice-timer', true),
    stopwatchNormal: buildSinglePageTexture('choice-stopwatch', false),
    stopwatchActive: buildSinglePageTexture('choice-stopwatch', true),
    blankLeft: buildSinglePageTexture('blank-left', false),
    blankRight: buildSinglePageTexture('blank-right', false),
    rifflePage: buildSinglePageTexture('riffle', false)
  };
  return cachedPageTextureSet;
}

export function schedulePrewarmTablePageTextures(): void {
  if (prewarmScheduled || cachedPageTextureSet || typeof window === 'undefined') return;
  prewarmScheduled = true;
  window.setTimeout(() => {
    getSharedTablePageTextureSet();
  }, 550);
}

// ============================================================================
// 2. CONTINUOUS SCULPTED CURVED PAGE-STACK GEOMETRY (Replaces 3 rectangular blocks!)
// ============================================================================

/**
 * Builds a single smooth, closed, curved-arch fanned page block geometry for 'left' (+X) or 'right' (-X) wing.
 * Has front face (+Z), back face (-Z), outer fanned fore-edge, and curved top bed so zero rectangular bricks appear!
 */
export function createSculptedPageStackGeometry(side: 'left' | 'right'): THREE.BufferGeometry {
  // Vertex layout:
  // 0 .. 2*(STACK_SEG_U+1)-1 : Front wall (+Z) bottom & top
  // next 2*(STACK_SEG_U+1)   : Back wall (-Z) bottom & top
  // next 4                   : Outer fore-edge quad (u = 1)
  const stride = (STACK_SEG_U + 1) * 2;
  const totalVerts = stride * 2 + 4;
  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices: number[] = [];

  const dir = side === 'left' ? 1 : -1;

  for (let iu = 0; iu <= STACK_SEG_U; iu++) {
    const u = iu / STACK_SEG_U;
    // Front wall (+Z)
    const fBot = iu * 2;
    const fTop = fBot + 1;
    uvs[fBot * 2] = u;
    uvs[fBot * 2 + 1] = 0;
    uvs[fTop * 2] = u;
    uvs[fTop * 2 + 1] = 1;

    // Back wall (-Z)
    const bBot = stride + iu * 2;
    const bTop = bBot + 1;
    uvs[bBot * 2] = u;
    uvs[bBot * 2 + 1] = 0;
    uvs[bTop * 2] = u;
    uvs[bTop * 2 + 1] = 1;
  }

  for (let iu = 0; iu < STACK_SEG_U; iu++) {
    const fb0 = iu * 2;
    const ft0 = fb0 + 1;
    const fb1 = (iu + 1) * 2;
    const ft1 = fb1 + 1;

    const bb0 = stride + iu * 2;
    const bt0 = bb0 + 1;
    const bb1 = stride + (iu + 1) * 2;
    const bt1 = bb1 + 1;

    if (dir > 0) {
      // Left wing (+X): front (+Z) faces +Z, back (-Z) faces -Z, top faces +Y
      indices.push(fb0, fb1, ft0, ft0, fb1, ft1);
      indices.push(bb0, bt0, bb1, bt0, bt1, bb1);
      indices.push(ft0, ft1, bt0, bt0, ft1, bt1);
    } else {
      // Right wing (-X): reverse winding because X goes negative
      indices.push(fb0, ft0, fb1, ft0, ft1, fb1);
      indices.push(bb0, bb1, bt0, bt0, bb1, bt1);
      indices.push(ft0, bt0, ft1, bt0, bt1, ft1);
    }
  }

  // Fore-edge cap at u = 1
  const feBase = stride * 2;
  uvs[feBase * 2] = 0;
  uvs[feBase * 2 + 1] = 0;
  uvs[(feBase + 1) * 2] = 0;
  uvs[(feBase + 1) * 2 + 1] = 1;
  uvs[(feBase + 2) * 2] = 1;
  uvs[(feBase + 2) * 2 + 1] = 0;
  uvs[(feBase + 3) * 2] = 1;
  uvs[(feBase + 3) * 2 + 1] = 1;

  if (dir > 0) {
    indices.push(feBase, feBase + 2, feBase + 1, feBase + 1, feBase + 2, feBase + 3);
  } else {
    indices.push(feBase, feBase + 1, feBase + 2, feBase + 1, feBase + 3, feBase + 2);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);

  updateSculptedPageStackGeometry(geom, side, 1.3, 1.88, 0.08, 0.075, 0.25);
  return geom;
}

export function updateSculptedPageStackGeometry(
  geom: THREE.BufferGeometry,
  side: 'left' | 'right',
  pageW: number,
  pageH: number,
  stackThick: number,
  archAmp: number,
  fanSlant: number
): void {
  const posAttr = geom.attributes.position as THREE.BufferAttribute;
  const arr = posAttr.array as Float32Array;
  const dir = side === 'left' ? 1 : -1;
  const halfH = (pageH - 0.012) * 0.5;
  const stride = (STACK_SEG_U + 1) * 2;
  const safeThick = Math.max(0.002, stackThick);

  let outerBotX = dir * pageW;
  let outerTopX = dir * pageW;
  let outerTopY = safeThick;

  for (let iu = 0; iu <= STACK_SEG_U; iu++) {
    const u = iu / STACK_SEG_U;
    const baseX = dir * (u * pageW);
    const topY = evalStackHeightAtU(u, safeThick, archAmp);
    // Natural fanned fore-edge slant on upper leaves when open!
    const topX = baseX + dir * (u * u * safeThick * fanSlant);

    if (iu === STACK_SEG_U) {
      outerBotX = baseX;
      outerTopX = topX;
      outerTopY = topY;
    }

    const fBot = (iu * 2) * 3;
    const fTop = fBot + 3;
    arr[fBot] = baseX;
    arr[fBot + 1] = 0;
    arr[fBot + 2] = halfH;

    arr[fTop] = topX;
    arr[fTop + 1] = topY;
    arr[fTop + 2] = halfH;

    const bBot = (stride + iu * 2) * 3;
    const bTop = bBot + 3;
    arr[bBot] = baseX;
    arr[bBot + 1] = 0;
    arr[bBot + 2] = -halfH;

    arr[bTop] = topX;
    arr[bTop + 1] = topY;
    arr[bTop + 2] = -halfH;
  }

  const fe = stride * 2 * 3;
  // Front-bottom, Front-top, Back-bottom, Back-top
  arr[fe] = outerBotX;
  arr[fe + 1] = 0;
  arr[fe + 2] = halfH;

  arr[fe + 3] = outerTopX;
  arr[fe + 4] = outerTopY;
  arr[fe + 5] = halfH;

  arr[fe + 6] = outerBotX;
  arr[fe + 7] = 0;
  arr[fe + 8] = -halfH;

  arr[fe + 9] = outerTopX;
  arr[fe + 10] = outerTopY;
  arr[fe + 11] = -halfH;

  posAttr.needsUpdate = true;
  geom.computeVertexNormals();
}

// ============================================================================
// 3. TOP RESTING READING PAGE GEOMETRY (Matches exact sculpted page-stack crown!)
// ============================================================================

export function createRestingTopPageGeometry(): THREE.BufferGeometry {
  const vertCount = (SHEET_SEG_U + 1) * (SHEET_SEG_V + 1);
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  colors.fill(1);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  for (let iv = 0; iv <= SHEET_SEG_V; iv++) {
    const v = iv / SHEET_SEG_V;
    for (let iu = 0; iu <= SHEET_SEG_U; iu++) {
      const idx = iv * (SHEET_SEG_U + 1) + iu;
      uvs[idx * 2] = iu / SHEET_SEG_U;
      // v = 0 is z = -halfH (near/bottom edge of page), v = 1 is z = +halfH (far/top edge of page)
      uvs[idx * 2 + 1] = v;
    }
  }

  const rowStride = SHEET_SEG_U + 1;
  for (let iv = 0; iv < SHEET_SEG_V; iv++) {
    for (let iu = 0; iu < SHEET_SEG_U; iu++) {
      const a = iv * rowStride + iu;
      const b = a + 1;
      const c = (iv + 1) * rowStride + iu;
      const d = c + 1;
      // Both left and right pages have B-A = (-dx, 0, 0) and C-A = (0, 0, +dz), so (a, b, c) points strictly +Y!
      indices.push(a, b, c, b, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

export function updateRestingTopPageGeometry(
  geom: THREE.BufferGeometry,
  side: 'left' | 'right',
  pageW: number,
  pageH: number,
  baseY: number,
  stackThick: number,
  archAmp: number,
  fanSlant: number,
  overhangSpan = 0,
  overhangShadow = 0
): void {
  const posAttr = geom.attributes.position as THREE.BufferAttribute;
  const colAttr = geom.attributes.color as THREE.BufferAttribute;
  const arr = posAttr.array as Float32Array;
  const colArr = colAttr.array as Float32Array;
  const halfH = (pageH - 0.012) * 0.5;
  const safeThick = Math.max(0.002, stackThick);

  for (let iv = 0; iv <= SHEET_SEG_V; iv++) {
    const v = iv / SHEET_SEG_V;
    const z = (v - 0.5) * (halfH * 2);

    for (let iu = 0; iu <= SHEET_SEG_U; iu++) {
      const texU = iu / SHEET_SEG_U;
      // Left page (+X): texU=0 is outer left fore-edge (+pageW), texU=1 is spine (0)
      // Right page (-X): texU=0 is spine (0), texU=1 is outer right fore-edge (-pageW)
      const distFromSpine = side === 'left' ? 1 - texU : texU;
      const dir = side === 'left' ? 1 : -1;

      const x =
        dir * (distFromSpine * pageW + distFromSpine * distFromSpine * safeThick * fanSlant);
      const y = baseY + evalStackHeightAtU(distFromSpine, safeThick, archAmp) + 0.0018;

      const idx = (iv * (SHEET_SEG_U + 1) + iu) * 3;
      arr[idx] = x;
      arr[idx + 1] = y;
      arr[idx + 2] = z;

      // Soft moving shadow cast onto resting page beneath the rising/descending radial page arch!
      let shade = 1.0;
      if (overhangShadow > 0.001 && overhangSpan > 0.01) {
        const coverMask = 1 - smoothstepEdge(overhangSpan * 0.55, overhangSpan + 0.14, distFromSpine);
        const gutterPinch = 1 - 0.25 * (1 - smoothstepEdge(0.0, 0.22, distFromSpine));
        shade = (1 - overhangShadow * 0.24 * coverMask) * THREE.MathUtils.lerp(1, gutterPinch, overhangShadow);
      }
      colArr[idx] = shade;
      colArr[idx + 1] = shade * (1 - (1 - shade) * 0.08);
      colArr[idx + 2] = shade * (1 - (1 - shade) * 0.18);
    }
  }

  posAttr.needsUpdate = true;
  colAttr.needsUpdate = true;
  geom.computeVertexNormals();
}

// ============================================================================
// 4. TRUE RADIAL HINGED ARCH FLIPPING PAGE SHEET (Rigid & Semi-Rigid Circular Arch!)
// ============================================================================

export function createDeformableFlipSheetGeometry(): THREE.BufferGeometry {
  const vertCount = (SHEET_SEG_U + 1) * (SHEET_SEG_V + 1);
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  colors.fill(1);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  for (let iv = 0; iv <= SHEET_SEG_V; iv++) {
    const v = iv / SHEET_SEG_V;
    for (let iu = 0; iu <= SHEET_SEG_U; iu++) {
      const idx = iv * (SHEET_SEG_U + 1) + iu;
      uvs[idx * 2] = 1 - iu / SHEET_SEG_U;
      uvs[idx * 2 + 1] = v;
    }
  }

  const rowStride = SHEET_SEG_U + 1;
  for (let iv = 0; iv < SHEET_SEG_V; iv++) {
    for (let iu = 0; iu < SHEET_SEG_U; iu++) {
      const a = iv * rowStride + iu;
      const b = a + 1;
      const c = (iv + 1) * rowStride + iu;
      const d = c + 1;
      // At progress = 1 (landed on left +X), B-A = (+dx, 0, 0) and C-A = (0, 0, +dz), so (a, c, b) points +Y!
      indices.push(a, c, b, b, c, d);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.clearGroups();
  geom.addGroup(0, indices.length, 0); // FrontSide: verso face (faces UP +Y when landed on LEFT +X)
  geom.addGroup(0, indices.length, 1); // BackSide: recto face (faces UP +Y when lifting off RIGHT -X)
  return geom;
}

/**
 * Rotates a turning paper leaf along a true circular radial hinge arch around the spine (x = 0)
 * from progress = 0 (resting on right stack, ~180°) through 90° vertical apex to progress = 1 (left stack, ~0°).
 * Supports adjustable pageRigidity (0 = soft wave -> 0.86 = crisp rigid book page -> 1.0 = stiff arch)
 * and archHeight (0.75..1.40) with zero horizontal sliding and per-vertex 3D rim/arch shading!
 */
export function updateDeformableFlipSheetGeometry(
  geom: THREE.BufferGeometry,
  pageW: number,
  pageH: number,
  progress: number,
  rightBaseY: number,
  rightStackThick: number,
  rightArchAmp: number,
  leftBaseY: number,
  leftStackThick: number,
  leftArchAmp: number,
  fanSlant: number,
  pageRigidity: number,
  archHeight: number,
  sheetIndexOffset = 0
): void {
  const posAttr = geom.attributes.position as THREE.BufferAttribute;
  const colAttr = geom.attributes.color as THREE.BufferAttribute;
  const arr = posAttr.array as Float32Array;
  const colArr = colAttr.array as Float32Array;
  const halfH = (pageH - 0.014) * 0.5;

  const rigidity = THREE.MathUtils.clamp(pageRigidity, 0, 1);
  const flexibility = 1 - rigidity;
  const sheetElevation = 0.0032 + sheetIndexOffset * 0.0012;

  // Precompute exact resting segment angles on right (~PI) and left (~0) without branch-cut jumps
  const safeRightThick = Math.max(0.002, rightStackThick);
  const safeLeftThick = Math.max(0.002, leftStackThick);
  const rightRootBaseY =
    rightBaseY + evalStackHeightAtU(0, rightStackThick, rightArchAmp) + sheetElevation;
  const leftRootBaseY =
    leftBaseY + evalStackHeightAtU(0, leftStackThick, leftArchAmp) + sheetElevation;

  let prevRX = 0;
  let prevRY = rightRootBaseY;
  let prevLX = 0;
  let prevLY = leftRootBaseY;

  for (let iu = 1; iu <= SHEET_SEG_U; iu++) {
    const u = iu / SHEET_SEG_U;
    const rX = -(u * pageW + u * u * safeRightThick * fanSlant);
    const rY =
      rightBaseY + evalStackHeightAtU(u, rightStackThick, rightArchAmp) + sheetElevation;
    const dxR = rX - prevRX;
    const dyR = rY - prevRY;
    const alphaR = Math.atan2(dyR, Math.max(0.00001, -dxR));
    SCRATCH_THETA_R[iu - 1] = Math.PI - alphaR;
    SCRATCH_LEN_R[iu - 1] = Math.hypot(dxR, dyR);
    prevRX = rX;
    prevRY = rY;

    const lX = u * pageW + u * u * safeLeftThick * fanSlant;
    const lY =
      leftBaseY + evalStackHeightAtU(u, leftStackThick, leftArchAmp) + sheetElevation;
    const dxL = lX - prevLX;
    const dyL = lY - prevLY;
    SCRATCH_THETA_L[iu - 1] = Math.atan2(dyL, Math.max(0.00001, dxL));
    SCRATCH_LEN_L[iu - 1] = Math.hypot(dxL, dyL);
    prevLX = lX;
    prevLY = lY;
  }

  // Rigid pages swing cohesively along the full spine hinge with minimal corner twist
  const cornerLead = 0.010 + flexibility * 0.062;

  for (let iv = 0; iv <= SHEET_SEG_V; iv++) {
    const v = iv / SHEET_SEG_V;
    const z = (v - 0.5) * (halfH * 2);

    const rowP = clamp01(progress * (1 + cornerLead) - v * cornerLead);
    const harmonicTurn = 0.5 - 0.5 * Math.cos(rowP * Math.PI);
    const smoothTurn = smootherstep01(rowP);
    // Harmonic cosine pacing keeps rigid pages lingering gracefully up in the circular arch!
    const turn = THREE.MathUtils.lerp(smoothTurn, harmonicTurn, rigidity * 0.68);

    const inAir = Math.sin(turn * Math.PI);
    const verticalArchScale = 1 + (archHeight - 1) * inAir;
    const rootY =
      THREE.MathUtils.lerp(rightRootBaseY, leftRootBaseY, turn) +
      0.016 * archHeight * inAir;

    let curX = 0;
    let curY = rootY;
    let avgAngle = Math.PI * (1 - turn);

    for (let iu = 0; iu <= SHEET_SEG_U; iu++) {
      const u = iu / SHEET_SEG_U;

      if (iu > 0) {
        const segIdx = iu - 1;
        const uMid = (iu - 0.5) / SHEET_SEG_U;
        const baseSegTheta = THREE.MathUtils.lerp(
          SCRATCH_THETA_R[segIdx],
          SCRATCH_THETA_L[segIdx],
          turn
        );
        const segLen = THREE.MathUtils.lerp(
          SCRATCH_LEN_R[segIdx],
          SCRATCH_LEN_L[segIdx],
          turn
        );

        // Gentle initial fore-edge peel + crisp single-arc cylindrical paper camber + optional soft trail
        const liftPeel =
          -inAir *
          (1 - turn) *
          (0.065 + flexibility * 0.19) *
          Math.pow(uMid, 0.9);
        const rigidCamber = -inAir * (0.10 + flexibility * 0.08) * (0.44 - uMid);
        const softTrail =
          inAir *
          Math.sin((turn - 0.30) * Math.PI) *
          flexibility *
          0.36 *
          Math.pow(uMid, 1.25);

        const segTheta = THREE.MathUtils.clamp(
          baseSegTheta + liftPeel + rigidCamber + softTrail,
          -0.18,
          Math.PI + 0.18
        );
        avgAngle = segTheta;

        curX += Math.cos(segTheta) * segLen;
        curY += Math.sin(segTheta) * segLen * verticalArchScale;
      }

      let finalY = curY;
      if (curX < -0.002) {
        const ru = clamp01(-curX / Math.max(0.01, pageW));
        const floorR =
          rightBaseY + evalStackHeightAtU(ru, rightStackThick, rightArchAmp) + 0.0028;
        if (finalY < floorR) finalY = floorR;
      } else if (curX > 0.002) {
        const lu = clamp01(curX / Math.max(0.01, pageW));
        const floorL =
          leftBaseY + evalStackHeightAtU(lu, leftStackThick, leftArchAmp) + 0.0028;
        if (finalY < floorL) finalY = floorL;
      }

      const idx = (iv * (SHEET_SEG_U + 1) + iu) * 3;
      arr[idx] = curX;
      arr[idx + 1] = finalY;
      arr[idx + 2] = z;

      // Per-vertex 3D arch illumination, spine-gutter AO, and crisp cut-paper edge silhouette
      const gutterAO = 1 - inAir * 0.22 * (1 - smoothstepEdge(0.0, 0.30, u));
      const crestGlow = 1 + inAir * 0.055 * u * Math.max(0, Math.sin(avgAngle));
      const angleContrast = 1 - inAir * 0.075 * Math.abs(Math.cos(avgAngle));
      const isForeEdge = iu === SHEET_SEG_U;
      const isTopBotEdge = iv === 0 || iv === SHEET_SEG_V;
      const rimTone = isForeEdge
        ? 1 - 0.25 * inAir
        : isTopBotEdge
        ? 1 - 0.17 * inAir
        : 1.0;

      const shade = gutterAO * crestGlow * angleContrast * rimTone;
      colArr[idx] = Math.min(1.06, shade);
      colArr[idx + 1] = Math.min(1.05, shade * (1 - 0.024 * inAir * (1 - rimTone * 0.5)));
      colArr[idx + 2] = Math.min(1.04, shade * (1 - 0.052 * inAir * (1 - gutterAO * 0.5)));
    }
  }

  posAttr.needsUpdate = true;
  colAttr.needsUpdate = true;
  geom.computeVertexNormals();
}

// ============================================================================
// 5. DEFORMABLE FRONT COVER (Flexible card bend for Paperback vs Rigid board for Hardcover!)
// ============================================================================

export function createDeformableFrontCoverGeometry(): THREE.BufferGeometry {
  // Thin 3D slab with top/outer face, bottom/inner face, and 3 outer rim walls so cover thickness is physically accurate!
  const gridCount = (COVER_SEG_U + 1) * (COVER_SEG_V + 1);
  const totalVerts = gridCount * 2;
  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices: number[] = [];

  for (let layer = 0; layer < 2; layer++) {
    const base = layer * gridCount;
    for (let iv = 0; iv <= COVER_SEG_V; iv++) {
      const v = iv / COVER_SEG_V;
      for (let iu = 0; iu <= COVER_SEG_U; iu++) {
        const idx = base + iv * (COVER_SEG_U + 1) + iu;
        uvs[idx * 2] = iu / COVER_SEG_U;
        uvs[idx * 2 + 1] = v;
      }
    }
  }

  const stride = COVER_SEG_U + 1;
  const outerIndices: number[] = [];
  const innerIndices: number[] = [];

  for (let iv = 0; iv < COVER_SEG_V; iv++) {
    for (let iu = 0; iu < COVER_SEG_U; iu++) {
      const a0 = iv * stride + iu;
      const b0 = a0 + 1;
      const c0 = (iv + 1) * stride + iu;
      const d0 = c0 + 1;
      outerIndices.push(a0, b0, c0, b0, d0, c0);

      const a1 = gridCount + a0;
      const b1 = gridCount + b0;
      const c1 = gridCount + c0;
      const d1 = gridCount + d0;
      innerIndices.push(a1, c1, b1, b1, c1, d1);
    }
  }

  // Stitch fore-edge (iu = COVER_SEG_U), top edge (iv = 0), and bottom edge (iv = COVER_SEG_V)
  for (let iv = 0; iv < COVER_SEG_V; iv++) {
    const t0 = iv * stride + COVER_SEG_U;
    const t1 = (iv + 1) * stride + COVER_SEG_U;
    const b0 = gridCount + t0;
    const b1 = gridCount + t1;
    outerIndices.push(t0, b0, t1, t1, b0, b1);
  }
  for (let iu = 0; iu < COVER_SEG_U; iu++) {
    // Top (-Z, iv = 0)
    const t0 = iu;
    const t1 = iu + 1;
    const b0 = gridCount + t0;
    const b1 = gridCount + t1;
    outerIndices.push(t0, b0, t1, t1, b0, b1);

    // Bottom (+Z, iv = COVER_SEG_V)
    const st0 = COVER_SEG_V * stride + iu;
    const st1 = st0 + 1;
    const sb0 = gridCount + st0;
    const sb1 = gridCount + st1;
    outerIndices.push(st0, st1, sb0, st1, sb1, sb0);
  }

  indices.push(...outerIndices, ...innerIndices);

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.clearGroups();
  geom.addGroup(0, outerIndices.length, 0); // Outer jacket / card artwork
  geom.addGroup(outerIndices.length, innerIndices.length, 1); // Inner card / endpaper
  return geom;
}

export function updateDeformableFrontCoverGeometry(
  geom: THREE.BufferGeometry,
  coverW: number,
  coverH: number,
  coverThick: number,
  openProgress: number,
  closedSpineTopY: number,
  openRestTopY: number,
  isHardcover: boolean,
  pageRigidity: number,
  archHeight: number
): void {
  const posAttr = geom.attributes.position as THREE.BufferAttribute;
  const arr = posAttr.array as Float32Array;
  const gridCount = (COVER_SEG_U + 1) * (COVER_SEG_V + 1);
  const halfH = coverH * 0.5;
  const ds = coverW / COVER_SEG_U;
  const halfThick = coverThick * 0.5;
  const rigidity = THREE.MathUtils.clamp(pageRigidity, 0, 1);

  // Paperbacks flex with a crisp card camber proportional to (1 - rigidity); Hardcovers swing stiffly!
  const flexStrength = isHardcover ? 0.0 : 0.14 + (1 - rigidity) * 0.30;

  for (let iv = 0; iv <= COVER_SEG_V; iv++) {
    const v = iv / COVER_SEG_V;
    const z = (v - 0.5) * (halfH * 2);

    const cornerLead = isHardcover ? 0.0 : 0.012 + (1 - rigidity) * 0.045;
    const rowP = clamp01(openProgress * (1 + cornerLead) - v * cornerLead);
    const turn = THREE.MathUtils.lerp(
      smootherstep01(rowP),
      0.5 - 0.5 * Math.cos(rowP * Math.PI),
      0.55
    );

    const spineAngle = Math.PI * (1 - turn);
    const inAir = Math.sin(turn * Math.PI);
    const verticalArchScale = 1 + (archHeight - 1) * inAir * 0.7;
    const hingeDropT = smoothstepEdge(0.24, 0.96, turn);
    const rootY = THREE.MathUtils.lerp(closedSpineTopY, openRestTopY, hingeDropT);
    const flexWave = -inAir * flexStrength * 0.55;

    let cx = 0;
    let cy = rootY;

    for (let iu = 0; iu <= COVER_SEG_U; iu++) {
      let segAngle = spineAngle;
      if (iu > 0) {
        const uMid = (iu - 0.5) / COVER_SEG_U;
        segAngle = THREE.MathUtils.clamp(
          spineAngle + flexWave * Math.pow(uMid, 1.15),
          0.0,
          Math.PI
        );
        cx += Math.cos(segAngle) * ds;
        cy += Math.sin(segAngle) * ds * verticalArchScale;
      } else if (COVER_SEG_U > 0) {
        segAngle = THREE.MathUtils.clamp(spineAngle, 0.0, Math.PI);
      }

      const nx = Math.sin(segAngle) * halfThick;
      const ny = -Math.cos(segAngle) * halfThick;

      const iOuter = (iv * (COVER_SEG_U + 1) + iu) * 3;
      const iInner = (gridCount + iv * (COVER_SEG_U + 1) + iu) * 3;

      arr[iOuter] = cx + nx;
      arr[iOuter + 1] = Math.max(0.001, cy + ny);
      arr[iOuter + 2] = z;

      arr[iInner] = cx - nx;
      arr[iInner + 1] = Math.max(0.001 + coverThick * 0.55, cy - ny);
      arr[iInner + 2] = z;
    }
  }

  posAttr.needsUpdate = true;
  geom.computeVertexNormals();
}

// ============================================================================
// 6. 3D RIGID ARCH TRAJECTORY & LIVE PAGE-RIB VISUALIZER GEOMETRIES
// ============================================================================

/**
 * Builds a LineSegments geometry for the 3D semicircular radial arch guide above the spine:
 * - 3 outer semicircular arch arcs (near z=-halfH, mid z=0, far z=+halfH)
 * - 1 inner mid-radius arch arc (0.58 * pageW at near edge)
 * - 5 radial fan angle spokes (30°, 60°, 90°, 120°, 150°) + 1 spine hinge axis line
 */
export function createArchGuideLineGeometry(): THREE.BufferGeometry {
  // 4 arcs * ARCH_GUIDE_ARC_SEGS segments + 5 spokes + 1 spine axis = (4 * 44 + 6) * 2 vertices
  const segCount = 4 * ARCH_GUIDE_ARC_SEGS + 6;
  const positions = new Float32Array(segCount * 2 * 3);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geom;
}

export function updateArchGuideLineGeometry(
  geom: THREE.BufferGeometry,
  radius: number,
  pageH: number,
  spinePivotY: number,
  archHeight: number
): void {
  const posAttr = geom.attributes.position as THREE.BufferAttribute;
  const arr = posAttr.array as Float32Array;
  const halfH = (pageH - 0.014) * 0.5;
  let ptr = 0;

  const writeSeg = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number
  ) => {
    arr[ptr++] = x0;
    arr[ptr++] = y0;
    arr[ptr++] = z0;
    arr[ptr++] = x1;
    arr[ptr++] = y1;
    arr[ptr++] = z1;
  };

  const arcSpecs: Array<{ r: number; z: number }> = [
    { r: radius, z: -halfH },
    { r: radius, z: 0 },
    { r: radius, z: halfH },
    { r: radius * 0.58, z: -halfH }
  ];

  const minTheta = 0.04 * Math.PI;
  const maxTheta = 0.96 * Math.PI;

  for (const spec of arcSpecs) {
    for (let i = 0; i < ARCH_GUIDE_ARC_SEGS; i++) {
      const t0 = THREE.MathUtils.lerp(minTheta, maxTheta, i / ARCH_GUIDE_ARC_SEGS);
      const t1 = THREE.MathUtils.lerp(minTheta, maxTheta, (i + 1) / ARCH_GUIDE_ARC_SEGS);
      const s0 = Math.sin(t0);
      const s1 = Math.sin(t1);
      const scale0 = 1 + (archHeight - 1) * s0;
      const scale1 = 1 + (archHeight - 1) * s1;
      writeSeg(
        Math.cos(t0) * spec.r,
        spinePivotY + s0 * spec.r * scale0,
        spec.z,
        Math.cos(t1) * spec.r,
        spinePivotY + s1 * spec.r * scale1,
        spec.z
      );
    }
  }

  // 5 radial angle spokes at near edge (-halfH): 30°, 60°, 90°, 120°, 150°
  const spokeAngles = [
    Math.PI / 6,
    Math.PI / 3,
    Math.PI / 2,
    (2 * Math.PI) / 3,
    (5 * Math.PI) / 6
  ];
  for (const ang of spokeAngles) {
    const s = Math.sin(ang);
    const scale = 1 + (archHeight - 1) * s;
    writeSeg(
      0,
      spinePivotY,
      -halfH,
      Math.cos(ang) * radius,
      spinePivotY + s * radius * scale,
      -halfH
    );
  }

  // Central spine hinge pivot axis
  writeSeg(0, spinePivotY, -halfH - 0.10, 0, spinePivotY, halfH + 0.10);

  posAttr.needsUpdate = true;
}

/**
 * Builds a LineSegments geometry that traces the live 3D arch silhouette of an active flipping sheet:
 * - Near arch rib (iv = 0, iu = 0..SHEET_SEG_U)
 * - Far arch rib (iv = SHEET_SEG_V, iu = 0..SHEET_SEG_U)
 * - Fore-edge rib (iu = SHEET_SEG_U, iv = 0..SHEET_SEG_V)
 */
export function createSheetArchRibGeometry(): THREE.BufferGeometry {
  const segCount = SHEET_SEG_U * 2 + SHEET_SEG_V;
  const positions = new Float32Array(segCount * 2 * 3);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geom;
}

export function updateSheetArchRibGeometryFromSheet(
  ribGeom: THREE.BufferGeometry,
  sheetGeom: THREE.BufferGeometry
): void {
  const src = (sheetGeom.attributes.position as THREE.BufferAttribute).array as Float32Array;
  const dstAttr = ribGeom.attributes.position as THREE.BufferAttribute;
  const dst = dstAttr.array as Float32Array;
  const rowStride = SHEET_SEG_U + 1;
  let ptr = 0;

  const copySeg = (idx0: number, idx1: number) => {
    const b0 = idx0 * 3;
    const b1 = idx1 * 3;
    dst[ptr++] = src[b0];
    dst[ptr++] = src[b0 + 1] + 0.0022;
    dst[ptr++] = src[b0 + 2];
    dst[ptr++] = src[b1];
    dst[ptr++] = src[b1 + 1] + 0.0022;
    dst[ptr++] = src[b1 + 2];
  };

  // Near cross-section arch rib (iv = 0)
  for (let iu = 0; iu < SHEET_SEG_U; iu++) {
    copySeg(iu, iu + 1);
  }
  // Far cross-section arch rib (iv = SHEET_SEG_V)
  const farBase = SHEET_SEG_V * rowStride;
  for (let iu = 0; iu < SHEET_SEG_U; iu++) {
    copySeg(farBase + iu, farBase + iu + 1);
  }
  // Outer fore-edge rib (iu = SHEET_SEG_U)
  for (let iv = 0; iv < SHEET_SEG_V; iv++) {
    copySeg(iv * rowStride + SHEET_SEG_U, (iv + 1) * rowStride + SHEET_SEG_U);
  }

  dstAttr.needsUpdate = true;
}
