import type { FormattedBlock, HighlightTone } from '../db';

export interface PageCropBox {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

export interface OcrFormattedPageResult {
  pageNumber?: string;
  chapterTitle?: string;
  blocks: FormattedBlock[];
  rawText: string;
  dropCap: boolean;
  confidence: number;
}

export interface OcrProgressUpdate {
  stage: string;
  progress: number; // 0..1
}

// Detects whether printed book lines in a smartphone photo run vertically (90°/270° sideways top-down table shot)
// using 8x8 local 30x30 tiles so even 5°–10° handheld camera tilt never smears out line-to-line oscillation!
export function detectAutoPageQuarterTurns(img: HTMLImageElement): 0 | 1 {
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  if (nw < 48 || nh < 48) return 0;

  const size = 240;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 0;

  // Sample central 60% of image where printed lines live (avoids desk borders & gutter edges)
  ctx.drawImage(
    img,
    Math.round(nw * 0.20),
    Math.round(nh * 0.20),
    Math.round(nw * 0.60),
    Math.round(nh * 0.60),
    0,
    0,
    size,
    size
  );

  const d = ctx.getImageData(0, 0, size, size).data;
  const lum = new Float32Array(size * size);
  for (let i = 0, p = 0; p < size * size; p++, i += 4) {
    lum[p] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  }

  // Evaluate local row-mean variance vs local col-mean variance across 8x8 small 30x30 tiles
  // (immune to camera tilt because across 30px a 6° tilt shifts only ~3px, far less than ~12px line pitch!)
  const tile = 30;
  let horizLineEnergy = 0;
  let vertLineEnergy = 0;
  const rowMean = new Float32Array(tile);
  const colMean = new Float32Array(tile);

  for (let ty = 0; ty < size; ty += tile) {
    for (let tx = 0; tx < size; tx += tile) {
      rowMean.fill(0);
      colMean.fill(0);
      for (let y = 0; y < tile; y++) {
        const rOff = (ty + y) * size + tx;
        for (let x = 0; x < tile; x++) {
          const v = lum[rOff + x];
          rowMean[y] += v;
          colMean[x] += v;
        }
      }
      for (let k = 1; k < tile; k++) {
        const dr = rowMean[k] - rowMean[k - 1];
        const dc = colMean[k] - colMean[k - 1];
        horizLineEnergy += dr * dr;
        vertLineEnergy += dc * dc;
      }
    }
  }

  // When text lines run vertically (90° or 270° sideways photo), columns oscillate between dark ink lines & white gaps!
  if (vertLineEnergy > horizLineEnergy * 1.16) {
    return 1;
  }
  return 0;
}

// Auto-detects the single printed book-page interior, excluding dark desk surroundings, fingers,
// fore-edge page stripes, and any adjacent page across a binding gutter trough.
export function detectBookPageInteriorBox(canvas: HTMLCanvasElement): PageCropBox {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || w < 60 || h < 60) {
    return { x: 0.05, y: 0.05, w: 0.90, h: 0.90 };
  }

  const d = ctx.getImageData(0, 0, w, h).data;
  const rowBright = new Float32Array(h);
  const colBright = new Float32Array(w);
  const colMeanLum = new Float32Array(w);

