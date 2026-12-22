import * as THREE from 'three';
import { getFoilColors, getInstantCoverSrc, upgradeBookCoverUrl } from '../books/bookUtils';
import type { BookPageEntry, FoilStyle, SavedBook } from '../db';
import { getGlobalActiveQualityTier } from './devicePerformance';

let cachedNeutralPlaceholderTex: THREE.CanvasTexture | null = null;
export function getSharedNeutralCoverPlaceholder(): THREE.CanvasTexture {
  if (cachedNeutralPlaceholderTex) return cachedNeutralPlaceholderTex;
  const cv = document.createElement('canvas');
  cv.width = 4;
  cv.height = 4;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#d8cec0';
  ctx.fillRect(0, 0, 4, 4);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedNeutralPlaceholderTex = tex;
  return tex;
}

// Persistent GPU texture caches so StrictMode remounts, shelf switches, or trashcan throws NEVER blank out or re-upload covers/spines!
export const persistentCoverTexCache = new Map<string, THREE.Texture>();
export const persistentSpineTexCache = new Map<string, THREE.Texture>();
export const persistentBackCoverTexCache = new Map<string, THREE.CanvasTexture>();

export function getCachedBookGpuTextures(book: SavedBook): {
  coverTex: THREE.Texture | null;
  spineTex: THREE.Texture | null;
} {
  const upgradedUrl = book.coverUrl ? upgradeBookCoverUrl(book.coverUrl) : '';
  const instantSrc = getInstantCoverSrc(book);
  const coverTex =
    (upgradedUrl && persistentCoverTexCache.get(upgradedUrl)) ||
    (instantSrc && persistentCoverTexCache.get(instantSrc)) ||
    (book.coverDataUrl && persistentCoverTexCache.get(book.coverDataUrl)) ||
    (book.coverUrl && persistentCoverTexCache.get(book.coverUrl)) ||
    null;
  const spineTex = (book.spineUrl && persistentSpineTexCache.get(book.spineUrl)) || null;
  return { coverTex, spineTex };
}

// Singleton procedural PBR textures & environment map so zero duplicate canvases leak into VRAM

let cachedPageTextures: {
  topBottomMap: THREE.CanvasTexture;
  topBottomBump: THREE.CanvasTexture;
  foreEdgeMap: THREE.CanvasTexture;
  foreEdgeBump: THREE.CanvasTexture;
} | null = null;

export function getSharedPageTextures() {
  if (cachedPageTextures) return cachedPageTextures;

  // Top / Bottom stacked page edges
  const tbColor = document.createElement('canvas');
  tbColor.width = 512;
  tbColor.height = 512;
  const ctxTBC = tbColor.getContext('2d')!;
  ctxTBC.fillStyle = '#faf5ea';
  ctxTBC.fillRect(0, 0, 512, 512);

  const tbBump = document.createElement('canvas');
  tbBump.width = 512;
  tbBump.height = 512;
  const ctxTBB = tbBump.getContext('2d')!;
  ctxTBB.fillStyle = '#808080';
  ctxTBB.fillRect(0, 0, 512, 512);

  for (let x = 0; x < 512; x += 2) {
    const shade = Math.random() * 0.16 + 0.03;
    ctxTBC.fillStyle = `rgba(102, 82, 54, ${shade})`;
    ctxTBC.fillRect(x, 0, 1, 512);

    const bVal = Math.floor(95 + Math.random() * 125);
    ctxTBB.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
    ctxTBB.fillRect(x, 0, 1, 512);
    ctxTBB.fillStyle = 'rgb(45,45,45)';
    ctxTBB.fillRect(x + 1, 0, 1, 512);
  }
  // Subtle gutter shadow near spine edge
  const gutterGrad = ctxTBC.createLinearGradient(0, 0, 0, 512);
  gutterGrad.addColorStop(0, 'rgba(60, 45, 28, 0.18)');
  gutterGrad.addColorStop(0.15, 'rgba(60, 45, 28, 0.0)');
  gutterGrad.addColorStop(0.85, 'rgba(60, 45, 28, 0.0)');
  gutterGrad.addColorStop(1, 'rgba(60, 45, 28, 0.12)');
  ctxTBC.fillStyle = gutterGrad;
  ctxTBC.fillRect(0, 0, 512, 512);

  const topBottomMap = new THREE.CanvasTexture(tbColor);
  topBottomMap.wrapS = THREE.RepeatWrapping;
  topBottomMap.wrapT = THREE.RepeatWrapping;
  topBottomMap.colorSpace = THREE.SRGBColorSpace;

  const topBottomBump = new THREE.CanvasTexture(tbBump);
  topBottomBump.wrapS = THREE.RepeatWrapping;
  topBottomBump.wrapT = THREE.RepeatWrapping;

  // Fore-edge vertical page strata
  const feColor = document.createElement('canvas');
  feColor.width = 512;
  feColor.height = 512;
  const ctxFEC = feColor.getContext('2d')!;
  ctxFEC.fillStyle = '#f8f2e4';
  ctxFEC.fillRect(0, 0, 512, 512);

  const feBump = document.createElement('canvas');
  feBump.width = 512;
  feBump.height = 512;
  const ctxFEB = feBump.getContext('2d')!;
  ctxFEB.fillStyle = '#808080';
  ctxFEB.fillRect(0, 0, 512, 512);

  for (let x = 0; x < 512; x += 2) {
    const shade = Math.random() * 0.16 + 0.03;
    ctxFEC.fillStyle = `rgba(96, 76, 48, ${shade})`;
    ctxFEC.fillRect(x, 0, 1, 512);

    const bVal = Math.floor(100 + Math.random() * 120);
    ctxFEB.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
    ctxFEB.fillRect(x, 0, 1, 512);
    ctxFEB.fillStyle = 'rgb(42,42,42)';
    ctxFEB.fillRect(x + 1, 0, 1, 512);
  }

  const foreEdgeMap = new THREE.CanvasTexture(feColor);
  foreEdgeMap.wrapS = THREE.RepeatWrapping;
  foreEdgeMap.wrapT = THREE.RepeatWrapping;
  foreEdgeMap.colorSpace = THREE.SRGBColorSpace;

  const foreEdgeBump = new THREE.CanvasTexture(feBump);
  foreEdgeBump.wrapS = THREE.RepeatWrapping;
  foreEdgeBump.wrapT = THREE.RepeatWrapping;

  cachedPageTextures = { topBottomMap, topBottomBump, foreEdgeMap, foreEdgeBump };
  return cachedPageTextures;
}

let cachedClothBump: THREE.CanvasTexture | null = null;
export function getSharedClothBumpTexture(): THREE.CanvasTexture {
  if (cachedClothBump) return cachedClothBump;
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#7c7c7c';
  ctx.fillRect(0, 0, size, size);

  // Fine linen / buckram bookbinder weave
  for (let y = 0; y < size; y += 4) {
    const v = 115 + ((y * 13) % 30);
    ctx.fillStyle = `rgba(${v}, ${v}, ${v}, 0.55)`;
    ctx.fillRect(0, y, size, 2);
  }
  for (let x = 0; x < size; x += 4) {
    const v = 140 + ((x * 17) % 35);
    ctx.fillStyle = `rgba(${v}, ${v}, ${v}, 0.5)`;
    ctx.fillRect(x, 0, 2, size);
  }
  for (let i = 0; i < 1800; i++) {
    const x = Math.floor(Math.random() * size);
    const y = Math.floor(Math.random() * size);
    const b = Math.random() > 0.5 ? 185 : 70;
    ctx.fillStyle = `rgba(${b},${b},${b},0.22)`;
    ctx.fillRect(x, y, 2, 2);
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 7);
  cachedClothBump = tex;
  return tex;
}

