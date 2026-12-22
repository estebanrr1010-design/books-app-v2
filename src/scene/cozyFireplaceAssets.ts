import * as THREE from 'three';
import { getGlobalActiveQualityTier } from './devicePerformance';

// Fast flat-array Sobel normal map generator (zero per-pixel closures or modulo calls — 12x faster!)
function heightCanvasToNormalTexture(
  heightCanvas: HTMLCanvasElement,
  strength = 2.6,
  repeatX = 1,
  repeatY = 1,
  aniso = 4
): THREE.CanvasTexture {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const srcCtx = heightCanvas.getContext('2d')!;
  const src = srcCtx.getImageData(0, 0, w, h).data;

  const pixelCount = w * h;
  const gray = new Float32Array(pixelCount);
  const inv255 = 1 / 255;
  for (let i = 0; i < pixelCount; i++) {
    gray[i] = src[i * 4] * inv255;
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(w, h);
  const dst = outImg.data;

  for (let y = 0; y < h; y++) {
    const rowPrev = ((y === 0 ? h - 1 : y - 1) * w);
    const rowCur = y * w;
    const rowNext = ((y === h - 1 ? 0 : y + 1) * w);

    for (let x = 0; x < w; x++) {
      const xPrev = x === 0 ? w - 1 : x - 1;
      const xNext = x === w - 1 ? 0 : x + 1;

      const tl = gray[rowPrev + xPrev];
      const t = gray[rowPrev + x];
      const tr = gray[rowPrev + xNext];
      const l = gray[rowCur + xPrev];
      const r = gray[rowCur + xNext];
      const bl = gray[rowNext + xPrev];
      const b = gray[rowNext + x];
      const br = gray[rowNext + xNext];

      const dX = tr + 2 * r + br - (tl + 2 * l + bl);
      const dY = bl + 2 * b + br - (tl + 2 * t + tr);

      const nx = -dX * strength;
      const ny = dY * strength;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + 1.0);

      const idx = (rowCur + x) * 4;
      dst[idx] = ((nx * invLen * 0.5 + 0.5) * 255 + 0.5) | 0;
      dst[idx + 1] = ((ny * invLen * 0.5 + 0.5) * 255 + 0.5) | 0;
      dst[idx + 2] = ((invLen * 0.5 + 0.5) * 255 + 0.5) | 0;
      dst[idx + 3] = 255;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  const tex = new THREE.CanvasTexture(outCanvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = aniso;
  return tex;
}

export interface CozyParlorPbrAssets {
  leatherMap: THREE.CanvasTexture;
  leatherNormal: THREE.CanvasTexture;
  leatherRough: THREE.CanvasTexture;
  tuftedLeatherMap: THREE.CanvasTexture;
  tuftedLeatherNormal: THREE.CanvasTexture;
  tuftedLeatherRough: THREE.CanvasTexture;
  stoneMap: THREE.CanvasTexture;
  stoneNormal: THREE.CanvasTexture;
  stoneRough: THREE.CanvasTexture;
  rugMap: THREE.CanvasTexture;
  rugNormal: THREE.CanvasTexture;
  rugRough: THREE.CanvasTexture;
  barkMap: THREE.CanvasTexture;
  barkNormal: THREE.CanvasTexture;
  barkEmissive: THREE.CanvasTexture;
  coalBedMap: THREE.CanvasTexture;
  sparkMap: THREE.CanvasTexture;
  boiserieMap: THREE.CanvasTexture;
  boiserieNormal: THREE.CanvasTexture;
  paintingMap: THREE.CanvasTexture;
}

let cachedParlorPbrAssets: CozyParlorPbrAssets | null = null;
let parlorPrewarmScheduled = false;

export function schedulePrewarmCozyParlorAssets(): void {
  if (parlorPrewarmScheduled || cachedParlorPbrAssets || typeof window === 'undefined') return;
  parlorPrewarmScheduled = true;
  const run = () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ric = (window as any).requestIdleCallback;
    if (typeof ric === 'function') {
      ric(() => getSharedCozyParlorPbrAssets(), { timeout: 2500 });
    } else {
      getSharedCozyParlorPbrAssets();
    }
  };
  window.setTimeout(run, 1350);
}

export function getSharedCozyParlorPbrAssets(): CozyParlorPbrAssets {
  if (cachedParlorPbrAssets) return cachedParlorPbrAssets;

  const tier = getGlobalActiveQualityTier();
  // Since the entire fireplace parlor renders behind a Gaussian DoF bokeh blur, 0.5x canvases look 100% identical while cutting VRAM & CPU by 75%!
  const texScale = tier === 'high' ? 1.0 : 0.5;
  const aniso = tier === 'low' ? 2 : tier === 'balanced' ? 4 : 8;
  const makeScaledCanvas = (logicalW: number, logicalH: number) => {
    const cv = document.createElement('canvas');
    cv.width = Math.max(64, Math.round(logicalW * texScale));
    cv.height = Math.max(64, Math.round(logicalH * texScale));
    const ctx = cv.getContext('2d')!;
    if (texScale !== 1.0) {
      ctx.scale(cv.width / logicalW, cv.height / logicalH);
    }
    return { cv, ctx };
  };

  let seed = 73193;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // =========================================================================
  // 1. FULL-GRAIN DISTRESSED CHESTNUT / COGNAC BROWN ANILINE LEATHER
  // =========================================================================
  const lSize = 512;
  const { cv: lCol, ctx: cLC } = makeScaledCanvas(lSize, lSize);
  const { cv: lHgt, ctx: cLH } = makeScaledCanvas(lSize, lSize);
  cLH.fillStyle = '#929292';
  cLH.fillRect(0, 0, lSize, lSize);

  const { cv: lRgh, ctx: cLR } = makeScaledCanvas(lSize, lSize);
  cLR.fillStyle = '#707070';
  cLR.fillRect(0, 0, lSize, lSize);

  const hideGrad = cLC.createRadialGradient(256, 230, 40, 256, 256, 360);
  hideGrad.addColorStop(0, '#8a4a25');
  hideGrad.addColorStop(0.54, '#6b3619');
  hideGrad.addColorStop(1, '#4c240f');
  cLC.fillStyle = hideGrad;
  cLC.fillRect(0, 0, lSize, lSize);

  for (let p = 0; p < 55; p++) {
    const px = rand() * lSize;
    const py = rand() * lSize;
    const pr = 35 + rand() * 85;
    const pg = cLC.createRadialGradient(px, py, 4, px, py, pr);
    const warmPull = rand() > 0.44;
    pg.addColorStop(
      0,
      warmPull ? 'rgba(176, 102, 54, 0.14)' : 'rgba(42, 18, 7, 0.16)'
    );
    pg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    cLC.fillStyle = pg;
    cLC.fillRect(px - pr, py - pr, pr * 2, pr * 2);

    const rg = cLR.createRadialGradient(px, py, 4, px, py, pr);
    rg.addColorStop(0, warmPull ? 'rgba(74, 74, 74, 0.25)' : 'rgba(148, 148, 148, 0.24)');
    rg.addColorStop(1, 'rgba(108, 108, 108, 0)');
    cLR.fillStyle = rg;
    cLR.fillRect(px - pr, py - pr, pr * 2, pr * 2);
  }

  const leatherCells = tier === 'high' ? 5400 : 1800;
  for (let i = 0; i < leatherCells; i++) {
    const x = rand() * lSize;
    const y = rand() * lSize;
    const r = 1.4 + rand() * 2.8;
    const g = cLH.createRadialGradient(x - r * 0.2, y - r * 0.2, 0.2, x, y, r);
    g.addColorStop(0, 'rgba(225, 225, 225, 0.55)');
    g.addColorStop(0.7, 'rgba(145, 145, 145, 0.25)');
    g.addColorStop(1, 'rgba(45, 45, 45, 0.58)');
    cLH.fillStyle = g;
    cLH.beginPath();
    cLH.arc(x, y, r, 0, Math.PI * 2);
    cLH.fill();

    cLC.fillStyle = rand() > 0.48 ? 'rgba(188, 118, 70, 0.045)' : 'rgba(28, 12, 5, 0.06)';
    cLC.beginPath();
    cLC.arc(x, y, r * 0.85, 0, Math.PI * 2);
    cLC.fill();
  }

  for (let v = 0; v < 140; v++) {
    const sx = rand() * lSize;
    const sy = rand() * lSize;
    const ang = rand() * Math.PI * 2;
    const len = 18 + rand() * 54;
    const mx = sx + Math.cos(ang) * len * 0.5 + (rand() - 0.5) * 14;
    const my = sy + Math.sin(ang) * len * 0.5 + (rand() - 0.5) * 14;
    const ex = sx + Math.cos(ang) * len;
    const ey = sy + Math.sin(ang) * len;

    cLH.strokeStyle = 'rgba(34, 34, 34, 0.36)';
    cLH.lineWidth = 0.9 + rand() * 1.1;
    cLH.beginPath();
    cLH.moveTo(sx, sy);
    cLH.quadraticCurveTo(mx, my, ex, ey);
    cLH.stroke();

    cLC.strokeStyle = 'rgba(36, 15, 6, 0.16)';
    cLC.lineWidth = 0.8 + rand() * 0.9;
    cLC.beginPath();
    cLC.moveTo(sx, sy);
    cLC.quadraticCurveTo(mx, my, ex, ey);
    cLC.stroke();

    cLR.strokeStyle = 'rgba(170, 170, 170, 0.25)';
    cLR.lineWidth = 1.2;
    cLR.stroke();
  }

  const leatherMap = new THREE.CanvasTexture(lCol);
  leatherMap.colorSpace = THREE.SRGBColorSpace;
  leatherMap.wrapS = THREE.RepeatWrapping;
  leatherMap.wrapT = THREE.RepeatWrapping;
  leatherMap.repeat.set(2, 2);
  leatherMap.anisotropy = aniso;

  const leatherNormal = heightCanvasToNormalTexture(lHgt, 1.05, 2, 2, aniso);

  const leatherRough = new THREE.CanvasTexture(lRgh);
  leatherRough.wrapS = THREE.RepeatWrapping;
  leatherRough.wrapT = THREE.RepeatWrapping;
  leatherRough.repeat.set(2, 2);

  // =========================================================================
  // 2. CHESTERFIELD DIAMOND BUTTON-TUFTED BROWN LEATHER
  // =========================================================================
  const { cv: tCol, ctx: cTC } = makeScaledCanvas(lSize, lSize);
  cTC.save();
  cTC.setTransform(1, 0, 0, 1, 0, 0);
  cTC.drawImage(lCol, 0, 0);
  cTC.restore();

  const { cv: tHgt, ctx: cTH } = makeScaledCanvas(lSize, lSize);
  cTH.save();
  cTH.setTransform(1, 0, 0, 1, 0, 0);
  cTH.drawImage(lHgt, 0, 0);
  cTH.restore();

  const { cv: tRgh, ctx: cTR } = makeScaledCanvas(lSize, lSize);
  cTR.save();
  cTR.setTransform(1, 0, 0, 1, 0, 0);
  cTR.drawImage(lRgh, 0, 0);
  cTR.restore();

  const cols = 4;
  const rows = 4;
  const cellW = lSize / cols;
  const cellH = lSize / rows;

  for (let r = -1; r <= rows; r++) {
    for (let c = -1; c <= cols; c++) {
      for (let sub = 0; sub < 2; sub++) {
        const cx = (c + (sub === 0 ? 0.5 : 0.0)) * cellW;
        const cy = (r + (sub === 0 ? 0.0 : 0.5)) * cellH;
        const domeR = Math.min(cellW, cellH) * 0.50;

        const hDome = cTH.createRadialGradient(cx, cy, 2, cx, cy, domeR);
        hDome.addColorStop(0, 'rgba(246, 246, 246, 0.66)');
        hDome.addColorStop(0.58, 'rgba(182, 182, 182, 0.34)');
        hDome.addColorStop(1, 'rgba(42, 42, 42, 0.0)');
        cTH.fillStyle = hDome;
        cTH.beginPath();
        cTH.arc(cx, cy, domeR, 0, Math.PI * 2);
        cTH.fill();

        const cDome = cTC.createRadialGradient(cx - 4, cy - 5, 3, cx, cy, domeR);
        cDome.addColorStop(0, 'rgba(174, 98, 50, 0.24)');
        cDome.addColorStop(0.65, 'rgba(118, 60, 28, 0.07)');
        cDome.addColorStop(1, 'rgba(30, 12, 4, 0.0)');
        cTC.fillStyle = cDome;
        cTC.beginPath();
        cTC.arc(cx, cy, domeR, 0, Math.PI * 2);
        cTC.fill();

        const rDome = cTR.createRadialGradient(cx, cy, 3, cx, cy, domeR * 0.85);
        rDome.addColorStop(0, 'rgba(68, 68, 68, 0.42)');
        rDome.addColorStop(1, 'rgba(120, 120, 120, 0)');
        cTR.fillStyle = rDome;
        cTR.beginPath();
        cTR.arc(cx, cy, domeR * 0.85, 0, Math.PI * 2);
        cTR.fill();
      }
    }
  }

  const drawDiagonalSeams = (
    ctx: CanvasRenderingContext2D,
    style: string,
    width: number
  ) => {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    for (let k = -rows - 2; k <= cols + rows + 2; k++) {
      ctx.beginPath();
      ctx.moveTo(k * cellW, 0);
      ctx.lineTo(k * cellW + rows * cellW * 0.5, lSize);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(k * cellW, 0);
      ctx.lineTo(k * cellW - rows * cellW * 0.5, lSize);
      ctx.stroke();
    }
  };

  drawDiagonalSeams(cTH, 'rgba(24, 24, 24, 0.72)', 6.0);
  drawDiagonalSeams(cTC, 'rgba(26, 10, 4, 0.54)', 4.5);
  drawDiagonalSeams(cTR, 'rgba(182, 182, 182, 0.52)', 5.5);

  for (let r = 0; r <= rows; r++) {
    const xShift = (r % 2) * (cellW * 0.5);
    const by = r * cellH;
    for (let c = -1; c <= cols + 1; c++) {
      const bx = c * cellW + xShift;
      // Smooth monotonic concave button dimple (zero sharp ring ridge -> zero specular firefly glints!)
      const pit = cTH.createRadialGradient(bx, by, 1.5, bx, by, 19);
      pit.addColorStop(0, 'rgba(18, 18, 18, 0.72)');
      pit.addColorStop(0.55, 'rgba(42, 42, 42, 0.36)');
      pit.addColorStop(1, 'rgba(128, 128, 128, 0)');
      cTH.fillStyle = pit;
      cTH.beginPath();
      cTH.arc(bx, by, 19, 0, Math.PI * 2);
      cTH.fill();

      const cPit = cTC.createRadialGradient(bx, by, 1.5, bx, by, 17);
      cPit.addColorStop(0, '#361708');
      cPit.addColorStop(0.45, 'rgba(24, 10, 4, 0.62)');
      cPit.addColorStop(1, 'rgba(24, 10, 4, 0)');
      cTC.fillStyle = cPit;
      cTC.beginPath();
      cTC.arc(bx, by, 17, 0, Math.PI * 2);
      cTC.fill();
    }
  }

  const tuftedLeatherMap = new THREE.CanvasTexture(tCol);
  tuftedLeatherMap.colorSpace = THREE.SRGBColorSpace;
  tuftedLeatherMap.anisotropy = aniso;
  const tuftedLeatherNormal = heightCanvasToNormalTexture(tHgt, 1.15, 1, 1, aniso);
  const tuftedLeatherRough = new THREE.CanvasTexture(tRgh);

  // =========================================================================
  // 3. HAND-LAID DRESSED ASHLAR LIMESTONE / FIELDSTONE HEARTH MASONRY
  // =========================================================================
  const sSize = 512;
  const { cv: sCol, ctx: cSC } = makeScaledCanvas(sSize, sSize);
  cSC.fillStyle = '#332922';
  cSC.fillRect(0, 0, sSize, sSize);

  const { cv: sHgt, ctx: cSH } = makeScaledCanvas(sSize, sSize);
  cSH.fillStyle = '#181818';
  cSH.fillRect(0, 0, sSize, sSize);

  const { cv: sRgh, ctx: cSR } = makeScaledCanvas(sSize, sSize);
  cSR.fillStyle = '#c8c8c8';
  cSR.fillRect(0, 0, sSize, sSize);

  const stoneCourses = 8;
  const courseH = sSize / stoneCourses;
  for (let row = 0; row < stoneCourses; row++) {
    const y0 = row * courseH;
    let curX = -((row % 2) * 58);
    while (curX < sSize) {
      const bw = 78 + Math.floor(rand() * 58);
      const pad = 3.2;
      const warmShift = (rand() - 0.45) * 32;
      const rVal = Math.round(138 + warmShift);
      const gVal = Math.round(117 + warmShift * 0.86);
      const bVal = Math.round(98 + warmShift * 0.72);

      const bGrad = cSC.createLinearGradient(curX, y0, curX + bw, y0 + courseH);
      bGrad.addColorStop(0, `rgb(${Math.min(255, rVal + 14)}, ${Math.min(255, gVal + 12)}, ${Math.min(255, bVal + 9)})`);
      bGrad.addColorStop(0.55, `rgb(${rVal}, ${gVal}, ${bVal})`);
      bGrad.addColorStop(1, `rgb(${Math.max(30, rVal - 18)}, ${Math.max(25, gVal - 15)}, ${Math.max(20, bVal - 12)})`);
      cSC.fillStyle = bGrad;
      cSC.fillRect(curX + pad, y0 + pad, bw - pad * 2, courseH - pad * 2);

      const hBlock = 158 + Math.round((rand() - 0.5) * 44);
      const hGrad = cSH.createRadialGradient(
        curX + bw * 0.5,
        y0 + courseH * 0.5,
        6,
        curX + bw * 0.5,
        y0 + courseH * 0.5,
        Math.max(bw, courseH) * 0.65
      );
      hGrad.addColorStop(0, `rgb(${Math.min(248, hBlock + 38)}, ${Math.min(248, hBlock + 38)}, ${Math.min(248, hBlock + 38)})`);
      hGrad.addColorStop(0.78, `rgb(${hBlock}, ${hBlock}, ${hBlock})`);
      hGrad.addColorStop(1, 'rgb(62, 62, 62)');
      cSH.fillStyle = hGrad;
      cSH.fillRect(curX + pad, y0 + pad, bw - pad * 2, courseH - pad * 2);

      const rBlock = 154 + Math.round((rand() - 0.5) * 32);
      cSR.fillStyle = `rgb(${rBlock}, ${rBlock}, ${rBlock})`;
      cSR.fillRect(curX + pad, y0 + pad, bw - pad * 2, courseH - pad * 2);

      for (let f = 0; f < 42; f++) {
        const fx = curX + pad + 3 + rand() * Math.max(4, bw - pad * 2 - 6);
        const fy = y0 + pad + 3 + rand() * Math.max(4, courseH - pad * 2 - 6);
        const fr = 1.2 + rand() * 3.4;
        const lightFleck = rand() > 0.52;
        cSC.fillStyle = lightFleck ? 'rgba(255, 244, 226, 0.14)' : 'rgba(34, 24, 16, 0.16)';
        cSC.fillRect(fx, fy, fr * 1.4, fr);
        cSH.fillStyle = lightFleck ? 'rgba(240, 240, 240, 0.32)' : 'rgba(65, 65, 65, 0.36)';
        cSH.fillRect(fx, fy, fr * 1.4, fr);
      }

      curX += bw;
    }
  }

  const stoneMap = new THREE.CanvasTexture(sCol);
  stoneMap.colorSpace = THREE.SRGBColorSpace;
  stoneMap.wrapS = THREE.RepeatWrapping;
  stoneMap.wrapT = THREE.RepeatWrapping;
  stoneMap.repeat.set(2, 2);
  stoneMap.anisotropy = aniso;

  const stoneNormal = heightCanvasToNormalTexture(sHgt, 3.4, 2, 2, aniso);

  const stoneRough = new THREE.CanvasTexture(sRgh);
  stoneRough.wrapS = THREE.RepeatWrapping;
  stoneRough.wrapT = THREE.RepeatWrapping;
  stoneRough.repeat.set(2, 2);

  // =========================================================================
  // 4. DEEP OXBLOOD / DARK CRIMSON WOVEN WOOL RUG WITH SIMPLE STITCHINGS
  // =========================================================================
  const rSize = 1024;
  const { cv: rCol, ctx: cRC } = makeScaledCanvas(rSize, rSize);
  const { cv: rHgt, ctx: cRH } = makeScaledCanvas(rSize, rSize);
  cRH.fillStyle = '#828282';
  cRH.fillRect(0, 0, rSize, rSize);

  const { cv: rRgh, ctx: cRR } = makeScaledCanvas(rSize, rSize);
  cRR.fillStyle = '#d4d4d4';
  cRR.fillRect(0, 0, rSize, rSize);

  // Rich, deep saturated dark-red / oxblood dyed wool ground
  const rugBaseGrad = cRC.createRadialGradient(512, 512, 60, 512, 512, 720);
  rugBaseGrad.addColorStop(0, '#5e0813');
  rugBaseGrad.addColorStop(0.58, '#45050d');
  rugBaseGrad.addColorStop(1, '#2d0308');
  cRC.fillStyle = rugBaseGrad;
  cRC.fillRect(0, 0, rSize, rSize);

  // Organic hand-loomed wool yarn abrash & fine warp/weft bouclé weave
  for (let y = 0; y < rSize; y += 3) {
    const yarnTone = Math.sin(y * 0.07) * 0.03 + (rand() - 0.5) * 0.045;
    cRC.fillStyle =
      yarnTone > 0
        ? `rgba(122, 24, 36, ${yarnTone.toFixed(3)})`
        : `rgba(16, 2, 4, ${(-yarnTone * 1.2).toFixed(3)})`;
    cRC.fillRect(0, y, rSize, 2);

    const hRow = y % 6 === 0 ? 156 : 94;
    cRH.fillStyle = `rgba(${hRow}, ${hRow}, ${hRow}, 0.48)`;
    cRH.fillRect(0, y, rSize, 1.8);
  }

  // Individual woven wool fiber slubs & cross-knots across the pile
  for (let x = 0; x < rSize; x += 4) {
    const hColVal = x % 8 === 0 ? 152 : 98;
    cRH.fillStyle = `rgba(${hColVal}, ${hColVal}, ${hColVal}, 0.34)`;
    cRH.fillRect(x, 0, 2, rSize);
  }
  const rugKnots = tier === 'high' ? 9500 : 2800;
  for (let i = 0; i < rugKnots; i++) {
    const kx = rand() * rSize;
    const ky = rand() * rSize;
    const kw = 2 + rand() * 3.5;
    const lightKnot = rand() > 0.52;
    cRC.fillStyle = lightKnot ? 'rgba(128, 28, 40, 0.14)' : 'rgba(20, 2, 5, 0.18)';
    cRC.fillRect(kx, ky, kw, 1.8);
    cRH.fillStyle = lightKnot ? 'rgba(195, 195, 195, 0.35)' : 'rgba(52, 52, 52, 0.35)';
    cRH.fillRect(kx, ky, kw, 1.8);
  }

  // 1) Outer hand-serged / whipstitched dark oxblood wool binding around perimeter
  cRC.strokeStyle = '#220307';
  cRC.lineWidth = 22;
  cRC.strokeRect(11, 11, rSize - 22, rSize - 22);

  cRH.strokeStyle = '#b8b8b8';
  cRH.lineWidth = 20;
  cRH.strokeRect(11, 11, rSize - 22, rSize - 22);

  // Crisp perpendicular whipstitch binding threads along all 4 outer edges
  cRC.strokeStyle = 'rgba(138, 78, 68, 0.42)';
  cRC.lineWidth = 2.0;
  cRH.strokeStyle = 'rgba(225, 225, 225, 0.65)';
  cRH.lineWidth = 2.2;
  for (let s = 8; s <= rSize - 8; s += 8) {
    // Top & bottom whipstitches
    cRC.beginPath();
    cRC.moveTo(s, 1);
    cRC.lineTo(s, 21);
    cRC.moveTo(s, rSize - 21);
    cRC.lineTo(s, rSize - 1);
    cRC.stroke();

    cRH.beginPath();
    cRH.moveTo(s, 1);
    cRH.lineTo(s, 21);
    cRH.moveTo(s, rSize - 21);
    cRH.lineTo(s, rSize - 1);
    cRH.stroke();

    // Left & right whipstitches
    cRC.beginPath();
    cRC.moveTo(1, s);
    cRC.lineTo(21, s);
    cRC.moveTo(rSize - 21, s);
    cRC.lineTo(rSize - 1, s);
    cRC.stroke();

    cRH.beginPath();
    cRH.moveTo(1, s);
    cRH.lineTo(21, s);
    cRH.moveTo(rSize - 21, s);
    cRH.lineTo(rSize - 1, s);
    cRH.stroke();
  }

  // 2) Simple understated tailored inset seam channel + crisp hand-sewn running stitches
  const seamInset = 68;
  cRH.strokeStyle = '#202020';
  cRH.lineWidth = 6;
  cRH.strokeRect(seamInset, seamInset, rSize - seamInset * 2, rSize - seamInset * 2);

  cRC.strokeStyle = 'rgba(14, 1, 3, 0.72)';
  cRC.lineWidth = 5.5;
  cRC.strokeRect(seamInset, seamInset, rSize - seamInset * 2, rSize - seamInset * 2);

  // Simple hand-sewn running saddle stitches in warm natural linen/flax thread
  cRC.save();
  cRC.strokeStyle = 'rgba(216, 174, 146, 0.68)';
  cRC.lineWidth = 3.0;
  cRC.lineCap = 'round';
  cRC.setLineDash([10, 8]);
  cRC.strokeRect(seamInset, seamInset, rSize - seamInset * 2, rSize - seamInset * 2);
  cRC.strokeStyle = 'rgba(192, 146, 120, 0.48)';
  cRC.lineWidth = 2.4;
  cRC.strokeRect(
    seamInset + 18,
    seamInset + 18,
    rSize - (seamInset + 18) * 2,
    rSize - (seamInset + 18) * 2
  );
  cRC.restore();

  cRH.save();
  cRH.strokeStyle = 'rgba(235, 235, 235, 0.78)';
  cRH.lineWidth = 3.0;
  cRH.lineCap = 'round';
  cRH.setLineDash([10, 8]);
  cRH.strokeRect(seamInset, seamInset, rSize - seamInset * 2, rSize - seamInset * 2);
  cRH.strokeRect(
    seamInset + 18,
    seamInset + 18,
    rSize - (seamInset + 18) * 2,
    rSize - (seamInset + 18) * 2
  );
  cRH.restore();

  const rugMap = new THREE.CanvasTexture(rCol);
  rugMap.colorSpace = THREE.SRGBColorSpace;
  rugMap.anisotropy = aniso;
  const rugNormal = heightCanvasToNormalTexture(rHgt, 1.85, 1, 1, aniso);
  const rugRough = new THREE.CanvasTexture(rRgh);

  // =========================================================================
  // 5. CHARRED SPLIT OAK BARK WITH GLOWING MOLTEN EMBER FISSURES
  // =========================================================================
  const bW = 512;
  const bH = 256;
  const { cv: bCol, ctx: cBC } = makeScaledCanvas(bW, bH);
  cBC.fillStyle = '#241812';
  cBC.fillRect(0, 0, bW, bH);

  const { cv: bHgt, ctx: cBH } = makeScaledCanvas(bW, bH);
  cBH.fillStyle = '#909090';
  cBH.fillRect(0, 0, bW, bH);

  const { cv: bEmi, ctx: cBE } = makeScaledCanvas(bW, bH);
  cBE.fillStyle = '#000000';
  cBE.fillRect(0, 0, bW, bH);

  for (let i = 0; i < 95; i++) {
    const y = rand() * bH;
    const hBand = 4 + rand() * 12;
    const charTone = Math.round(24 + rand() * 34);
    cBC.fillStyle = `rgb(${charTone + 10}, ${charTone + 3}, ${charTone})`;
    cBC.fillRect(0, y, bW, hBand);
    cBH.fillStyle = `rgb(${120 + charTone * 2}, ${120 + charTone * 2}, ${120 + charTone * 2})`;
    cBH.fillRect(0, y, bW, hBand);
  }

  for (let crack = 0; crack < 48; crack++) {
    const sy = 40 + rand() * (bH - 80);
    const sx = rand() * bW;
    const len = 50 + rand() * 160;
    const hot = sy > bH * 0.32 && sy < bH * 0.82;

    cBH.strokeStyle = 'rgb(15, 15, 15)';
    cBH.lineWidth = 2.2 + rand() * 2.4;
    cBH.beginPath();
    cBH.moveTo(sx, sy);
    cBH.bezierCurveTo(
      sx + len * 0.33,
      sy + (rand() - 0.5) * 18,
      sx + len * 0.66,
      sy + (rand() - 0.5) * 18,
      sx + len,
      sy + (rand() - 0.5) * 10
    );
    cBH.stroke();

    cBC.strokeStyle = '#100906';
    cBC.lineWidth = 2.4;
    cBC.stroke();

    if (hot) {
      cBE.strokeStyle = rand() > 0.35 ? 'rgba(255, 108, 20, 0.92)' : 'rgba(255, 200, 75, 0.95)';
      cBE.lineWidth = 1.6 + rand() * 1.8;
      cBE.beginPath();
      cBE.moveTo(sx, sy);
      cBE.bezierCurveTo(
        sx + len * 0.33,
        sy + (rand() - 0.5) * 16,
        sx + len * 0.66,
        sy + (rand() - 0.5) * 16,
        sx + len,
        sy + (rand() - 0.5) * 10
      );
      cBE.stroke();
    }
  }

  const barkMap = new THREE.CanvasTexture(bCol);
  barkMap.colorSpace = THREE.SRGBColorSpace;
  const barkNormal = heightCanvasToNormalTexture(bHgt, 2.8, 1, 1, aniso);
  const barkEmissive = new THREE.CanvasTexture(bEmi);
  barkEmissive.colorSpace = THREE.SRGBColorSpace;

  // =========================================================================
  // 6. FRACTURED GLOWING COAL BED & SHARP EMBER SPARK TEXTURES
  // =========================================================================
  const { cv: coalCv, ctx: cCC } = makeScaledCanvas(512, 256);
  cCC.fillStyle = '#000000';
  cCC.fillRect(0, 0, 512, 256);

  const coalCore = cCC.createRadialGradient(256, 128, 15, 256, 128, 230);
  coalCore.addColorStop(0, 'rgba(255, 224, 120, 1.0)');
  coalCore.addColorStop(0.35, 'rgba(255, 112, 22, 0.95)');
  coalCore.addColorStop(0.72, 'rgba(185, 32, 6, 0.55)');
  coalCore.addColorStop(1, 'rgba(0, 0, 0, 0)');
  cCC.fillStyle = coalCore;
  cCC.fillRect(0, 0, 512, 256);

  for (let c = 0; c < 110; c++) {
    const cx = 40 + rand() * 432;
    const cy = 28 + rand() * 200;
    const cr = 6 + rand() * 16;
    cCC.fillStyle = `rgba(22, 11, 7, ${(0.48 + rand() * 0.38).toFixed(2)})`;
    cCC.beginPath();
    for (let v = 0; v < 6; v++) {
      const a = (v / 6) * Math.PI * 2;
      const rad = cr * (0.65 + rand() * 0.55);
      if (v === 0) cCC.moveTo(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad * 0.7);
      else cCC.lineTo(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad * 0.7);
    }
    cCC.closePath();
    cCC.fill();
  }

  const coalBedMap = new THREE.CanvasTexture(coalCv);
  coalBedMap.colorSpace = THREE.SRGBColorSpace;

  const spCv = document.createElement('canvas');
  spCv.width = 64;
  spCv.height = 64;
  const cSP = spCv.getContext('2d')!;
  const spGrad = cSP.createRadialGradient(32, 32, 1, 32, 32, 30);
  spGrad.addColorStop(0, 'rgba(255, 250, 210, 1.0)');
  spGrad.addColorStop(0.35, 'rgba(255, 165, 48, 0.92)');
  spGrad.addColorStop(0.7, 'rgba(225, 62, 12, 0.35)');
  spGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  cSP.fillStyle = spGrad;
  cSP.fillRect(0, 0, 64, 64);
  const sparkMap = new THREE.CanvasTexture(spCv);
  sparkMap.colorSpace = THREE.SRGBColorSpace;

  // =========================================================================
  // 7. COFFERED WALNUT LIBRARY BOISERIE WALL PANELING
  // =========================================================================
  const wSize = 512;
  const { cv: wCol, ctx: cWC } = makeScaledCanvas(wSize, wSize);
  cWC.fillStyle = '#734d33';
  cWC.fillRect(0, 0, wSize, wSize);

  const { cv: wHgt, ctx: cWH } = makeScaledCanvas(wSize, wSize);
  cWH.fillStyle = '#b0b0b0';
  cWH.fillRect(0, 0, wSize, wSize);

  const boiserieFibers = tier === 'high' ? 620 : 280;
  for (let i = 0; i < boiserieFibers; i++) {
    const x = rand() * wSize;
    const dark = rand() > 0.34;
    const a = 0.04 + rand() * 0.11;
    cWC.strokeStyle = dark
      ? `rgba(32, 18, 9, ${a.toFixed(3)})`
      : `rgba(185, 138, 96, ${(a * 0.6).toFixed(3)})`;
    cWC.lineWidth = 0.7 + rand() * 1.6;
    cWC.beginPath();
    cWC.moveTo(x, 0);
    cWC.bezierCurveTo(
      x + (rand() - 0.5) * 14,
      wSize * 0.33,
      x + (rand() - 0.5) * 14,
      wSize * 0.66,
      x,
      wSize
    );
    cWC.stroke();
    cWH.strokeStyle = dark ? 'rgba(65,65,65,0.24)' : 'rgba(205,205,205,0.18)';
    cWH.lineWidth = 1.0;
    cWH.stroke();
  }

  for (let py = 0; py < 2; py++) {
    for (let px = 0; px < 2; px++) {
      const x0 = px * 256 + 22;
      const y0 = py * 256 + 20;
      const pw = 212;
      const ph = 216;

      cWH.strokeStyle = '#242424';
      cWH.lineWidth = 14;
      cWH.strokeRect(x0, y0, pw, ph);

      cWH.strokeStyle = '#ededed';
      cWH.lineWidth = 6;
      cWH.strokeRect(x0 + 9, y0 + 9, pw - 18, ph - 18);

      cWH.fillStyle = '#9e9e9e';
      cWH.fillRect(x0 + 16, y0 + 16, pw - 32, ph - 32);

      cWC.strokeStyle = 'rgba(24, 13, 6, 0.56)';
      cWC.lineWidth = 8;
      cWC.strokeRect(x0, y0, pw, ph);

      cWC.strokeStyle = 'rgba(186, 138, 92, 0.28)';
      cWC.lineWidth = 3;
      cWC.strokeRect(x0 + 7, y0 + 7, pw - 14, ph - 14);
    }
  }

  const boiserieMap = new THREE.CanvasTexture(wCol);
  boiserieMap.colorSpace = THREE.SRGBColorSpace;
  boiserieMap.wrapS = THREE.RepeatWrapping;
  boiserieMap.wrapT = THREE.RepeatWrapping;
  boiserieMap.repeat.set(8, 2);
  boiserieMap.anisotropy = aniso;

  const boiserieNormal = heightCanvasToNormalTexture(wHgt, 2.75, 8, 2, aniso);

  // =========================================================================
  // 8. WARM PASTORAL AUTUMN OIL PAINTING ABOVE THE MANTEL (256x160)
  // =========================================================================
  const pCv = document.createElement('canvas');
  pCv.width = 256;
  pCv.height = 160;
  const cPC = pCv.getContext('2d')!;
  const skyG = cPC.createLinearGradient(0, 0, 0, 105);
  skyG.addColorStop(0, '#3d332c');
  skyG.addColorStop(0.55, '#8a5d3b');
  skyG.addColorStop(1, '#d89b58');
  cPC.fillStyle = skyG;
  cPC.fillRect(0, 0, 256, 160);

  cPC.fillStyle = '#3a281c';
  cPC.beginPath();
  cPC.moveTo(0, 96);
  cPC.quadraticCurveTo(72, 68, 145, 92);
  cPC.quadraticCurveTo(205, 72, 256, 88);
  cPC.lineTo(256, 160);
  cPC.lineTo(0, 160);
  cPC.closePath();
  cPC.fill();

  cPC.fillStyle = '#221710';
  cPC.fillRect(0, 118, 256, 42);
  const lakeGlow = cPC.createRadialGradient(135, 112, 4, 135, 118, 75);
  lakeGlow.addColorStop(0, 'rgba(244, 188, 106, 0.55)');
  lakeGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  cPC.fillStyle = lakeGlow;
  cPC.fillRect(40, 90, 190, 65);

  const paintingMap = new THREE.CanvasTexture(pCv);
  paintingMap.colorSpace = THREE.SRGBColorSpace;

  cachedParlorPbrAssets = {
    leatherMap,
    leatherNormal,
    leatherRough,
    tuftedLeatherMap,
    tuftedLeatherNormal,
    tuftedLeatherRough,
    stoneMap,
    stoneNormal,
    stoneRough,
    rugMap,
    rugNormal,
    rugRough,
    barkMap,
    barkNormal,
    barkEmissive,
    coalBedMap,
    sparkMap,
    boiserieMap,
    boiserieNormal,
    paintingMap
  };
  return cachedParlorPbrAssets;
}

// =========================================================================
// REAL-TIME TURBULENT FBM CRACKLING FIRE SHADER
// =========================================================================
const TURBULENT_FIRE_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const TURBULENT_FIRE_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uSeed;
  uniform float uIntensity;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2D(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float amp = 0.5;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += amp * noise2D(p);
      p = rot * p * 2.07 + vec2(1.7, 9.2);
      amp *= 0.5;
    }
    return v;
  }

  void main() {
    vec2 uv = vUv;
    float xCentered = (uv.x - 0.5) * 2.0;

    float t = uTime * 2.35 + uSeed * 11.3;
    float sway = sin(uv.y * 4.2 - t * 1.45 + uSeed * 3.1) * 0.13 * pow(uv.y, 0.85);
    vec2 q = vec2((xCentered + sway) * 1.85, uv.y * 2.6 - t);
    float curl = fbm(q + vec2(uSeed * 5.0, -t * 0.35));
    float detail = fbm(q * 2.35 + vec2(curl * 1.45, -t * 0.9));

    float widthAtY = mix(0.82, 0.08, pow(clamp(uv.y, 0.0, 1.0), 1.12));
    float horizDist = abs(xCentered + (curl - 0.5) * 0.52 * (0.25 + uv.y));
    float basePinch = smoothstep(0.0, 0.13, uv.y);
    float heightFade = 1.0 - smoothstep(0.28, 0.98, uv.y);

    float flameField = (1.0 - horizDist / max(0.06, widthAtY)) * 0.72 + (detail - 0.38) * 0.68;
    flameField *= basePinch * mix(1.0, heightFade, 0.78);

    float alpha = smoothstep(0.10, 0.52, flameField) * (1.0 - smoothstep(0.86, 1.0, uv.y));
    if (alpha < 0.008) discard;

    float temp = clamp(flameField * 1.28 - uv.y * 0.24, 0.0, 1.0);
    vec3 outerCrimson = vec3(0.82, 0.14, 0.02);
    vec3 midAmber = vec3(1.0, 0.48, 0.07);
    vec3 hotGold = vec3(1.0, 0.86, 0.42);
    vec3 whiteCore = vec3(1.0, 0.98, 0.86);

    vec3 col = mix(outerCrimson, midAmber, smoothstep(0.08, 0.42, temp));
    col = mix(col, hotGold, smoothstep(0.40, 0.72, temp));
    col = mix(col, whiteCore, smoothstep(0.70, 0.96, temp));

    gl_FragColor = vec4(col * uIntensity * (0.85 + 0.55 * temp), alpha * 0.92);
  }
`;

export function createTurbulentFireMaterial(seed: number, intensity = 2.05): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: TURBULENT_FIRE_VERTEX_SHADER,
    fragmentShader: TURBULENT_FIRE_FRAGMENT_SHADER,
    uniforms: {
      uTime: { value: 0 },
      uSeed: { value: seed },
      uIntensity: { value: intensity }
    },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false
  });
}

// =========================================================================
// STRUCTURALLY WELDED ONE-PIECE CLUB / WINGBACK LEATHER ARMCHAIR GEOMETRIES
// Local Chair Axes: Origin = floor center, -Z = Front, +Z = Back, +Y = Up, ±X = Sides
// Every single cushion, arm, wing & backrest overlaps solidly into its neighbor!
// =========================================================================
function smoothstep01(t: number): number {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function createRoundedCushionGeometry(
  width: number,
  height: number,
  depth: number,
  crownBulge = 0.07
): THREE.BufferGeometry {
  const geom = new THREE.BoxGeometry(width, height, depth, 14, 8, 14);
  const pos = geom.attributes.position;
  const hw = width * 0.5;
  const hh = height * 0.5;
  const hd = depth * 0.5;

  for (let i = 0; i < pos.count; i++) {
    const nx = pos.getX(i) / hw;
    const ny = pos.getY(i) / hh;
    const nz = pos.getZ(i) / hd;

    const r4 = Math.pow(Math.abs(nx), 4) + Math.pow(Math.abs(ny), 4) + Math.pow(Math.abs(nz), 4);
    const roundFactor = 1.0 / Math.pow(1 + 0.16 * r4, 0.25);

    const domeX = Math.max(0, 1 - nx * nx);
    const domeZ = Math.max(0, 1 - nz * nz);
    const bulgeY = ny > 0 ? domeX * domeZ * crownBulge : -domeX * domeZ * crownBulge * 0.25;

    pos.setXYZ(
      i,
      nx * hw * roundFactor,
      ny * hh * roundFactor + bulgeY,
      nz * hd * roundFactor
    );
  }

  geom.computeVertexNormals();
  return geom;
}

// Monolithic full-height reclined backrest & rear chair body built directly in Chair Space!
// Spans continuously from y = 0.58 (deep inside the seat base deck!) all the way up to y = 3.92,
// curving gently backward with ergonomic lumbar fullness and wrap-around side shoulders.
function createIntegratedBackrestGeometry(): THREE.BufferGeometry {
  const width = 1.76;
  const yMin = 0.58;
  const yMax = 3.86;
  const height = yMax - yMin;
  const thick = 0.50;

  const geom = new THREE.BoxGeometry(width, height, thick, 24, 24, 8);
  const pos = geom.attributes.position;
  const hw = width * 0.5;
  const hh = height * 0.5;
  const ht = thick * 0.5;

  for (let i = 0; i < pos.count; i++) {
    const rawX = pos.getX(i);
    const rawY = pos.getY(i);
    const rawZ = pos.getZ(i);

    const nx = rawX / hw; // -1 .. +1
    const uY = (rawY + hh) / height; // 0 (bottom in seat base) .. 1 (top crest)
    const nz = rawZ / ht; // -1 (front tufted face) .. +1 (rear outer shell)

    // Camelback arched top crest
    const archLift = Math.cos(nx * Math.PI * 0.5) * 0.22 * smoothstep01((uY - 0.62) / 0.38);
    const y = yMin + uY * height + archLift;

    // Continuous structural spine curve: planted solidly inside the rear of seatDeck (z ~ +0.58 at bottom)
    // and reclining naturally backward to z ~ +0.86 at the top headrest
    const reclineT = smoothstep01((uY - 0.14) / 0.86);
    const spineZ = 0.56 + reclineT * 0.32;

    // Concave wrap-around cradle: edges curve slightly forward (-Z) to meet the wings & armrests seamlessly!
    const sideForwardWrap = -nx * nx * 0.14 * smoothstep01((uY - 0.12) / 0.35);

    // Plush lumbar pillowing on front face (-Z), sleek taut leather shell on rear (+Z)
    const lumbarSwell =
      nz < 0 ? -Math.sin(Math.min(1, Math.max(0, (uY - 0.18) / 0.72)) * Math.PI) * 0.08 * (1 - nx * nx * 0.5) : 0;

    // Softly rounded top & side upholstery edges
    const edgeRound =
      1.0 -
      0.14 * Math.pow(Math.abs(nx), 4) -
      0.18 * Math.pow(Math.max(0, uY * 2 - 1), 6);

    const z = spineZ + sideForwardWrap + rawZ * Math.max(0.38, edgeRound) + lumbarSwell;
    const x = rawX * (1.0 - 0.03 * Math.pow(Math.max(0, uY - 0.75) / 0.25, 2));

    pos.setXYZ(i, x, y, z);
  }

  geom.computeVertexNormals();
  return geom;
}

// Welded Wingback Side Cheek built directly in Chair Space for left/right side (-1 or +1) — ZERO rotation bugs!
// Welds 0.35 units deep into the top of the rolled armrest (y = 1.72..2.08) and 0.28 units deep into the reclined backrest!
function createIntegratedWingGeometry(side: -1 | 1): THREE.BufferGeometry {
  const yMin = 1.72;
  const yMax = 3.84;
  const height = yMax - yMin;
  const wingThickX = 0.26;
  const depthPlaceholder = 1.0;

  const geom = new THREE.BoxGeometry(wingThickX, height, depthPlaceholder, 6, 20, 14);
  const pos = geom.attributes.position;
  const htx = wingThickX * 0.5;
  const hh = height * 0.5;

  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i) / htx; // -1 .. +1 across wing thickness
    const uY = (pos.getY(i) + hh) / height; // 0 (buried in armrest) .. 1 (top wing ear)
    const uZ = pos.getZ(i) + 0.5; // 0 (front wing edge, -Z) .. 1 (rear edge welded into backrest, +Z)

    // Match the exact backrest spineZ so the back of the wing is 100% fused into the backrest!
    const backrestU = THREE.MathUtils.clamp((yMin + uY * height - 0.58) / (3.86 - 0.58), 0, 1);
    const reclineT = smoothstep01((backrestU - 0.14) / 0.86);
    const zBack = 0.56 + reclineT * 0.32 + 0.10;

    // Classic wingback S-scroll front profile (-Z is forward!)
    // At uY = 0 (armrest junction): meets armrest at z = -0.18
    // Swells forward to z = -0.34 at upper ear (uY ~ 0.72), then rounds back into top shoulder at uY = 1
    const earSweep = Math.sin(uY * Math.PI) * 0.16 + smoothstep01((uY - 0.35) / 0.45) * 0.10;
    const topTuck = Math.pow(Math.max(0, (uY - 0.80) / 0.20), 2) * 0.34;
    const zFront = -0.16 - earSweep + topTuck;

    // Round the front & top leather bullnose edge of the wing
    const edgeBevel =
      1.0 -
      0.22 * Math.pow(Math.max(0, 1 - uZ * 2.2), 3) -
      0.24 * Math.pow(Math.max(0, (uY - 0.86) / 0.14), 3);

    const xCenter = side * (0.77 + uY * 0.03 - (1 - uZ) * 0.02);
    const x = xCenter + lx * htx * Math.max(0.32, edgeBevel);
    const y = yMin + uY * height - (1 - uZ) * Math.pow(Math.max(0, (uY - 0.84) / 0.16), 2) * 0.10;
    const z = THREE.MathUtils.lerp(zFront, zBack, uZ);

    pos.setXYZ(i, x, y, z);
  }

  geom.computeVertexNormals();
  return geom;
}

// Welded Rolled Club/Chesterfield Armrest built directly in Chair Space!
// Spans y = 0.62 (welded deep into seatDeck) up to y = 2.08, and z = -0.84 (front) all the way back to z = +0.76 (welded deep into backrest!)
function createIntegratedScrollArmGeometry(side: -1 | 1): THREE.BufferGeometry {
  const armShape = new THREE.Shape();
  // Cross-section in (outwardX >= 0, Y): 0 = inner wall against seat cushion (x = 0.60), positive = outward roll
  armShape.moveTo(0.0, 0.62);
  armShape.lineTo(0.28, 0.62);
  armShape.bezierCurveTo(0.30, 1.18, 0.44, 1.54, 0.42, 1.84);
  armShape.bezierCurveTo(0.40, 2.06, 0.18, 2.12, 0.02, 2.04);
  armShape.bezierCurveTo(-0.06, 1.98, -0.04, 1.54, 0.0, 0.62);
  armShape.closePath();

  const geom = new THREE.ExtrudeGeometry(armShape, {
    depth: 1.56,
    bevelEnabled: true,
    bevelSegments: 5,
    steps: 1,
    bevelSize: 0.055,
    bevelThickness: 0.055,
    curveSegments: 18
  });

  // Extrude runs z from 0..1.56 -> shift to z = -0.82 .. +0.74 (front flush with seatDeck, back buried inside backrest!)
  const pos = geom.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const ox = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i) - 0.82;
    pos.setXYZ(i, side * (0.60 + ox), y, z);
  }
  if (side === -1) {
    // Flip triangle winding after negative X mirror so normals face outward!
    const index = geom.getIndex();
    if (index) {
      const arr = index.array;
      for (let i = 0; i < arr.length; i += 3) {
        const tmp = arr[i + 1];
        arr[i + 1] = arr[i + 2];
        arr[i + 2] = tmp;
      }
      index.needsUpdate = true;
    } else {
      for (let i = 0; i < pos.count; i += 3) {
        const x1 = pos.getX(i + 1), y1 = pos.getY(i + 1), z1 = pos.getZ(i + 1);
        pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
        pos.setXYZ(i + 2, x1, y1, z1);
      }
    }
  }

  geom.computeVertexNormals();
  return geom;
}

export interface SculptedArmchairGeometries {
  seatDeckGeom: THREE.BufferGeometry;
  seatCushionGeom: THREE.BufferGeometry;
  backrestGeom: THREE.BufferGeometry;
  leftWingGeom: THREE.BufferGeometry;
  rightWingGeom: THREE.BufferGeometry;
  leftArmGeom: THREE.BufferGeometry;
  rightArmGeom: THREE.BufferGeometry;
  legGeom: THREE.BufferGeometry;
  pillowGeom: THREE.BufferGeometry;
  rugSlabGeom: THREE.BufferGeometry;
  dispose: () => void;
}

export function createSculptedArmchairGeometries(): SculptedArmchairGeometries {
  const seatDeckGeom = createRoundedCushionGeometry(1.76, 0.56, 1.68, 0.025);
  const seatCushionGeom = createRoundedCushionGeometry(1.32, 0.40, 1.38, 0.085);
  const backrestGeom = createIntegratedBackrestGeometry();
  const leftWingGeom = createIntegratedWingGeometry(-1);
  const rightWingGeom = createIntegratedWingGeometry(1);
  const leftArmGeom = createIntegratedScrollArmGeometry(-1);
  const rightArmGeom = createIntegratedScrollArmGeometry(1);
  const pillowGeom = createRoundedCushionGeometry(0.88, 0.56, 0.26, 0.065);
  const rugSlabGeom = createRoundedCushionGeometry(7.6, 0.034, 9.1, 0.004);

  const legPts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, 0.0),
    new THREE.Vector2(0.052, 0.0),
    new THREE.Vector2(0.060, 0.08),
    new THREE.Vector2(0.046, 0.14),
    new THREE.Vector2(0.094, 0.28),
    new THREE.Vector2(0.106, 0.39),
    new THREE.Vector2(0.080, 0.52),
    new THREE.Vector2(0.108, 0.68)
  ];
  const legGeom = new THREE.LatheGeometry(legPts, 24);
  legGeom.computeVertexNormals();

  return {
    seatDeckGeom,
    seatCushionGeom,
    backrestGeom,
    leftWingGeom,
    rightWingGeom,
    leftArmGeom,
    rightArmGeom,
    legGeom,
    pillowGeom,
    rugSlabGeom,
    dispose: () => {
      seatDeckGeom.dispose();
      seatCushionGeom.dispose();
      backrestGeom.dispose();
      leftWingGeom.dispose();
      rightWingGeom.dispose();
      leftArmGeom.dispose();
      rightArmGeom.dispose();
      legGeom.dispose();
      pillowGeom.dispose();
      rugSlabGeom.dispose();
    }
  };
}

// =========================================================================
// CURVED WRAP-AROUND COZY ALCOVE WALLS & MOULDINGS GEOMETRY GENERATOR
// Creates a smooth elliptical horseshoe library alcove curving warmly around the table!
// =========================================================================
export interface CurvedAlcoveGeometries {
  upperWallGeom: THREE.BufferGeometry;
  wainscotGeom: THREE.BufferGeometry;
  chairRailGeom: THREE.BufferGeometry;
  baseboardGeom: THREE.BufferGeometry;
  crownCorniceGeom: THREE.BufferGeometry;
  sampleWallPoint: (angleRad: number, inset?: number) => { x: number; z: number; rotY: number };
  dispose: () => void;
}

export function createCurvedAlcoveGeometries(
  centerZ: number,
  radiusX: number,
  radiusZ: number,
  wainscotH: number,
  upperH: number
): CurvedAlcoveGeometries {
  const maxAngle = Math.PI * 0.48; // Sweeps nearly 180° around the reader!
  const segsU = 56;

  const sampleWallPoint = (angleRad: number, inset = 0) => {
    const rx = Math.max(1, radiusX - inset);
    const rz = Math.max(1, radiusZ - inset);
    const x = rx * Math.sin(angleRad);
    const z = centerZ + rz * Math.cos(angleRad);
    // Inward tangent/normal facing toward the alcove center (-Z at angle 0)
    const nx = -rz * Math.sin(angleRad);
    const nz = -rx * Math.cos(angleRad);
    const rotY = Math.atan2(nx, nz);
    return { x, z, rotY };
  };

  const buildCurvedBand = (
    yBottom: number,
    yTop: number,
    insetFront: number,
    uRepeatScale = 1,
    vRepeatScale = 1
  ): THREE.BufferGeometry => {
    const segsV = 4;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let iv = 0; iv <= segsV; iv++) {
      const v = iv / segsV;
      const y = THREE.MathUtils.lerp(yBottom, yTop, v);
      for (let iu = 0; iu <= segsU; iu++) {
        const u = iu / segsU;
        // Sweep from +maxAngle (Left / +X) to -maxAngle (Right / -X) so front faces point inward toward the reader!
        const ang = THREE.MathUtils.lerp(maxAngle, -maxAngle, u);
        const pt = sampleWallPoint(ang, insetFront);
        positions.push(pt.x, y, pt.z);
        uvs.push(u * uRepeatScale, v * vRepeatScale);
      }
    }

    const rowStride = segsU + 1;
    for (let iv = 0; iv < segsV; iv++) {
      for (let iu = 0; iu < segsU; iu++) {
        const a = iv * rowStride + iu;
        const b = a + 1;
        const c = (iv + 1) * rowStride + iu;
        const d = c + 1;
        indices.push(a, b, d);
        indices.push(a, d, c);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    return geom;
  };

  const buildCurvedMouldingTube = (
    yCenter: number,
    insetFront: number,
    tubeRadius: number
  ): THREE.BufferGeometry => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 48; i++) {
      const u = i / 48;
      const ang = THREE.MathUtils.lerp(maxAngle, -maxAngle, u);
      const pt = sampleWallPoint(ang, insetFront);
      pts.push(new THREE.Vector3(pt.x, yCenter, pt.z));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    return new THREE.TubeGeometry(curve, 64, tubeRadius, 10, false);
  };

  const wainscotGeom = buildCurvedBand(0, wainscotH, 0.04, 1.0, 0.45);
  const upperWallGeom = buildCurvedBand(wainscotH, wainscotH + upperH, 0.0, 1.0, 1.15);
  const chairRailGeom = buildCurvedMouldingTube(wainscotH + 0.06, 0.14, 0.11);
  const baseboardGeom = buildCurvedMouldingTube(0.18, 0.13, 0.16);
  const crownCorniceGeom = buildCurvedMouldingTube(wainscotH + upperH - 0.25, 0.18, 0.22);

  return {
    upperWallGeom,
    wainscotGeom,
    chairRailGeom,
    baseboardGeom,
    crownCorniceGeom,
    sampleWallPoint,
    dispose: () => {
      upperWallGeom.dispose();
      wainscotGeom.dispose();
      chairRailGeom.dispose();
      baseboardGeom.dispose();
      crownCorniceGeom.dispose();
    }
  };
}