  let centerSum = 0;
  let centerCnt = 0;
  for (let y = Math.floor(h * 0.25); y < Math.floor(h * 0.75); y += 3) {
    for (let x = Math.floor(w * 0.25); x < Math.floor(w * 0.75); x += 3) {
      const i = (y * w + x) * 4;
      centerSum += (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      centerCnt++;
    }
  }
  const centerMean = centerCnt > 0 ? centerSum / centerCnt : 180;
  const paperThresh = Math.max(82, centerMean * 0.60);

  for (let y = 0; y < h; y += 2) {
    let hits = 0;
    for (let x = Math.floor(w * 0.15); x < Math.floor(w * 0.85); x += 3) {
      const i = (y * w + x) * 4;
      const lum = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      if (lum >= paperThresh) hits++;
    }
    rowBright[y] = hits;
  }

  const yMid0 = Math.floor(h * 0.16);
  const yMid1 = Math.floor(h * 0.84);
  const ySamples = Math.max(1, Math.floor((yMid1 - yMid0) / 3));

  for (let x = 0; x < w; x += 2) {
    let hits = 0;
    let lSum = 0;
    for (let y = yMid0; y < yMid1; y += 3) {
      const i = (y * w + x) * 4;
      const lum = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      if (lum >= paperThresh) hits++;
      lSum += lum;
    }
    colBright[x] = hits;
    colMeanLum[x] = lSum / ySamples;
    if (x + 1 < w) colMeanLum[x + 1] = colMeanLum[x];
  }

  const maxR = Math.max(1, ...rowBright);
  const maxC = Math.max(1, ...colBright);

  let top = 0;
  while (top < h * 0.36 && rowBright[top] < maxR * 0.52) top += 2;
  let bottom = h - 1;
  while (bottom > h * 0.64 && rowBright[bottom - (bottom % 2)] < maxR * 0.52) bottom -= 2;

  let left = 0;
  while (left < w * 0.36 && colBright[left] < maxC * 0.52) left += 2;
  let right = w - 1;
  while (right > w * 0.64 && colBright[right - (right % 2)] < maxC * 0.52) right -= 2;

  // Check for a dark vertical spine gutter trough separating an adjacent page sliver on left [8%..32%] or right [68%..92%]
  const leftSearchStart = Math.max(left + 6, Math.floor(w * 0.06));
  const leftSearchEnd = Math.floor(w * 0.32);
  let minLeftGutterLum = centerMean;
  let leftGutterX = -1;
  for (let x = leftSearchStart; x < leftSearchEnd; x += 2) {
    if (colMeanLum[x] < minLeftGutterLum) {
      minLeftGutterLum = colMeanLum[x];
      leftGutterX = x;
    }
  }
  if (leftGutterX > 0 && minLeftGutterLum < centerMean * 0.72) {
    left = Math.max(left, leftGutterX + Math.round(w * 0.015));
  }

  const rightSearchStart = Math.floor(w * 0.68);
  const rightSearchEnd = Math.min(right - 6, Math.floor(w * 0.94));
  let minRightGutterLum = centerMean;
  let rightGutterX = -1;
  for (let x = rightSearchStart; x < rightSearchEnd; x += 2) {
    if (colMeanLum[x] < minRightGutterLum) {
      minRightGutterLum = colMeanLum[x];
      rightGutterX = x;
    }
  }
  if (rightGutterX > 0 && minRightGutterLum < centerMean * 0.72) {
    right = Math.min(right, rightGutterX - Math.round(w * 0.015));
  }

  // Only inset modestly when the photo already frames the bright page edge-to-edge so first/last letters aren't clipped
  const hasDarkOuterBorderX = left > w * 0.04 || right < w * 0.96;
  const hasDarkOuterBorderY = top > h * 0.04 || bottom < h * 0.96;
  const padX = (right - left) * (hasDarkOuterBorderX ? 0.032 : 0.014);
  const padY = (bottom - top) * (hasDarkOuterBorderY ? 0.028 : 0.014);

  const nx = Math.max(0.01, Math.min(0.40, (left + padX) / w));
  const ny = Math.max(0.01, Math.min(0.40, (top + padY) / h));
  const nr = Math.max(nx + 0.30, Math.min(0.99, (right - padX) / w));
  const nb = Math.max(ny + 0.25, Math.min(0.99, (bottom - padY) / h));

  return {
    x: nx,
    y: ny,
    w: nr - nx,
    h: nb - ny
  };
}

// Fast 1D horizontal projection-variance deskewing (-8.5° .. +8.5° in 0.5° steps)
// Aligns tilted handheld camera text lines horizontally so OCR never scrambles split lines!
function findOptimalDeskewAngleRad(gray: Uint8ClampedArray, w: number, h: number): number {
  const maxSample = 320;
  const step = Math.max(1, Math.floor(Math.max(w, h) / maxSample));
  const sw = Math.floor(w / step);
  const sh = Math.floor(h / step);
  if (sw < 40 || sh < 40) return 0;

  // Extract ink weight (0 on white paper, >0 on dark ink) inside central 80% region
  const x0 = Math.floor(sw * 0.10);
  const x1 = Math.floor(sw * 0.90);
  const y0 = Math.floor(sh * 0.10);
  const y1 = Math.floor(sh * 0.90);
  const cx = sw * 0.5;
  const cy = sh * 0.5;

  const inkPtsX: number[] = [];
  const inkPtsY: number[] = [];
  const inkVal: number[] = [];

  for (let sy = y0; sy < y1; sy++) {
    const py = sy * step;
    for (let sx = x0; sx < x1; sx++) {
      const g = gray[py * w + sx * step];
      if (g < 175) {
        inkPtsX.push(sx - cx);
        inkPtsY.push(sy - cy);
        inkVal.push(210 - g);
      }
    }
  }

  if (inkVal.length < 120) return 0;

  const bins = sh + 40;
  const halfBins = bins * 0.5;
  const proj = new Float32Array(bins);

  const evalAngleDeg = (deg: number): number => {
    proj.fill(0);
    const rad = (deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    for (let i = 0; i < inkVal.length; i++) {
      const ry = Math.round(-inkPtsX[i] * sinA + inkPtsY[i] * cosA + halfBins);
      if (ry >= 0 && ry < bins) {
        proj[ry] += inkVal[i];
      }
    }
    let varianceScore = 0;
    for (let b = 1; b < bins; b++) {
      const diff = proj[b] - proj[b - 1];
      varianceScore += diff * diff;
    }
    return varianceScore;
  };

  const zeroScore = evalAngleDeg(0);
  let bestDeg = 0;
  let bestScore = zeroScore;

  for (let deg = -8.5; deg <= 8.5; deg += 0.5) {
    if (deg === 0) continue;
    const s = evalAngleDeg(deg);
    if (s > bestScore) {
      bestScore = s;
      bestDeg = deg;
    }
  }

  // Only rotate when the peak is genuinely sharper than 0°
  if (Math.abs(bestDeg) >= 0.5 && bestScore > zeroScore * 1.07) {
    return (-bestDeg * Math.PI) / 180;
  }
  return 0;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let activeWorker: any = null;
let workerIdleTimeout: number | null = null;
let latestProgressCb: ((u: OcrProgressUpdate) => void) | null = null;

function scheduleWorkerIdleCleanup() {
  if (workerIdleTimeout !== null) {
    window.clearTimeout(workerIdleTimeout);
  }
  workerIdleTimeout = window.setTimeout(async () => {
    if (activeWorker) {
      try {
        await activeWorker.terminate();
      } catch {
        // ignore
      }
      activeWorker = null;
    }
  }, 90_000);
}

async function getOrCreateOcrWorker(onProgress?: (u: OcrProgressUpdate) => void) {
  latestProgressCb = onProgress || null;
  if (activeWorker) {
    scheduleWorkerIdleCleanup();
    return activeWorker;
  }

  onProgress?.({ stage: 'Starting reader…', progress: 0.12 });
  const Tesseract = await import('tesseract.js');
  const worker = await Tesseract.createWorker('eng', 1, {
    logger: (m) => {
      if (latestProgressCb && typeof m.progress === 'number') {
        const pct = m.status === 'recognizing text' ? 0.24 + m.progress * 0.68 : 0.16;
        latestProgressCb({
          stage: m.status === 'recognizing text' ? 'Reading page…' : 'Loading…',
          progress: pct
        });
      }
    }
  });

  await worker.setParameters({
    // PSM 4 (SINGLE_COLUMN) handles variable-size book headers, paragraphs & page numbers in strict top-to-bottom reading order
    tessedit_pageseg_mode: Tesseract.PSM ? Tesseract.PSM.SINGLE_COLUMN : ('4' as never),
    user_defined_dpi: '300',
    preserve_interword_spaces: '0'
  });

  activeWorker = worker;
  scheduleWorkerIdleCleanup();
  return worker;
}

// Crops framed book-page interior, restores solid anti-aliased book ink from low-contrast indoor smartphone photos
// via adaptive [rInk..rPaper] Hermite S-curve normalization, auto-deskews camera tilt, and adds a clean quiet-zone border.
function prepareCroppedBookPageCanvas(
  orientedSourceCanvas: HTMLCanvasElement,
  crop: PageCropBox
): HTMLCanvasElement {
  const srcW = orientedSourceCanvas.width;
  const srcH = orientedSourceCanvas.height;

  const sx = Math.max(0, Math.min(srcW - 24, Math.round(crop.x * srcW)));
  const sy = Math.max(0, Math.min(srcH - 24, Math.round(crop.y * srcH)));
  const sw = Math.max(24, Math.min(srcW - sx, Math.round(crop.w * srcW)));
  const sh = Math.max(24, Math.min(srcH - sy, Math.round(crop.h * srcH)));

  // Target ~2100px long edge so standard 30-line book pages render at ~36px x-height (Tesseract 5 LSTM's peak accuracy band)
  const targetMaxDim = 2150;
  const scale = Math.min(1.85, targetMaxDim / Math.max(sw, sh));
  const innerW = Math.max(96, Math.round(sw * scale));
  const innerH = Math.max(96, Math.round(sh * scale));

  const workCv = document.createElement('canvas');
  workCv.width = innerW;
  workCv.height = innerH;
  const wCtx = workCv.getContext('2d', { willReadFrequently: true })!;
  wCtx.imageSmoothingEnabled = true;
  wCtx.imageSmoothingQuality = 'high';
  wCtx.drawImage(orientedSourceCanvas, sx, sy, sw, sh, 0, 0, innerW, innerH);

  const imgData = wCtx.getImageData(0, 0, innerW, innerH);
  const d = imgData.data;

  // 1. Smooth 48px Block 90th-Percentile Paper-White Envelope (eliminates shadows & lamp gradients without noise spikes)
  const cell = 48;
  const gw = Math.max(2, Math.ceil(innerW / cell));
  const gh = Math.max(2, Math.ceil(innerH / cell));
  const rawGrid = new Float32Array(gw * gh);
  const cellSamples: number[] = [];

  for (let gy = 0; gy < gh; gy++) {
    const yStart = gy * cell;
    const yEnd = Math.min(innerH, yStart + cell);
    for (let gx = 0; gx < gw; gx++) {
      const xStart = gx * cell;
      const xEnd = Math.min(innerW, xStart + cell);
      cellSamples.length = 0;
      for (let y = yStart; y < yEnd; y += 3) {
        let idx = (y * innerW + xStart) * 4;
        for (let x = xStart; x < xEnd; x += 3) {
          cellSamples.push((d[idx] * 77 + d[idx + 1] * 150 + d[idx + 2] * 29) >> 8);
          idx += 12;
        }
      }
      cellSamples.sort((a, b) => a - b);
      const p88 =
        cellSamples.length > 0
          ? cellSamples[Math.min(cellSamples.length - 1, Math.floor(cellSamples.length * 0.88))]
          : 180;
      rawGrid[gy * gw + gx] = Math.max(96, p88);
    }
  }

  const smoothGrid = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let sum = 0;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = gy + dy;
        if (ny < 0 || ny >= gh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx;
          if (nx < 0 || nx >= gw) continue;
          sum += rawGrid[ny * gw + nx];
          cnt++;
        }
      }
      smoothGrid[gy * gw + gx] = sum / cnt;
    }
  }