let cachedLeatherBump: THREE.CanvasTexture | null = null;
export function getSharedLeatherBumpTexture(): THREE.CanvasTexture {
  if (cachedLeatherBump) return cachedLeatherBump;
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#828282';
  ctx.fillRect(0, 0, size, size);

  // Pebbled Morocco leather grain cells
  for (let i = 0; i < 950; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 1.8 + Math.random() * 3.8;
    const g = ctx.createRadialGradient(x - r * 0.25, y - r * 0.25, 0.2, x, y, r);
    g.addColorStop(0, 'rgba(215, 215, 215, 0.55)');
    g.addColorStop(0.7, 'rgba(130, 130, 130, 0.25)');
    g.addColorStop(1, 'rgba(42, 42, 42, 0.55)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 6);
  cachedLeatherBump = tex;
  return tex;
}

let cachedPaperGrainBump: THREE.CanvasTexture | null = null;
export function getSharedPaperGrainBumpTexture(): THREE.CanvasTexture {
  if (cachedPaperGrainBump) return cachedPaperGrainBump;
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 4200; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const v = Math.floor(108 + Math.random() * 44);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, y, 1.5, 1.5);
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 4);
  cachedPaperGrainBump = tex;
  return tex;
}

let cachedWoodAssets: {
  woodMap: THREE.CanvasTexture;
  woodBump: THREE.CanvasTexture;
  woodRoughness: THREE.CanvasTexture;
  sideWoodMap: THREE.CanvasTexture;
  sideWoodBump: THREE.CanvasTexture;
  sideWoodRoughness: THREE.CanvasTexture;
  backMap: THREE.CanvasTexture;
  backBump: THREE.CanvasTexture;
  bayAoShadowMap: THREE.CanvasTexture;
} | null = null;

export function getSharedWoodAssets() {
  if (cachedWoodAssets) return cachedWoodAssets;

  // Deterministic PRNG so cabinetmaker wood figure is consistent and seamless across horizontal tiling
  let seed = 9187;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const tier = getGlobalActiveQualityTier();
  const isLow = tier === 'low';
  const aniso = isLow ? 2 : tier === 'balanced' ? 4 : 16;
  const width = isLow ? 512 : 1024;
  const height = isLow ? 512 : 1024;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = width;
  colorCanvas.height = height;
  const ctx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = width;
  bumpCanvas.height = height;
  const bCtx = bumpCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = width;
  roughCanvas.height = height;
  const rCtx = roughCanvas.getContext('2d')!;

  // Longitudinal HORIZONTAL timber grain (U-axis along the 13.2-unit shelf boards & bullnose moulding!)
  const baseGrad = ctx.createLinearGradient(0, 0, 0, height);
  baseGrad.addColorStop(0, '#dac3a7');
  baseGrad.addColorStop(0.19, '#ccb192');
  baseGrad.addColorStop(0.41, '#e2cdb3');
  baseGrad.addColorStop(0.64, '#c7ab8b');
  baseGrad.addColorStop(0.83, '#dbc4a8');
  baseGrad.addColorStop(1, '#dac3a7');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, width, height);

  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, width, height);

  // Satin hand-rubbed lacquer finish base
  rCtx.fillStyle = '#6c6c6c';
  rCtx.fillRect(0, 0, width, height);

  // Seamless sinusoidal heartwood cathedral bands running horizontally along the shelf plank
  for (let band = 0; band < 9; band++) {
    const by = (band + 0.5) * (height / 9) + (rand() - 0.5) * 38;
    const bh = 38 + rand() * 56;
    const g = ctx.createLinearGradient(0, by - bh, 0, by + bh);
    g.addColorStop(0, 'rgba(78, 48, 24, 0)');
    g.addColorStop(0.5, `rgba(78, 48, 24, ${(0.09 + rand() * 0.08).toFixed(3)})`);
    g.addColorStop(1, 'rgba(78, 48, 24, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, by - bh, width, bh * 2);
  }

  // Seamless periodic horizontal wood fibers (start Y === end Y so RepeatWrapping has ZERO visible seam!)
  const fiberCount = isLow ? 650 : 1500;
  for (let i = 0; i < fiberCount; i++) {
    const y0 = rand() * height;
    const amp1 = (rand() - 0.5) * 18;
    const amp2 = (rand() - 0.5) * 10;
    const freq = (1 + Math.floor(rand() * 3)) * Math.PI * 2;
    const phase = rand() * Math.PI * 2;
    const lineWidth = rand() * 1.85 + 0.4;
    const alpha = rand() * 0.24 + 0.05;
    const isDarkLine = rand() > 0.30;

    const traceGrain = (target: CanvasRenderingContext2D) => {
      target.beginPath();
      for (let step = 0; step <= 16; step++) {
        const u = step / 16;
        const px = u * width;
        const py =
          y0 +
          Math.sin(u * freq + phase) * amp1 +
          Math.sin(u * freq * 2 + phase * 1.7) * amp2 -
          (Math.sin(phase) * amp1 + Math.sin(phase * 1.7) * amp2);
        if (step === 0) target.moveTo(px, py);
        else target.lineTo(px, py);
      }
    };

    ctx.strokeStyle = isDarkLine
      ? `rgba(72, 46, 26, ${(alpha * 0.85).toFixed(3)})`
      : `rgba(255, 248, 236, ${(alpha * 0.46).toFixed(3)})`;
    ctx.lineWidth = lineWidth;
    traceGrain(ctx);
    ctx.stroke();

    bCtx.strokeStyle = isDarkLine
      ? `rgba(24, 24, 24, ${(alpha * 1.9).toFixed(3)})`
      : `rgba(218, 218, 218, ${(alpha * 1.15).toFixed(3)})`;
    bCtx.lineWidth = lineWidth;
    traceGrain(bCtx);
    bCtx.stroke();

    rCtx.strokeStyle = isDarkLine
      ? `rgba(182, 182, 182, ${(alpha * 1.45).toFixed(3)})`
      : `rgba(88, 88, 88, ${alpha.toFixed(3)})`;
    rCtx.lineWidth = lineWidth;
    traceGrain(rCtx);
    rCtx.stroke();
  }

  // Fine hardwood open micro-pores (walnut/oak vessel flecks) for close-up Retina realism
  const poreCount = isLow ? 1200 : 3400;
  for (let p = 0; p < poreCount; p++) {
    const px = rand() * width;
    const py = rand() * height;
    const plen = 4 + rand() * 14;
    const pAlpha = 0.12 + rand() * 0.18;
    ctx.fillStyle = `rgba(54, 34, 18, ${pAlpha.toFixed(3)})`;
    ctx.fillRect(px, py, plen, 1.1);
    bCtx.fillStyle = `rgba(18, 18, 18, ${(pAlpha * 1.8).toFixed(3)})`;
    bCtx.fillRect(px, py, plen, 1.2);
    rCtx.fillStyle = `rgba(205, 205, 205, ${(pAlpha * 1.4).toFixed(3)})`;
    rCtx.fillRect(px, py, plen, 1.2);
  }

  const woodMap = new THREE.CanvasTexture(colorCanvas);
  woodMap.wrapS = THREE.RepeatWrapping;
  woodMap.wrapT = THREE.RepeatWrapping;
  woodMap.repeat.set(3, 1);
  woodMap.colorSpace = THREE.SRGBColorSpace;
  woodMap.anisotropy = aniso;

  const woodBump = new THREE.CanvasTexture(bumpCanvas);
  woodBump.wrapS = THREE.RepeatWrapping;
  woodBump.wrapT = THREE.RepeatWrapping;
  woodBump.repeat.set(3, 1);
  woodBump.anisotropy = aniso;

  const woodRoughness = new THREE.CanvasTexture(roughCanvas);
  woodRoughness.wrapS = THREE.RepeatWrapping;
  woodRoughness.wrapT = THREE.RepeatWrapping;
  woodRoughness.repeat.set(3, 1);
  woodRoughness.anisotropy = aniso;

  // 90°-rotated vertical-grain clone for upright side walls so cabinet joinery follows real wood grain direction!
  const makeRotatedCanvas = (src: HTMLCanvasElement) => {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const g = c.getContext('2d')!;
    g.translate(width / 2, height / 2);
    g.rotate(Math.PI / 2);
    g.drawImage(src, -width / 2, -height / 2);
    return c;
  };

  const sideWoodMap = new THREE.CanvasTexture(makeRotatedCanvas(colorCanvas));
  sideWoodMap.wrapS = THREE.RepeatWrapping;
  sideWoodMap.wrapT = THREE.RepeatWrapping;
  sideWoodMap.repeat.set(1, 2);
  sideWoodMap.colorSpace = THREE.SRGBColorSpace;
  sideWoodMap.anisotropy = aniso;

  const sideWoodBump = new THREE.CanvasTexture(makeRotatedCanvas(bumpCanvas));
  sideWoodBump.wrapS = THREE.RepeatWrapping;
  sideWoodBump.wrapT = THREE.RepeatWrapping;
  sideWoodBump.repeat.set(1, 2);
  sideWoodBump.anisotropy = aniso;

  const sideWoodRoughness = new THREE.CanvasTexture(makeRotatedCanvas(roughCanvas));
  sideWoodRoughness.wrapS = THREE.RepeatWrapping;
  sideWoodRoughness.wrapT = THREE.RepeatWrapping;
  sideWoodRoughness.repeat.set(1, 2);
  sideWoodRoughness.anisotropy = aniso;

  // Rich tongue-and-groove vertical walnut/oak backpanel with plank tonal variation & bevel grooves
  const backColor = document.createElement('canvas');
  backColor.width = width;
  backColor.height = height;
  const bcCtx = backColor.getContext('2d')!;
  bcCtx.fillStyle = '#d5c0a6';
  bcCtx.fillRect(0, 0, width, height);

  const backBumpCv = document.createElement('canvas');
  backBumpCv.width = width;
  backBumpCv.height = height;
  const bbCtx = backBumpCv.getContext('2d')!;
  bbCtx.fillStyle = '#808080';
  bbCtx.fillRect(0, 0, width, height);

  const plankCount = 16;
  const plankW = width / plankCount;
  for (let idx = 0; idx < plankCount; idx++) {
    const x = idx * plankW;
    const tone = ((idx * 5) % 7) - 3;
    bcCtx.fillStyle = `rgb(${213 + tone * 3}, ${192 + tone * 3}, ${166 + tone * 2})`;
    bcCtx.fillRect(x, 0, plankW, height);

    // Subtle shaded bevel across each tongue-and-groove slat
    const slatGrad = bcCtx.createLinearGradient(x, 0, x + plankW, 0);
    slatGrad.addColorStop(0, 'rgba(38, 24, 12, 0.22)');
    slatGrad.addColorStop(0.08, 'rgba(255, 248, 236, 0.12)');
    slatGrad.addColorStop(0.5, 'rgba(0, 0, 0, 0)');
    slatGrad.addColorStop(0.93, 'rgba(38, 24, 12, 0.08)');
    slatGrad.addColorStop(1, 'rgba(28, 18, 8, 0.34)');
    bcCtx.fillStyle = slatGrad;
    bcCtx.fillRect(x, 0, plankW, height);

    // Crisp V-joint shadow & specular chamfer highlight
    bcCtx.fillStyle = 'rgba(46, 30, 16, 0.68)';
    bcCtx.fillRect(x, 0, 2.6, height);
    bcCtx.fillStyle = 'rgba(255, 250, 240, 0.32)';
    bcCtx.fillRect(x + 2.6, 0, 1.5, height);

    bbCtx.fillStyle = '#0a0a0a';
    bbCtx.fillRect(x, 0, 2.8, height);
    bbCtx.fillStyle = '#cfcfcf';
    bbCtx.fillRect(x + 2.8, 0, 1.6, height);
  }

  // Vertical wood grain fibers & pores across backpanel planks
  const backFibers = isLow ? 450 : 950;
  for (let i = 0; i < backFibers; i++) {
    const x = rand() * width;
    const alpha = rand() * 0.16 + 0.03;
    const dark = rand() > 0.32;
    bcCtx.strokeStyle = dark
      ? `rgba(76, 52, 30, ${alpha.toFixed(3)})`
      : `rgba(255, 248, 236, ${(alpha * 0.45).toFixed(3)})`;
    bcCtx.lineWidth = rand() * 1.4 + 0.4;
    bcCtx.beginPath();
    bcCtx.moveTo(x, 0);
    const wave = (rand() - 0.5) * 8;
    bcCtx.bezierCurveTo(x + wave, height * 0.33, x - wave, height * 0.66, x, height);
    bcCtx.stroke();

    bbCtx.strokeStyle = dark
      ? `rgba(34, 34, 34, ${(alpha * 1.5).toFixed(3)})`
      : `rgba(205, 205, 205, ${alpha.toFixed(3)})`;
    bbCtx.lineWidth = 1.0;
    bbCtx.stroke();
  }

  const backMap = new THREE.CanvasTexture(backColor);
  backMap.wrapS = THREE.RepeatWrapping;
  backMap.wrapT = THREE.RepeatWrapping;
  backMap.repeat.set(2, 2);
  backMap.colorSpace = THREE.SRGBColorSpace;
  backMap.anisotropy = aniso;

  const backBump = new THREE.CanvasTexture(backBumpCv);
  backBump.wrapS = THREE.RepeatWrapping;
  backBump.wrapT = THREE.RepeatWrapping;
  backBump.repeat.set(2, 2);
  backBump.anisotropy = aniso;

  // Soft recessed-bay Ambient Occlusion shadow gradient (darkens under-shelf ceiling, side corners & back crease)
  const aoCv = document.createElement('canvas');
  aoCv.width = 512;
  aoCv.height = 512;
  const aoCtx = aoCv.getContext('2d')!;
  aoCtx.clearRect(0, 0, 512, 512);

  // Under-shelf top shadow gradient
  const topAo = aoCtx.createLinearGradient(0, 0, 0, 260);
  topAo.addColorStop(0, 'rgba(8, 5, 3, 0.72)');
  topAo.addColorStop(0.28, 'rgba(10, 6, 4, 0.34)');
  topAo.addColorStop(0.68, 'rgba(10, 6, 4, 0.08)');
  topAo.addColorStop(1, 'rgba(10, 6, 4, 0)');
  aoCtx.fillStyle = topAo;
  aoCtx.fillRect(0, 0, 512, 260);

  // Shelf-floor bottom crease AO
  const botAo = aoCtx.createLinearGradient(0, 512, 0, 410);
  botAo.addColorStop(0, 'rgba(8, 5, 3, 0.48)');
  botAo.addColorStop(0.45, 'rgba(10, 6, 4, 0.14)');
  botAo.addColorStop(1, 'rgba(10, 6, 4, 0)');
  aoCtx.fillStyle = botAo;
  aoCtx.fillRect(0, 410, 512, 102);

  // Left & right side-wall corner AO
  const leftAo = aoCtx.createLinearGradient(0, 0, 96, 0);
  leftAo.addColorStop(0, 'rgba(8, 5, 3, 0.50)');
  leftAo.addColorStop(0.5, 'rgba(8, 5, 3, 0.14)');
  leftAo.addColorStop(1, 'rgba(8, 5, 3, 0)');
  aoCtx.fillStyle = leftAo;
  aoCtx.fillRect(0, 0, 96, 512);

  const rightAo = aoCtx.createLinearGradient(512, 0, 416, 0);
  rightAo.addColorStop(0, 'rgba(8, 5, 3, 0.50)');
  rightAo.addColorStop(0.5, 'rgba(8, 5, 3, 0.14)');
  rightAo.addColorStop(1, 'rgba(8, 5, 3, 0)');
  aoCtx.fillStyle = rightAo;
  aoCtx.fillRect(416, 0, 96, 512);

  const bayAoShadowMap = new THREE.CanvasTexture(aoCv);
  bayAoShadowMap.colorSpace = THREE.SRGBColorSpace;

  cachedWoodAssets = {
    woodMap,
    woodBump,
    woodRoughness,
    sideWoodMap,
    sideWoodBump,
    sideWoodRoughness,
    backMap,
    backBump,
    bayAoShadowMap
  };
  return cachedWoodAssets;
}