  // 2. Compute normalized reflectance [0..255] and measure actual indoor camera ink darkness (4.5th percentile)
  const reflByte = new Uint8ClampedArray(innerW * innerH);
  const hist = new Uint32Array(256);
  const hx0 = Math.floor(innerW * 0.08);
  const hx1 = Math.ceil(innerW * 0.92);
  const hy0 = Math.floor(innerH * 0.08);
  const hy1 = Math.ceil(innerH * 0.92);
  let histTotal = 0;

  for (let y = 0; y < innerH; y++) {
    const fy = Math.max(0, Math.min(gh - 1.001, (y + 0.5) / cell - 0.5));
    const gy0 = Math.floor(fy);
    const gy1 = Math.min(gh - 1, gy0 + 1);
    const ty = fy - gy0;
    const rowOff = y * innerW;
    const inHistY = y >= hy0 && y < hy1;

    for (let x = 0; x < innerW; x++) {
      const fx = Math.max(0, Math.min(gw - 1.001, (x + 0.5) / cell - 0.5));
      const gx0 = Math.floor(fx);
      const gx1 = Math.min(gw - 1, gx0 + 1);
      const tx = fx - gx0;

      const topEnv = smoothGrid[gy0 * gw + gx0] * (1 - tx) + smoothGrid[gy0 * gw + gx1] * tx;
      const botEnv = smoothGrid[gy1 * gw + gx0] * (1 - tx) + smoothGrid[gy1 * gw + gx1] * tx;
      const paperLum = Math.max(96, topEnv * (1 - ty) + botEnv * ty);

      const pIdx = (rowOff + x) * 4;
      const lum = (d[pIdx] * 77 + d[pIdx + 1] * 150 + d[pIdx + 2] * 29) >> 8;
      const rb = Math.max(0, Math.min(255, Math.round((lum / paperLum) * 255)));
      reflByte[rowOff + x] = rb;

      if (inHistY && x >= hx0 && x < hx1) {
        hist[rb]++;
        histTotal++;
      }
    }
  }