let cachedFloorAssets: {
  floorMap: THREE.CanvasTexture;
  floorBump: THREE.CanvasTexture;
  floorRoughness: THREE.CanvasTexture;
  floorAlphaMask: THREE.CanvasTexture;
  rectContactShadow: THREE.CanvasTexture;
  discContactShadow: THREE.CanvasTexture;
} | null = null;

export function getSharedFloorAssets() {
  if (cachedFloorAssets) return cachedFloorAssets;

  const tier = getGlobalActiveQualityTier();
  const size = tier === 'low' ? 512 : 1024;
  const colorCv = document.createElement('canvas');
  colorCv.width = size;
  colorCv.height = size;
  const ctx = colorCv.getContext('2d')!;

  const bumpCv = document.createElement('canvas');
  bumpCv.width = size;
  bumpCv.height = size;
  const bCtx = bumpCv.getContext('2d')!;
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  const roughCv = document.createElement('canvas');
  roughCv.width = size;
  roughCv.height = size;
  const rCtx = roughCv.getContext('2d')!;
  rCtx.fillStyle = '#8a8a8a';
  rCtx.fillRect(0, 0, size, size);

  // Base warm architectural wide-plank oak floor
  ctx.fillStyle = '#d4be9f';
  ctx.fillRect(0, 0, size, size);

  const plankRows = 8;
  const plankH = size / plankRows;

  for (let row = 0; row < plankRows; row++) {
    const y0 = row * plankH;
    const stagger = (row % 2 === 0 ? 0.18 : 0.62) * size;
    const joints = [0, stagger, size];

    for (let j = 0; j < joints.length - 1; j++) {
      const x0 = joints[j];
      const pw = joints[j + 1] - x0;
      // Subtle board-to-board tonal variation
      const toneShift = ((row * 3 + j * 5) % 7) - 3;
      const r = 212 + toneShift * 4;
      const g = 188 + toneShift * 4;
      const b = 158 + toneShift * 3;
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.fillRect(x0, y0, pw, plankH);

      // Horizontal wood grain fibers along each floorboard
      for (let f = 0; f < 55; f++) {
        const fy = y0 + Math.random() * plankH;
        const alpha = Math.random() * 0.14 + 0.03;
        const dark = Math.random() > 0.35;
        ctx.strokeStyle = dark
          ? `rgba(88, 60, 36, ${alpha})`
          : `rgba(252, 244, 232, ${alpha * 0.65})`;
        ctx.lineWidth = Math.random() * 1.8 + 0.5;
        ctx.beginPath();
        ctx.moveTo(x0, fy);
        ctx.bezierCurveTo(
          x0 + pw * 0.33,
          fy + (Math.random() - 0.5) * 6,
          x0 + pw * 0.66,
          fy + (Math.random() - 0.5) * 6,
          x0 + pw,
          fy
        );
        ctx.stroke();

        bCtx.strokeStyle = dark ? `rgba(42, 42, 42, ${alpha * 1.8})` : `rgba(205, 205, 205, ${alpha})`;
        bCtx.lineWidth = 1.1;
        bCtx.stroke();
      }

      // Vertical end-joint V-groove between boards
      if (j > 0) {
        ctx.fillStyle = 'rgba(58, 38, 22, 0.52)';
        ctx.fillRect(x0 - 1.2, y0, 2.4, plankH);
        bCtx.fillStyle = '#141414';
        bCtx.fillRect(x0 - 1.5, y0, 3, plankH);
        rCtx.fillStyle = '#c8c8c8';
        rCtx.fillRect(x0 - 1.5, y0, 3, plankH);
      }
    }

    // Horizontal plank seam V-groove + bevel highlight
    ctx.fillStyle = 'rgba(52, 34, 20, 0.58)';
    ctx.fillRect(0, y0, size, 2.4);
    ctx.fillStyle = 'rgba(255, 248, 236, 0.24)';
    ctx.fillRect(0, y0 + 2.4, size, 1.4);

    bCtx.fillStyle = '#101010';
    bCtx.fillRect(0, y0, size, 2.6);
    bCtx.fillStyle = '#c6c6c6';
    bCtx.fillRect(0, y0 + 2.6, size, 1.4);

    rCtx.fillStyle = '#d0d0d0';
    rCtx.fillRect(0, y0, size, 2.8);
  }

  const floorMap = new THREE.CanvasTexture(colorCv);
  floorMap.wrapS = THREE.RepeatWrapping;
  floorMap.wrapT = THREE.RepeatWrapping;
  floorMap.repeat.set(7, 5);
  floorMap.colorSpace = THREE.SRGBColorSpace;
  floorMap.anisotropy = 8;

  const floorBump = new THREE.CanvasTexture(bumpCv);
  floorBump.wrapS = THREE.RepeatWrapping;
  floorBump.wrapT = THREE.RepeatWrapping;
  floorBump.repeat.set(7, 5);

  const floorRoughness = new THREE.CanvasTexture(roughCv);
  floorRoughness.wrapS = THREE.RepeatWrapping;
  floorRoughness.wrapT = THREE.RepeatWrapping;
  floorRoughness.repeat.set(7, 5);

  // Smooth radial perimeter fade mask so the floor blends seamlessly into the room horizon with zero harsh cutoff line
  const maskCv = document.createElement('canvas');
  maskCv.width = 512;
  maskCv.height = 512;
  const mCtx = maskCv.getContext('2d')!;
  mCtx.fillStyle = '#000000';
  mCtx.fillRect(0, 0, 512, 512);
  const radGrad = mCtx.createRadialGradient(256, 268, 55, 256, 268, 252);
  radGrad.addColorStop(0, '#ffffff');
  radGrad.addColorStop(0.46, '#ffffff');
  radGrad.addColorStop(0.76, '#9c9c9c');
  radGrad.addColorStop(0.92, '#2e2e2e');
  radGrad.addColorStop(1, '#000000');
  mCtx.fillStyle = radGrad;
  mCtx.fillRect(0, 0, 512, 512);
  const floorAlphaMask = new THREE.CanvasTexture(maskCv);

  // Soft rectangular ambient-occlusion contact shadow underneath bookcase base
  const rectShadCv = document.createElement('canvas');
  rectShadCv.width = 256;
  rectShadCv.height = 128;
  const rsCtx = rectShadCv.getContext('2d')!;
  rsCtx.clearRect(0, 0, 256, 128);
  rsCtx.filter = 'blur(14px)';
  rsCtx.fillStyle = 'rgba(0, 0, 0, 0.85)';
  rsCtx.fillRect(26, 28, 204, 72);
  const rectContactShadow = new THREE.CanvasTexture(rectShadCv);

  // Soft circular contact shadow underneath cylindrical objects (like the silver wired trashcan!)
  const discCv = document.createElement('canvas');
  discCv.width = 128;
  discCv.height = 128;
  const dcCtx = discCv.getContext('2d')!;
  const dg = dcCtx.createRadialGradient(64, 64, 8, 64, 64, 60);
  dg.addColorStop(0, 'rgba(0, 0, 0, 0.62)');
  dg.addColorStop(0.55, 'rgba(0, 0, 0, 0.32)');
  dg.addColorStop(1, 'rgba(0, 0, 0, 0)');
  dcCtx.fillStyle = dg;
  dcCtx.fillRect(0, 0, 128, 128);
  const discContactShadow = new THREE.CanvasTexture(discCv);

  cachedFloorAssets = {
    floorMap,
    floorBump,
    floorRoughness,
    floorAlphaMask,
    rectContactShadow,
    discContactShadow
  };
  return cachedFloorAssets;
}