  // Find 4.5th percentile ink reflectance so washed-out indoor camera ink becomes rich solid black without shattering thin serifs
  let cum = 0;
  const inkTargetCount = Math.max(1, Math.floor(histTotal * 0.045));
  let inkKnee = 115; // default ~0.45 reflectance
  for (let b = 0; b < 256; b++) {
    cum += hist[b];
    if (cum >= inkTargetCount) {
      inkKnee = b;
      break;
    }
  }
  // Clamp inkKnee into safe physical range [52..178] (reflectance 0.20..0.70)
  inkKnee = Math.max(52, Math.min(178, inkKnee));
  // Paper white knee at ~0.87 reflectance (222/255) erases paper grain & thin-page backside show-through!
  const paperKnee = Math.max(inkKnee + 38, 222);
  const kneeSpan = Math.max(20, paperKnee - inkKnee);

  const lut = new Uint8ClampedArray(256);
  for (let b = 0; b < 256; b++) {
    if (b <= inkKnee) {
      lut[b] = 16;
    } else if (b >= paperKnee) {
      lut[b] = 252;
    } else {
      const t = (b - inkKnee) / kneeSpan;
      const smooth = t * t * (3 - 2 * t);
      lut[b] = Math.round(16 + smooth * 236);
    }
  }

  const cleanGray = new Uint8ClampedArray(innerW * innerH);
  for (let i = 0; i < cleanGray.length; i++) {
    const v = lut[reflByte[i]];
    cleanGray[i] = v;
    const pIdx = i * 4;
    d[pIdx] = v;
    d[pIdx + 1] = v;
    d[pIdx + 2] = v;
    d[pIdx + 3] = 255;
  }
  wCtx.putImageData(imgData, 0, 0);

  // 3. Auto-deskew small handheld camera tilt (-8.5°..+8.5°) + add 48px pure white quiet-zone border
  const deskewRad = findOptimalDeskewAngleRad(cleanGray, innerW, innerH);
  const pad = 48;
  const finalCv = document.createElement('canvas');
  finalCv.width = innerW + pad * 2;
  finalCv.height = innerH + pad * 2;
  const fCtx = finalCv.getContext('2d')!;
  fCtx.fillStyle = '#fcfcfc';
  fCtx.fillRect(0, 0, finalCv.width, finalCv.height);

  if (Math.abs(deskewRad) > 0.004) {
    fCtx.save();
    fCtx.translate(finalCv.width / 2, finalCv.height / 2);
    fCtx.rotate(deskewRad);
    fCtx.drawImage(workCv, -innerW / 2, -innerH / 2);
    fCtx.restore();
  } else {
    fCtx.drawImage(workCv, pad, pad);
  }

  return finalCv;
}

interface RawOcrLine {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  height: number;
  paraGroup: number;
  hasDropCap: boolean;
}

const COMMON_SHORT_WORDS = new Set([
  'a', 'i', 'am', 'an', 'as', 'at', 'be', 'by', 'do', 'go', 'he', 'hi',
  'if', 'in', 'is', 'it', 'me', 'my', 'no', 'of', 'oh', 'on', 'or', 'ox',
  'so', 'to', 'up', 'us', 'we', 'mr', 'ms', 'dr', 'st', 'p', 'pp'
]);

const COMMON_COMPOUND_PREFIXES = new Set([
  'self', 'well', 'half', 'all', 'cross', 'ex', 'non', 'anti', 'co',
  'mid', 'neo', 'old', 'new', 'long', 'high', 'low', 'full',
  'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'
]);

// Repairs common book-print OCR ligatures & serif confusions while stripping non-book border noise
function cleanPrintedBookLine(rawLineText: string): string {
  return rawLineText
    .replace(/ﬁ/g, 'fi')
    .replace(/ﬂ/g, 'fl')
    .replace(/ﬀ/g, 'ff')
    .replace(/ﬃ/g, 'ffi')
    .replace(/ﬄ/g, 'ffl')
    .replace(/[“”]/g, (m) => m)
    .replace(/\s+/g, ' ')
    // Strip stray margin border speckles at line edges
    .replace(/^[\s|\\/_~¬^+=<>«»•·]+(?=[A-Za-z0-9"“'‘—])/, '')
    .replace(/(?<=[A-Za-z0-9.,;!?'"”’—])[\s|\\/_~¬^+=<>]+$/, '')
    // Repair serif 'I' misread as '|' or 'l' before apostrophes
    .replace(/(^|\s)[|l](\s|'m\b|’m\b|'ll\b|’ll\b|'ve\b|’ve\b|'d\b|’d\b)/g, '$1I$2')
    // Repair common digit-inside-word serif confusions (e.g. "0f" -> "of", "t0" -> "to", "1n" -> "in")
    .replace(/\b0f\b/g, 'of')
    .replace(/\bt0\b/g, 'to')
    .replace(/\b1n\b/g, 'in')
    .replace(/([a-z])0([a-z])/g, '$1o$2')
    .replace(/([a-z])1([a-z])/g, '$1i$2')
    .replace(/''/g, '”')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

function isLikelyGibberishToken(word: string, conf: number): boolean {
  const lettersOnly = word.replace(/[^A-Za-z]/g, '');
  const digitsOnly = word.replace(/[^0-9]/g, '');
  const weirdSymbols = word.replace(/[A-Za-z0-9.,;!?'"“”‘’—–\-()[\]…*•&/]/g, '');

  // Reject tokens dominated by strange OCR noise characters (|, \, ~, ^, =, <, >, ¬, etc.)
  if (weirdSymbols.length >= 2 || (weirdSymbols.length === 1 && conf < 68)) {
    return true;
  }

  if (lettersOnly.length === 0 && digitsOnly.length === 0) {
    return !/^[-—–*•"“”'‘’…]+$/.test(word) || conf < 55;
  }

  // Pure number (e.g. page number, year, chapter number)
  if (digitsOnly.length > 0 && lettersOnly.length === 0) {
    return conf < 42;
  }

  const lower = lettersOnly.toLowerCase();
  if (lettersOnly.length <= 2) {
    if (COMMON_SHORT_WORDS.has(lower) || /^[IVXLCDM]+$/.test(lettersOnly)) {
      return conf < 28;
    }
    return conf < 62;
  }

  // Words >= 4 letters without any vowel (a, e, i, o, u, y) and low confidence are almost always margin/gutter noise
  const hasVowel = /[aeiouy]/i.test(lower);
  if (!hasVowel && lettersOnly.length >= 4 && !/^[IVXLCDM]+$/.test(lettersOnly)) {
    return true;
  }

  // Mixed random case inside word (e.g. "tHeR" or "xYz") at low confidence
  const internalCaps = (lettersOnly.slice(1).match(/[A-Z]/g) || []).length;
  if (
    internalCaps >= 2 &&
    lettersOnly !== lettersOnly.toUpperCase() &&
    conf < 68
  ) {
    return true;
  }

  return conf < 34;
}

// Filters low-confidence border & symbol noise tokens out of a Tesseract line while keeping valid prose words
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractCleanLineFromWords(line: any): { text: string; avgConf: number; validWordCount: number } {
  if (!Array.isArray(line?.words) || line.words.length === 0) {
    const cleaned = cleanPrintedBookLine(String(line?.text || ''));
    return {
      text: cleaned,
      avgConf: line?.confidence ?? 70,
      validWordCount: cleaned ? cleaned.split(/\s+/).length : 0
    };
  }

  const keptWords: string[] = [];
  let confSum = 0;
  let confCnt = 0;

  line.words.forEach((wObj: { text?: string; confidence?: number }) => {
    const rawW = String(wObj?.text || '').trim();
    if (!rawW) return;
    const conf = wObj?.confidence ?? 70;

    if (isLikelyGibberishToken(rawW, conf)) {
      return;
    }

    keptWords.push(rawW);
    confSum += conf;
    confCnt++;
  });

  const joined = cleanPrintedBookLine(keptWords.join(' '));
  return {
    text: joined,
    avgConf: confCnt > 0 ? confSum / confCnt : 0,
    validWordCount: keptWords.length
  };
}

// Merges split horizontal segments that belong to the SAME visual printed line (e.g. curved book baseline split into left + right halves)
// sorting left-to-right (x0) so words NEVER scramble out of reading order!
function mergeSameBaselineSegments(lines: RawOcrLine[], medianH: number): RawOcrLine[] {
  if (lines.length <= 1) return lines;

  const result: RawOcrLine[] = [];
  for (const seg of lines) {
    const segMidY = (seg.y0 + seg.y1) * 0.5;
    // Check if seg sits on the same horizontal baseline as the most recent line (or one just before it)
    let merged = false;
    for (let k = Math.max(0, result.length - 2); k < result.length; k++) {
      const target = result[k];
      const targetMidY = (target.y0 + target.y1) * 0.5;
      const sameBaseline = Math.abs(segMidY - targetMidY) < medianH * 0.44;
      const horizontalOverlap = Math.min(seg.x1, target.x1) - Math.max(seg.x0, target.x0);

      if (sameBaseline && horizontalOverlap < medianH * 0.5) {
        if (seg.x0 < target.x0) {
          target.text = cleanPrintedBookLine(`${seg.text} ${target.text}`);
          target.x0 = seg.x0;
          target.hasDropCap = seg.hasDropCap || target.hasDropCap;
        } else {
          target.text = cleanPrintedBookLine(`${target.text} ${seg.text}`);
          target.x1 = seg.x1;
        }
        target.y0 = Math.min(target.y0, seg.y0);
        target.y1 = Math.max(target.y1, seg.y1);
        target.height = Math.max(target.height, seg.height);
        merged = true;
        break;
      }
    }
    if (!merged) {
      result.push({ ...seg });
    }
  }

  // Final gentle top-to-bottom ordering of distinct baselines
  result.sort((a, b) => (a.y0 + a.y1) * 0.5 - (b.y0 + b.y1) * 0.5);
  return result;
}

function joinWrappedBookLines(lines: string[]): string {
  if (lines.length === 0) return '';
  let acc = lines[0].trim();

  for (let i = 1; i < lines.length; i++) {
    const next = lines[i].trim();
    if (!next) continue;

    const hyphenMatch = acc.match(/([A-Za-z]{2,})[-‐‑]\s*$/);
    const nextWordMatch = next.match(/^([a-z][a-zA-Z]*)/);

    if (hyphenMatch && nextWordMatch) {
      const prefix = hyphenMatch[1].toLowerCase();
      if (COMMON_COMPOUND_PREFIXES.has(prefix)) {
        acc = acc.replace(/[-‐‑]\s*$/, '-') + next;
      } else {
        acc = acc.replace(/[-‐‑]\s*$/, '') + next;
      }
    } else {
      acc = acc + ' ' + next;
    }
  }
  return acc;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function makeBlockId(): string {
  return `blk-${Math.random().toString(36).slice(2, 9)}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function reconstructBookTypography(pageData: any): {
  pageNumber?: string;
  chapterTitle?: string;
  blocks: FormattedBlock[];
  dropCap: boolean;
} {
  const extractedLines: RawOcrLine[] = [];
  let paraCounter = 0;

  if (Array.isArray(pageData?.blocks)) {
    for (const block of pageData.blocks) {
      if (!Array.isArray(block?.paragraphs)) continue;
      for (const para of block.paragraphs) {
        paraCounter++;
        if (!Array.isArray(para?.lines)) continue;
        for (const line of para.lines) {
          const { text: cleaned, avgConf, validWordCount } = extractCleanLineFromWords(line);
          if (!cleaned || validWordCount === 0) continue;

          const letterCount = (cleaned.match(/[A-Za-z0-9]/g) || []).length;
          if (letterCount === 0 && !/[*•·—–]/.test(cleaned)) continue;
          if (avgConf < 40 && letterCount < cleaned.length * 0.55) continue;
          if (cleaned.length === 1 && !/[A-Za-z0-9I*]/.test(cleaned)) continue;

          const bbox = line.bbox || { x0: 0, y0: 0, x1: 100, y1: 20 };
          let hasDropCap = false;
          if (Array.isArray(line.words) && line.words[0]?.symbols?.[0]?.is_dropcap) {
            hasDropCap = true;
          }
          extractedLines.push({
            text: cleaned,
            x0: bbox.x0,
            y0: bbox.y0,
            x1: bbox.x1,
            y1: bbox.y1,
            height: Math.max(8, bbox.y1 - bbox.y0),
            paraGroup: paraCounter,
            hasDropCap
          });
        }
      }
    }
  }

  if (extractedLines.length === 0) {
    const rawFallback = String(pageData?.text || '')
      .split('\n')
      .map((l) => cleanPrintedBookLine(l))
      .filter((l) => (l.match(/[A-Za-z]/g) || []).length >= 2)
      .join(' ');
    return {
      blocks: rawFallback ? parseEditableTextToBlocks(rawFallback) : [],
      dropCap: false
    };
  }

  const initialMedianH = median(extractedLines.map((l) => l.height)) || 24;
  // Reassemble any split baseline segments in left-to-right reading order before paragraph analysis
  const rawLines = mergeSameBaselineSegments(extractedLines, initialMedianH);
  const medianH = median(rawLines.map((l) => l.height)) || initialMedianH;

  let detectedPageNumber: string | undefined;
  let detectedChapterTitle: string | undefined;

  // Detect running header / top page number
  if (rawLines.length >= 3) {
    const first = rawLines[0];
    const second = rawLines[1];
    const topGap = second.y0 - first.y1;
    const purePageNum = first.text.match(/^(?:p\.?\s*)?(\d{1,4}|[ivxlcdm]{1,7})$/i);
    const headerWithNum =
      first.text.match(/^(\d{1,4})\s+[A-Z0-9\s.'’,-]{3,}$/) ||
      first.text.match(/^[A-Z0-9\s.'’,-]{3,}\s+(\d{1,4})$/);

    if (purePageNum && topGap > medianH * 0.40) {
      detectedPageNumber = purePageNum[1];
      rawLines.shift();
    } else if (headerWithNum && topGap > medianH * 0.50 && first.height <= medianH * 1.08) {
      detectedPageNumber = headerWithNum[1];
      rawLines.shift();
    }
  }

  // Detect bottom footer page number
  if (rawLines.length >= 2) {
    const last = rawLines[rawLines.length - 1];
    const prev = rawLines[rawLines.length - 2];
    const botGap = last.y0 - prev.y1;
    const pureFooterNum = last.text.match(/^[-—–\s]*(?:page\s*|p\.?\s*)?(\d{1,4}|[ivxlcdm]{1,7})[-—–\s]*$/i);
    if (pureFooterNum && botGap > medianH * 0.30) {
      if (!detectedPageNumber) detectedPageNumber = pureFooterNum[1];
      rawLines.pop();
    }
  }

  if (rawLines.length === 0) {
    return { pageNumber: detectedPageNumber, blocks: [], dropCap: false };
  }

  const sortedX0 = [...rawLines.map((l) => l.x0)].sort((a, b) => a - b);
  const sortedX1 = [...rawLines.map((l) => l.x1)].sort((a, b) => a - b);
  const colLeft = sortedX0[Math.floor(sortedX0.length * 0.15)] ?? sortedX0[0];
  const colRight = sortedX1[Math.floor(sortedX1.length * 0.85)] ?? sortedX1[sortedX1.length - 1];
  const colWidth = Math.max(120, colRight - colLeft);
  const colCenter = (colLeft + colRight) / 2;

  const lineGaps: number[] = [];
  for (let i = 1; i < rawLines.length; i++) {
    const g = rawLines[i].y0 - rawLines[i - 1].y1;
    if (g >= -medianH * 0.3 && g < medianH * 2.5) {
      lineGaps.push(Math.max(1, g));
    }
  }
  const medianGap = Math.max(4, median(lineGaps) || medianH * 0.36);

  const blocks: FormattedBlock[] = [];
  let currentParaLines: string[] = [];
  let currentType: FormattedBlock['type'] = 'paragraph';
  let currentIndent = false;
  let sawDropCap = rawLines[0]?.hasDropCap ?? false;

  const flushParagraph = () => {
    if (currentParaLines.length === 0) return;
    const text = joinWrappedBookLines(currentParaLines);
    if (text.trim()) {
      blocks.push({
        id: makeBlockId(),
        type: currentType,
        text: text.trim(),
        indent: currentIndent,
        align: currentType === 'chapter' || currentType === 'divider' ? 'center' : 'justify'
      });
    }
    currentParaLines = [];
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const prev = i > 0 ? rawLines[i - 1] : null;

    if (/^[*•·\-—–\s]{3,}$/.test(line.text) && /[*\-—•·]/.test(line.text)) {
      flushParagraph();
      blocks.push({
        id: makeBlockId(),
        type: 'divider',
        text: '• • •',
        align: 'center'
      });
      continue;
    }

    const lineCenter = (line.x0 + line.x1) / 2;
    const lineWidth = line.x1 - line.x0;
    const isCentered =
      lineWidth < colWidth * 0.76 &&
      Math.abs(lineCenter - colCenter) < colWidth * 0.11 &&
      line.x0 - colLeft > colWidth * 0.08;
    const isChapterPattern =
      /^(?:CHAPTER|PART|BOOK|SECTION|PROLOGUE|EPILOGUE|ACT|SCENE)\b/i.test(line.text) ||
      /^[IVXLCDM]+\.?$/.test(line.text);
    const isAllCapsHeader =
      i === 0 &&
      line.text.length >= 4 &&
      line.text.length <= 56 &&
      line.text === line.text.toUpperCase() &&
      /[A-Z]{3}/.test(line.text);
    const isLargeHeading = line.height > medianH * 1.36 && line.text.length < 56;

    if ((isChapterPattern || isAllCapsHeader || (isCentered && line.text.length < 50) || isLargeHeading) && i <= 2) {
      flushParagraph();
      if (!detectedChapterTitle) {
        detectedChapterTitle = line.text;
      } else {
        blocks.push({
          id: makeBlockId(),
          type: 'chapter',
          text: line.text,
          align: 'center'
        });
      }
      sawDropCap = true;
      continue;
    }

    // Use local left margin of neighboring lines so perspective keystone on angled photos never triggers fake indents!
    const localLeftWindow: number[] = [];
    for (let wIdx = Math.max(0, i - 3); wIdx <= Math.min(rawLines.length - 1, i + 3); wIdx++) {
      localLeftWindow.push(rawLines[wIdx].x0);
    }
    localLeftWindow.sort((a, b) => a - b);
    const localLeftEdge = localLeftWindow[Math.min(1, localLeftWindow.length - 1)] ?? colLeft;

    const localIndentRatio = (line.x0 - localLeftEdge) / colWidth;
    const prevEndedShort = prev ? (colRight - prev.x1) / colWidth > 0.16 : false;
    const prevEndedSentence = prev ? /[.!?…”’"']$/.test(prev.text) : true;
    const verticalGap = prev ? line.y0 - prev.y1 : 0;
    const isLargeVerticalBreak = prev ? verticalGap > Math.max(medianGap * 1.65, medianH * 0.65) : false;
    const isFirstLineIndented = localIndentRatio > 0.042 && localIndentRatio <= 0.24;
    const tesseractNewPara = prev ? line.paraGroup !== prev.paraGroup : false;

    const shouldStartNewParagraph =
      currentParaLines.length === 0 ||
      isLargeVerticalBreak ||
      (isFirstLineIndented && (prevEndedSentence || prevEndedShort || tesseractNewPara)) ||
      (prevEndedShort && prevEndedSentence);

    if (shouldStartNewParagraph) {
      flushParagraph();
      const startsWithQuote = /^["“'‘—–]/.test(line.text);
      currentType = startsWithQuote ? 'dialogue' : 'paragraph';
      currentIndent = isFirstLineIndented || (blocks.length > 0 && !isLargeVerticalBreak);
      currentParaLines.push(line.text);
    } else {
      currentParaLines.push(line.text);
    }
  }

  flushParagraph();

  return {
    pageNumber: detectedPageNumber,
    chapterTitle: detectedChapterTitle,
    blocks,
    dropCap: sawDropCap
  };
}

function rotateCanvasQuarterTurns(src: HTMLCanvasElement, quarterTurns: 1 | 2 | 3): HTMLCanvasElement {
  const odd = quarterTurns % 2 !== 0;
  const out = document.createElement('canvas');
  out.width = odd ? src.height : src.width;
  out.height = odd ? src.width : src.height;
  const ctx = out.getContext('2d')!;
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((quarterTurns * Math.PI) / 2);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

// Scores how coherent an OCR text result is (number of real >=3-letter vowel-bearing words weighted by confidence)
function scoreProseCoherence(rawText: string, confidence: number): number {
  const tokens = rawText.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;
  let realWords = 0;
  for (const tok of tokens) {
    const letters = tok.replace(/[^A-Za-z]/g, '');
    if (letters.length >= 3 && /[aeiouy]/i.test(letters)) {
      realWords++;
    }
  }
  const ratio = realWords / tokens.length;
  return realWords * ratio * Math.max(20, confidence);
}

export async function extractFormattedPageFromCroppedCanvas(
  orientedSourceCanvas: HTMLCanvasElement,
  crop: PageCropBox,
  onProgress?: (u: OcrProgressUpdate) => void
): Promise<OcrFormattedPageResult> {
  onProgress?.({ stage: 'Enhancing print clarity…', progress: 0.08 });
  const ocrCanvas = prepareCroppedBookPageCanvas(orientedSourceCanvas, crop);

  const worker = await getOrCreateOcrWorker(onProgress);
  const Tesseract = await import('tesseract.js');

  await worker.setParameters({
    tessedit_pageseg_mode: Tesseract.PSM ? Tesseract.PSM.SINGLE_COLUMN : ('4' as never)
  });

  let result = await worker.recognize(
    ocrCanvas,
    { rotateAuto: true },
    { text: true, blocks: true }
  );

  let reconstructed = reconstructBookTypography(result.data);
  let rawText = blocksToEditableText(reconstructed.blocks);
  let bestScore = scoreProseCoherence(rawText, result.data?.confidence ?? 50);

  // Automatic 180° / 90° / 270° recovery if photo was upside-down (180°) or sideways (90°/270°)!
  if (bestScore < 110) {
    const recoveryTurns: Array<2 | 1 | 3> = [2, 1, 3];
    for (const turns of recoveryTurns) {
      onProgress?.({ stage: 'Auto-orienting page…', progress: 0.62 });
      const rotCv = rotateCanvasQuarterTurns(ocrCanvas, turns);
      const rotRes = await worker.recognize(
        rotCv,
        { rotateAuto: true },
        { text: true, blocks: true }
      );
      const rotRec = reconstructBookTypography(rotRes.data);
      const rotText = blocksToEditableText(rotRec.blocks);
      const rotScore = scoreProseCoherence(rotText, rotRes.data?.confidence ?? 50);
      if (rotScore > bestScore * 1.35 && rotScore > 40) {
        result = rotRes;
        reconstructed = rotRec;
        rawText = rotText;
        bestScore = rotScore;
        if (bestScore >= 240) break;
      }
    }
  }

  // Fallback to SINGLE_BLOCK (PSM 6) if user tightly framed a single short 1-line quote that PSM 4 skipped
  if (rawText.trim().length < 8) {
    await worker.setParameters({
      tessedit_pageseg_mode: Tesseract.PSM ? Tesseract.PSM.SINGLE_BLOCK : ('6' as never)
    });
    const retry = await worker.recognize(
      ocrCanvas,
      { rotateAuto: true },
      { text: true, blocks: true }
    );
    const retryRec = reconstructBookTypography(retry.data);
    const retryText = blocksToEditableText(retryRec.blocks);
    if (retryText.trim().length > rawText.trim().length) {
      result = retry;
      reconstructed = retryRec;
      rawText = retryText;
    }
  }

  onProgress?.({ stage: 'Formatting paragraphs…', progress: 0.95 });
  let finalBlocks = reconstructed.blocks;

  if (!rawText.trim() && result?.data?.text?.trim()) {
    const cleanedLines = String(result.data.text)
      .split('\n')
      .map((l) => cleanPrintedBookLine(l))
      .filter((l) => (l.match(/[A-Za-z]/g) || []).length >= 2);
    rawText = joinWrappedBookLines(cleanedLines);
    finalBlocks = rawText ? parseEditableTextToBlocks(rawText) : [];
  }

  onProgress?.({ stage: 'Done', progress: 1.0 });
  return {
    pageNumber: reconstructed.pageNumber,
    chapterTitle: reconstructed.chapterTitle,
    blocks: finalBlocks,
    rawText,
    dropCap: reconstructed.dropCap,
    confidence: result.data?.confidence ?? 85
  };
}

export function blocksToEditableText(blocks: FormattedBlock[]): string {
  return blocks
    .map((b) => {
      if (b.type === 'divider') return '• • •';
      return b.text;
    })
    .join('\n\n');
}

export function parseEditableTextToBlocks(
  rawText: string,
  defaultHighlight: HighlightTone = 'none'
): FormattedBlock[] {
  const chunks = rawText
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .filter((c) => c.trim().length > 0);

  return chunks.map((chunk, idx): FormattedBlock => {
    const trimmed = chunk.trim();
    if (/^[*•·\-—–\s]{3,}$/.test(trimmed)) {
      return {
        id: makeBlockId(),
        type: 'divider',
        text: '• • •',
        align: 'center'
      };
    }

    const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
    const cleanPara = joinWrappedBookLines(lines).replace(/\s+/g, ' ').trim();
    const isQuote = /^["“].*["”]$/.test(cleanPara) && chunks.length === 1;

    return {
      id: makeBlockId(),
      type: isQuote ? 'blockquote' : 'paragraph',
      text: cleanPara,
      indent: !isQuote && idx > 0,
      align: 'justify',
      highlight: defaultHighlight
    };
  });
}