let cachedWireMeshAssets: {
  wireMap: THREE.CanvasTexture;
  wireAlpha: THREE.CanvasTexture;
  wireBump: THREE.CanvasTexture;
} | null = null;

// High-resolution diamond cross-hatched brushed silver wire mesh texture for the 3D wastebasket!
export function getSharedWireMeshAssets() {
  if (cachedWireMeshAssets) return cachedWireMeshAssets;

  const size = 512;
  const colorCv = document.createElement('canvas');
  colorCv.width = size;
  colorCv.height = size;
  const cCtx = colorCv.getContext('2d')!;
  cCtx.fillStyle = '#dfe5ed';
  cCtx.fillRect(0, 0, size, size);

  const alphaCv = document.createElement('canvas');
  alphaCv.width = size;
  alphaCv.height = size;
  const aCtx = alphaCv.getContext('2d')!;
  aCtx.fillStyle = '#000000';
  aCtx.fillRect(0, 0, size, size);

  const bumpCv = document.createElement('canvas');
  bumpCv.width = size;
  bumpCv.height = size;
  const bCtx = bumpCv.getContext('2d')!;
  bCtx.fillStyle = '#202020';
  bCtx.fillRect(0, 0, size, size);

  // Tileable diagonal diamond wire lattice (N lines per tile so wrapS/wrapT seamlessly join at edges!)
  const cells = 16;
  const step = size / cells;

  const strokeLattice = (
    target: CanvasRenderingContext2D,
    strokeA: string,
    strokeB: string,
    widthPx: number
  ) => {
    target.lineCap = 'square';
    target.lineWidth = widthPx;

    // +45 deg wires
    target.strokeStyle = strokeA;
    for (let k = -cells; k <= cells * 2; k++) {
      const xStart = k * step;
      target.beginPath();
      target.moveTo(xStart, 0);
      target.lineTo(xStart + size, size);
      target.stroke();
    }

    // -45 deg crossing wires
    target.strokeStyle = strokeB;
    for (let k = -cells; k <= cells * 2; k++) {
      const xStart = k * step;
      target.beginPath();
      target.moveTo(xStart, 0);
      target.lineTo(xStart - size, size);
      target.stroke();
    }
  };

  // Alpha cutout mask (crisp open diamond holes so the fallen book is clearly visible inside!)
  strokeLattice(aCtx, '#ffffff', '#ffffff', 5.2);

  // Metallic wire shading (over/under weave contrast)
  strokeLattice(cCtx, '#cfd6e0', '#eef3f8', 5.4);
  strokeLattice(cCtx, '#ffffff', '#d8e0ea', 2.0);

  // Cylindrical wire bump relief
  strokeLattice(bCtx, '#bababa', '#e8e8e8', 5.2);
  strokeLattice(bCtx, '#ffffff', '#ffffff', 2.0);

  const wireMap = new THREE.CanvasTexture(colorCv);
  wireMap.wrapS = THREE.RepeatWrapping;
  wireMap.wrapT = THREE.RepeatWrapping;
  wireMap.repeat.set(9, 4);
  wireMap.colorSpace = THREE.SRGBColorSpace;
  wireMap.anisotropy = 8;

  const wireAlpha = new THREE.CanvasTexture(alphaCv);
  wireAlpha.wrapS = THREE.RepeatWrapping;
  wireAlpha.wrapT = THREE.RepeatWrapping;
  wireAlpha.repeat.set(9, 4);
  wireAlpha.anisotropy = 8;

  const wireBump = new THREE.CanvasTexture(bumpCv);
  wireBump.wrapS = THREE.RepeatWrapping;
  wireBump.wrapT = THREE.RepeatWrapping;
  wireBump.repeat.set(9, 4);

  cachedWireMeshAssets = { wireMap, wireAlpha, wireBump };
  return cachedWireMeshAssets;
}

let cachedCrumpledPaperAssets: {
  paperMap: THREE.CanvasTexture;
  paperBump: THREE.CanvasTexture;
} | null = null;

// Crisp matte notebook / torn book-page texture with faint ruled lines, ink notes & crease shadows for 3D crumpled paper balls
export function getSharedCrumpledPaperAssets() {
  if (cachedCrumpledPaperAssets) return cachedCrumpledPaperAssets;

  const size = 256;
  const colorCv = document.createElement('canvas');
  colorCv.width = size;
  colorCv.height = size;
  const ctx = colorCv.getContext('2d')!;

  const bumpCv = document.createElement('canvas');
  bumpCv.width = size;
  bumpCv.height = size;
  const bCtx = bumpCv.getContext('2d')!;

  ctx.fillStyle = '#f2eadb';
  ctx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Faint ruled notebook / printed text lines so you recognize it as discarded written pages
  ctx.strokeStyle = 'rgba(110, 124, 138, 0.22)';
  ctx.lineWidth = 1.2;
  for (let y = 16; y < size; y += 18) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();

    // Little broken ink scribble strokes along some lines
    if (y % 36 === 16) {
      ctx.fillStyle = 'rgba(42, 36, 30, 0.30)';
      for (let x = 14; x < size - 24; x += 22) {
        const w = 8 + ((x * 7 + y) % 11);
        ctx.fillRect(x, y - 5, w, 2.0);
      }
    }
  }

  // Sharp criss-crossing paper fold crease lines in both color & bump
  for (let i = 0; i < 34; i++) {
    const x0 = Math.random() * size;
    const y0 = Math.random() * size;
    const ang = Math.random() * Math.PI * 2;
    const len = 50 + Math.random() * 130;
    const x1 = x0 + Math.cos(ang) * len;
    const y1 = y0 + Math.sin(ang) * len;

    ctx.strokeStyle = i % 2 === 0 ? 'rgba(92, 76, 56, 0.22)' : 'rgba(255, 253, 248, 0.45)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    bCtx.strokeStyle = i % 2 === 0 ? '#323232' : '#d8d8d8';
    bCtx.lineWidth = 2.2;
    bCtx.beginPath();
    bCtx.moveTo(x0, y0);
    bCtx.lineTo(x1, y1);
    bCtx.stroke();
  }

  const paperMap = new THREE.CanvasTexture(colorCv);
  paperMap.wrapS = THREE.RepeatWrapping;
  paperMap.wrapT = THREE.RepeatWrapping;
  paperMap.colorSpace = THREE.SRGBColorSpace;

  const paperBump = new THREE.CanvasTexture(bumpCv);
  paperBump.wrapS = THREE.RepeatWrapping;
  paperBump.wrapT = THREE.RepeatWrapping;

  cachedCrumpledPaperAssets = { paperMap, paperBump };
  return cachedCrumpledPaperAssets;
}

let cachedBokehTex: THREE.CanvasTexture | null = null;
export function getSharedBokehTexture(): THREE.CanvasTexture {
  if (cachedBokehTex) return cachedBokehTex;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0c0a09';
  ctx.fillRect(0, 0, 512, 512);

  for (let i = 0; i < 65; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const radius = Math.random() * 85 + 30;
    const orbGrad = ctx.createRadialGradient(x, y, radius * 0.02, x, y, radius);
    const alpha = Math.random() * 0.08 + 0.025;

    orbGrad.addColorStop(0, `rgba(235, 225, 210, ${alpha * 1.5})`);
    orbGrad.addColorStop(0.5, `rgba(140, 128, 110, ${alpha * 0.5})`);
    orbGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');

    ctx.fillStyle = orbGrad;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  cachedBokehTex = texture;
  return texture;
}

let cachedGlowTex: THREE.CanvasTexture | null = null;
export function getSharedLightPoolTexture(): THREE.CanvasTexture {
  if (cachedGlowTex) return cachedGlowTex;
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 256;
  const ctx = cv.getContext('2d')!;
  const grad = ctx.createRadialGradient(128, 128, 4, 128, 128, 126);
  grad.addColorStop(0, 'rgba(255, 243, 214, 0.55)');
  grad.addColorStop(0.35, 'rgba(255, 226, 176, 0.22)');
  grad.addColorStop(0.75, 'rgba(255, 210, 145, 0.05)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedGlowTex = tex;
  return tex;
}

// Procedural Studio / Warm Library IBL Environment Map for physically-based foil, wood & cover reflections
const envCache = new WeakMap<THREE.WebGLRenderer, THREE.Texture>();
export function getLibraryPMREMEnvironment(gl: THREE.WebGLRenderer): THREE.Texture {
  const existing = envCache.get(gl);
  if (existing) return existing;

  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 256;
  const ctx = cv.getContext('2d')!;

  // Warm library room sky-to-floor gradient
  const bg = ctx.createLinearGradient(0, 0, 0, 256);
  bg.addColorStop(0, '#3a3128');
  bg.addColorStop(0.45, '#261f1a');
  bg.addColorStop(0.55, '#1b1511');
  bg.addColorStop(1, '#120d0a');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 256);

  // Soft studio skylight & brass reading lamp specular softboxes
  const lights = [
    { x: 128, y: 52, rx: 75, ry: 28, c: 'rgba(255, 246, 228, 0.92)' },
    { x: 256, y: 44, rx: 95, ry: 32, c: 'rgba(255, 249, 236, 0.95)' },
    { x: 384, y: 52, rx: 75, ry: 28, c: 'rgba(255, 244, 222, 0.90)' },
    { x: 90, y: 118, rx: 55, ry: 45, c: 'rgba(255, 218, 165, 0.55)' },
    { x: 420, y: 118, rx: 55, ry: 45, c: 'rgba(240, 232, 220, 0.48)' }
  ];

  lights.forEach(({ x, y, rx, ry, c }) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, 2, 0, 0, rx);
    g.addColorStop(0, c);
    g.addColorStop(0.55, c.replace(/[\d.]+\)$/, '0.28)'));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });

  const equirect = new THREE.CanvasTexture(cv);
  equirect.mapping = THREE.EquirectangularReflectionMapping;
  equirect.colorSpace = THREE.SRGBColorSpace;

  const pmrem = new THREE.PMREMGenerator(gl);
  pmrem.compileEquirectangularShader();
  const renderTarget = pmrem.fromEquirectangular(equirect);

  equirect.dispose();
  pmrem.dispose();

  envCache.set(gl, renderTarget.texture);
  return renderTarget.texture;
}

// Per-book publisher spine textures WITH metallic foil stamping mask & embossing bump map!
export function createPublisherSpinePBR(
  title: string,
  author: string,
  baseColor: string,
  thickness: number,
  isHardcover: boolean,
  foilStyle: FoilStyle = 'auto'
): {
  map: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const tier = getGlobalActiveQualityTier();
  const scaleFactor = tier === 'low' ? 0.5 : tier === 'balanced' ? 0.68 : 1.0;
  const aniso = tier === 'low' ? 2 : tier === 'balanced' ? 4 : 16;
  const w = Math.max(220, Math.min(480, Math.round(thickness * 700)));
  const h = 1536;
  const physW = Math.max(96, Math.round(w * scaleFactor));
  const physH = Math.max(384, Math.round(h * scaleFactor));

  const canvas = document.createElement('canvas');
  canvas.width = physW;
  canvas.height = physH;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(physW / w, physH / h);

  const foilMask = document.createElement('canvas');
  foilMask.width = physW;
  foilMask.height = physH;
  const mCtx = foilMask.getContext('2d')!;
  mCtx.scale(physW / w, physH / h);
  mCtx.fillStyle = '#050505';
  mCtx.fillRect(0, 0, w, h);

  const bumpCv = document.createElement('canvas');
  bumpCv.width = physW;
  bumpCv.height = physH;
  const bCtx = bumpCv.getContext('2d')!;
  bCtx.scale(physW / w, physH / h);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, w, h);

  // Base binding color
  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, w, h);

  // Subtle cylindrical spine shading & hinge crease grooves
  const curveGrad = ctx.createLinearGradient(0, 0, w, 0);
  curveGrad.addColorStop(0, 'rgba(0, 0, 0, 0.42)');
  curveGrad.addColorStop(0.09, 'rgba(0, 0, 0, 0.14)');
  curveGrad.addColorStop(0.18, 'rgba(255, 255, 255, 0.10)');
  curveGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.03)');
  curveGrad.addColorStop(0.82, 'rgba(255, 255, 255, 0.08)');
  curveGrad.addColorStop(0.91, 'rgba(0, 0, 0, 0.16)');
  curveGrad.addColorStop(1, 'rgba(0, 0, 0, 0.46)');
  ctx.fillStyle = curveGrad;
  ctx.fillRect(0, 0, w, h);

  // Fine cloth/paper grain across spine
  for (let y = 0; y < h; y += 4) {
    ctx.fillStyle = y % 8 === 0 ? 'rgba(0, 0, 0, 0.035)' : 'rgba(255, 255, 255, 0.025)';
    ctx.fillRect(0, y, w, 1);
    bCtx.fillStyle = y % 8 === 0 ? '#777777' : '#898989';
    bCtx.fillRect(0, y, w, 1);
  }

  // Raised bookbinder spine hubs / ribs on hardcovers
  if (isHardcover) {
    const ribPositions = [138, 345, h - 345, h - 138];
    ribPositions.forEach((ry) => {
      const ribGrad = ctx.createLinearGradient(0, ry - 10, 0, ry + 10);
      ribGrad.addColorStop(0, 'rgba(255,255,255,0.16)');
      ribGrad.addColorStop(0.45, 'rgba(255,255,255,0.05)');
      ribGrad.addColorStop(1, 'rgba(0,0,0,0.34)');
      ctx.fillStyle = ribGrad;
      ctx.fillRect(6, ry - 9, w - 12, 18);

      const bumpRib = bCtx.createLinearGradient(0, ry - 10, 0, ry + 10);
      bumpRib.addColorStop(0, '#808080');
      bumpRib.addColorStop(0.5, '#e8e8e8');
      bumpRib.addColorStop(1, '#585858');
      bCtx.fillStyle = bumpRib;
      bCtx.fillRect(6, ry - 9, w - 12, 18);
    });
  }

  const foil = getFoilColors(baseColor, foilStyle);

  // Stamped decorative border
  ctx.strokeStyle = foil.border;
  ctx.lineWidth = 2.8;
  ctx.strokeRect(14, 32, w - 28, h - 64);

  if (foil.isMetallic) {
    mCtx.strokeStyle = '#d4d4d4';
    mCtx.lineWidth = 3.0;
    mCtx.strokeRect(14, 32, w - 28, h - 64);
  }
  // Debossed foil impression in bumpMap
  bCtx.strokeStyle = '#4a4a4a';
  bCtx.lineWidth = 3.0;
  bCtx.strokeRect(14, 32, w - 28, h - 64);

  // Top & bottom crown bands
  ctx.fillStyle = foil.border;
  ctx.fillRect(14, 50, w - 28, 4);
  ctx.fillRect(14, h - 54, w - 28, 4);
  if (foil.isMetallic) {
    mCtx.fillStyle = '#e5e5e5';
    mCtx.fillRect(14, 50, w - 28, 4);
    mCtx.fillRect(14, h - 54, w - 28, 4);
  }

  const cleanTitle = title.replace(/\s*\([^)]*\)/g, '').split(':')[0].trim();
  const titleSize = Math.max(24, Math.min(44, Math.round(w * 0.168)));
  const authorSize = Math.max(17, Math.round(titleSize * 0.70));
  const displayTitle = (cleanTitle.length > 28 ? cleanTitle.slice(0, 26) + '…' : cleanTitle).toUpperCase();
  const displayAuthor = author.length > 22 ? author.slice(0, 20) + '…' : author;

  // Draw text on color, metallic mask, and deboss bump
  const drawRotatedText = (
    targetCtx: CanvasRenderingContext2D,
    titleFill: string,
    authorFill: string,
    withShadow: boolean
  ) => {
    targetCtx.save();
    targetCtx.translate(w / 2, h / 2);
    targetCtx.rotate(Math.PI / 2);
    targetCtx.textAlign = 'center';
    targetCtx.textBaseline = 'middle';

    if (withShadow) {
      targetCtx.shadowColor = foil.shadow;
      targetCtx.shadowBlur = 4;
      targetCtx.shadowOffsetX = 1.5;
      targetCtx.shadowOffsetY = 1.5;
    }

    targetCtx.fillStyle = titleFill;
    targetCtx.font = `700 ${titleSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
    targetCtx.fillText(displayTitle, -82, 0);

    targetCtx.fillStyle = authorFill;
    targetCtx.font = `500 ${authorSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
    targetCtx.fillText(displayAuthor, 382, 0);
    targetCtx.restore();
  };

  drawRotatedText(ctx, foil.text, foil.mutedText, true);
  if (foil.isMetallic) {
    drawRotatedText(mCtx, '#ffffff', '#d8d8d8', false);
  }
  drawRotatedText(bCtx, '#484848', '#585858', false);

  // Publisher emblem colophon at foot of spine
  const markW = Math.min(32, w * 0.34);
  const markX = (w - markW) / 2;
  const markY = h - markW - 48;
  ctx.strokeStyle = foil.border;
  ctx.lineWidth = 1.6;
  ctx.strokeRect(markX, markY, markW, markW);

  ctx.fillStyle = foil.text;
  ctx.font = 'bold 12px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(cleanTitle.charAt(0) || '★', markX + markW / 2, markY + markW / 2);

  if (foil.isMetallic) {
    mCtx.strokeStyle = '#e5e5e5';
    mCtx.lineWidth = 1.8;
    mCtx.strokeRect(markX, markY, markW, markW);
    mCtx.fillStyle = '#ffffff';
    mCtx.font = 'bold 12px Georgia, serif';
    mCtx.textAlign = 'center';
    mCtx.textBaseline = 'middle';
    mCtx.fillText(cleanTitle.charAt(0) || '★', markX + markW / 2, markY + markW / 2);
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = aniso;

  const metalnessMap = new THREE.CanvasTexture(foilMask);
  const bumpMap = new THREE.CanvasTexture(bumpCv);

  return { map, metalnessMap, bumpMap };
}

export function createPublisherFrontCoverTexture(
  title: string,
  author: string,
  baseColor: string,
  foilStyle: FoilStyle = 'auto'
): THREE.CanvasTexture {
  const tier = getGlobalActiveQualityTier();
  const scaleFactor = tier === 'low' ? 0.62 : tier === 'balanced' ? 0.8 : 1.0;
  const aniso = tier === 'low' ? 2 : tier === 'balanced' ? 4 : 16;
  const logicalW = 640;
  const logicalH = 920;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(logicalW * scaleFactor);
  canvas.height = Math.round(logicalH * scaleFactor);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(canvas.width / logicalW, canvas.height / logicalH);

  ctx.fillStyle = baseColor || '#3d3028';
  ctx.fillRect(0, 0, logicalW, logicalH);

  const shade = ctx.createLinearGradient(0, 0, logicalW, logicalH);
  shade.addColorStop(0, 'rgba(255, 255, 255, 0.08)');
  shade.addColorStop(0.5, 'rgba(0, 0, 0, 0.06)');
  shade.addColorStop(1, 'rgba(0, 0, 0, 0.32)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, logicalW, logicalH);

  // Spine hinge groove on left of front cover
  const hinge = ctx.createLinearGradient(0, 0, 42, 0);
  hinge.addColorStop(0, 'rgba(0, 0, 0, 0.36)');
  hinge.addColorStop(0.55, 'rgba(0, 0, 0, 0.14)');
  hinge.addColorStop(0.75, 'rgba(255, 255, 255, 0.08)');
  hinge.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = hinge;
  ctx.fillRect(0, 0, 42, logicalH);

  const foil = getFoilColors(baseColor, foilStyle);
  ctx.strokeStyle = foil.border;
  ctx.lineWidth = 3;
  ctx.strokeRect(38, 38, logicalW - 76, logicalH - 76);
  ctx.lineWidth = 1.2;
  ctx.strokeRect(50, 50, logicalW - 100, logicalH - 100);

  const cleanTitle = (title || 'Untitled').replace(/\s*\([^)]*\)/g, '').split(':')[0].trim();
  const words = cleanTitle.toUpperCase().split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  ctx.font = '700 44px "Plus Jakarta Sans", system-ui, sans-serif';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > logicalW - 160 && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);

  ctx.fillStyle = foil.text;
  ctx.textAlign = 'center';
  let ty = 260;
  for (const ln of lines.slice(0, 4)) {
    ctx.fillText(ln, logicalW / 2, ty);
    ty += 58;
  }

  ctx.strokeStyle = foil.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(logicalW / 2 - 70, ty + 14);
  ctx.lineTo(logicalW / 2 + 70, ty + 14);
  ctx.stroke();

  ctx.fillStyle = foil.mutedText;
  ctx.font = '600 24px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText((author || '').slice(0, 32), logicalW / 2, logicalH - 115);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = aniso;
  return texture;
}

export function createPublisherBackCoverTexture(
  title: string,
  author: string,
  blurb: string,
  isbn: string,
  baseColor: string,
  foilStyle: FoilStyle = 'auto'
): THREE.CanvasTexture {
  const tier = getGlobalActiveQualityTier();
  const scaleFactor = tier === 'low' ? 0.62 : tier === 'balanced' ? 0.8 : 1.0;
  const aniso = tier === 'low' ? 2 : tier === 'balanced' ? 4 : 16;
  const logicalW = 640;
  const logicalH = 896;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(logicalW * scaleFactor);
  canvas.height = Math.round(logicalH * scaleFactor);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(canvas.width / logicalW, canvas.height / logicalH);

  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, logicalW, logicalH);

  const vignette = ctx.createLinearGradient(0, 0, 0, logicalH);
  vignette.addColorStop(0, 'rgba(255, 255, 255, 0.06)');
  vignette.addColorStop(0.5, 'rgba(0, 0, 0, 0.14)');
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.42)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, logicalW, logicalH);

  const foil = getFoilColors(baseColor, foilStyle);
  const cleanTitle = title.replace(/\s*\([^)]*\)/g, '').split(':')[0].trim();

  ctx.strokeStyle = foil.border;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(26, 26, logicalW - 52, logicalH - 52);

  ctx.fillStyle = foil.text;
  ctx.font = '700 24px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(cleanTitle.length > 30 ? cleanTitle.slice(0, 28) + '…' : cleanTitle, 48, 76);

  ctx.fillStyle = foil.mutedText;
  ctx.font = '500 17px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(author, 48, 106);

  ctx.strokeStyle = foil.border;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(48, 126);
  ctx.lineTo(logicalW - 48, 126);
  ctx.stroke();

  ctx.fillStyle = foil.text;
  ctx.font = '400 17px "Plus Jakarta Sans", system-ui, sans-serif';
  const words = (blurb || 'No publisher synopsis recorded.').replace(/<[^>]+>/g, '').split(/\s+/);
  let line = '';
  let y = 166;
  let count = 0;

  for (let n = 0; n < words.length; n++) {
    const testLine = line + words[n] + ' ';
    const metrics = ctx.measureText(testLine);
    if (metrics.width > logicalW - 96 && n > 0) {
      ctx.fillText(line.trim(), 48, y);
      line = words[n] + ' ';
      y += 28;
      count++;
      if (count >= 15) {
        ctx.fillText(line.trim() + '…', 48, y);
        break;
      }
    } else {
      line = testLine;
    }
  }
  if (count < 15) ctx.fillText(line.trim(), 48, y);

  // Crisp realistic ISBN barcode block
  const bWidth = 210;
  const bHeight = 98;
  const bX = logicalW - bWidth - 48;
  const bY = logicalH - bHeight - 48;

  ctx.fillStyle = '#faf8f2';
  ctx.fillRect(bX, bY, bWidth, bHeight);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 10px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`ISBN ${isbn || '978-0000000000'}`, bX + bWidth / 2, bY + 17);

  for (let i = 16; i < bWidth - 16; i += 3.5) {
    if ((Math.round(i) * 31) % 5 !== 0) {
      const barW = ((Math.round(i) * 17) % 3 === 0) ? 2.4 : 1.3;
      ctx.fillRect(bX + i, bY + 26, barW, 58);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = aniso;
  return texture;
}

export function getOrCreateCachedBackCoverTexture(
  title: string,
  author: string,
  blurb: string,
  isbn: string,
  baseColor: string,
  foilStyle: FoilStyle = 'auto'
): THREE.CanvasTexture {
  const tier = getGlobalActiveQualityTier();
  const key = `${tier}::${title}::${author}::${isbn}::${baseColor}::${foilStyle}::${blurb}`;
  const existing = persistentBackCoverTexCache.get(key);
  if (existing) return existing;
  const created = createPublisherBackCoverTexture(title, author, blurb, isbn, baseColor, foilStyle);
  if (persistentBackCoverTexCache.size > 160) {
    const oldestKey = persistentBackCoverTexCache.keys().next().value;
    if (oldestKey) {
      persistentBackCoverTexCache.get(oldestKey)?.dispose();
      persistentBackCoverTexCache.delete(oldestKey);
    }
  }
  persistentBackCoverTexCache.set(key, created);
  return created;
}

// High-resolution (1200x1680) crisp ink open-book page texture with 16x anisotropy for sharp 3D legibility!
export function createOpenPageTexture(
  side: 'left' | 'right',
  bookTitle: string,
  bookAuthor: string,
  entry?: BookPageEntry
): THREE.CanvasTexture {
  const tier = getGlobalActiveQualityTier();
  const scaleFactor = tier === 'low' ? 0.65 : tier === 'balanced' ? 0.82 : 1.0;
  const aniso = tier === 'low' ? 2 : tier === 'balanced' ? 4 : 16;
  const W = 1200;
  const H = 1680;
  const cv = document.createElement('canvas');
  cv.width = Math.round(W * scaleFactor);
  cv.height = Math.round(H * scaleFactor);
  const ctx = cv.getContext('2d')!;
  ctx.scale(cv.width / W, cv.height / H);

  // Warm low-glare rag paper tone (prevents white blowout under ACES tone mapping)
  ctx.fillStyle = '#efe6d4';
  ctx.fillRect(0, 0, W, H);

  // Subtle spine gutter shadow on inner edge
  const gutter =
    side === 'left'
      ? ctx.createLinearGradient(W - 170, 0, W, 0)
      : ctx.createLinearGradient(170, 0, 0, 0);
  gutter.addColorStop(0, 'rgba(55, 40, 22, 0)');
  gutter.addColorStop(0.72, 'rgba(48, 34, 18, 0.08)');
  gutter.addColorStop(1, 'rgba(30, 20, 10, 0.24)');
  ctx.fillStyle = gutter;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(115, 95, 68, 0.22)';
  ctx.lineWidth = 3;
  ctx.strokeRect(2, 2, W - 4, H - 4);

  // Crisp running header
  ctx.fillStyle = '#4e4234';
  ctx.font = '700 24px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  const headerText =
    side === 'left'
      ? bookAuthor.toUpperCase()
      : bookTitle.replace(/\s*\([^)]*\)/g, '').split(':')[0].trim().toUpperCase();
  ctx.fillText(headerText.slice(0, 34), W / 2, 104);

  ctx.strokeStyle = 'rgba(90, 75, 55, 0.26)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(116, 134);
  ctx.lineTo(W - 116, 134);
  ctx.stroke();

  if (!entry) {
    if (side === 'left') {
      ctx.fillStyle = '#14100c';
      ctx.font = '700 50px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      const shortTitle = bookTitle.split(':')[0].trim();
      ctx.fillText(shortTitle.slice(0, 22), W / 2, 665);
      if (shortTitle.length > 22) {
        ctx.fillText(shortTitle.slice(22, 44), W / 2, 735);
      }

      ctx.fillStyle = '#3e3328';
      ctx.font = '600 34px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText(bookAuthor.slice(0, 28), W / 2, 825);

      ctx.strokeStyle = 'rgba(90, 72, 48, 0.42)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(W / 2 - 120, 900);
      ctx.lineTo(W / 2 + 120, 900);
      ctx.stroke();
    } else {
      ctx.fillStyle = '#4e4234';
      ctx.font = '600 33px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No saved pages yet', W / 2, 785);
      ctx.fillStyle = '#6e5f4d';
      ctx.font = '500 28px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText('Use Scan Page or Quote below', W / 2, 845);
    }
  } else {
    let y = 232;
    if (entry.chapterTitle) {
      ctx.fillStyle = '#110d0a';
      ctx.font = '700 35px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(entry.chapterTitle.toUpperCase().slice(0, 32), W / 2, y);
      y += 74;
    }

    ctx.textAlign = 'left';
    const blocks = entry.blocks?.length
      ? entry.blocks
      : [{ id: 'fallback', type: 'paragraph' as const, text: entry.rawText, indent: true }];

    for (const blk of blocks) {
      if (y > 1480) break;
      if (blk.type === 'divider') {
        ctx.fillStyle = '#4e4234';
        ctx.textAlign = 'center';
        ctx.font = '700 30px "Plus Jakarta Sans", system-ui, sans-serif';
        ctx.fillText('•   •   •', W / 2, y + 14);
        ctx.textAlign = 'left';
        y += 62;
        continue;
      }
      if (blk.type === 'chapter') {
        ctx.fillStyle = '#110d0a';
        ctx.textAlign = 'center';
        ctx.font = '700 34px "Plus Jakarta Sans", system-ui, sans-serif';
        ctx.fillText(blk.text.slice(0, 34), W / 2, y + 10);
        ctx.textAlign = 'left';
        y += 68;
        continue;
      }

      const isQuote = blk.type === 'blockquote' || blk.type === 'verse';
      const marginX = isQuote ? 164 : 118;
      const maxW = isQuote ? W - 310 : W - 236;
      const firstIndent = blk.indent && !isQuote ? 52 : 0;

      // Medium-weight deep carbon ink for crisp 3D page legibility
      ctx.font = isQuote
        ? 'italic 500 34px "Plus Jakarta Sans", system-ui, sans-serif'
        : '500 35px "Plus Jakarta Sans", system-ui, sans-serif';
      const words = blk.text.split(/\s+/);
      let line = '';
      let isFirstLine = true;

      for (let i = 0; i < words.length; i++) {
        const avail = maxW - (isFirstLine ? firstIndent : 0);
        const test = line + words[i] + ' ';
        if (ctx.measureText(test).width > avail && line) {
          const drawX = marginX + (isFirstLine ? firstIndent : 0);
          ctx.fillStyle = '#110d0a';
          ctx.fillText(line.trim(), drawX, y);
          line = words[i] + ' ';
          y += 54;
          isFirstLine = false;
          if (y > 1490) break;
        } else {
          line = test;
        }
      }
      if (line.trim() && y <= 1490) {
        const drawX = marginX + (isFirstLine ? firstIndent : 0);
        ctx.fillStyle = '#110d0a';
        ctx.fillText(line.trim(), drawX, y);
        y += 66;
      }
    }

    if (entry.pageNumber) {
      ctx.fillStyle = '#4e4234';
      ctx.font = '700 26px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`p. ${entry.pageNumber}`, W / 2, 1585);
    }
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}
