import * as THREE from 'three';
import { db, type SavedBook, type FoilStyle } from '../db';

export const BOOKS_PER_SHELF = 36;
export const SHELF_HEIGHT_GAP = 3.3;
export const SHELF_DEPTH = 2.4;
export const SHELF_THICKNESS = 0.22;
export const SHELF_WIDTH = 13.2;
export const BOOK_GAP = 0.03;
export const DEFINITIVE_SHELF_Z = 14.2 * 0.7; // 9.94 minimum intimate close-up distance

export interface AdaptiveShelfFraming {
  camX: number;
  camY: number;
  camZ: number;
  lookX: number;
  lookY: number;
}

export function computeAdaptiveShelfFraming(
  books: SavedBook[],
  bookShelfPositions: Map<number, { x: number; row: number }>,
  totalShelves: number,
  viewportAspect: number,
  bookendRightSpan = 0.36
): AdaptiveShelfFraming {
  if (books.length === 0) {
    return { camX: 0, camY: 0.15, camZ: DEFINITIVE_SHELF_Z, lookX: 0, lookY: 0 };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const rowMaxX = new Map<number, number>();
  const rowsWithBooks = new Set<number>();
  let matched = 0;

  for (const b of books) {
    if (b.id === undefined) continue;
    const p = bookShelfPositions.get(b.id);
    if (!p) continue;
    const dim = getBookDimensions(b);
    const sTopY = (p.row - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 + SHELF_THICKNESS / 2;
    const leftEdge = p.x - dim.thickness / 2;
    const rightEdge = p.x + dim.thickness / 2;

    minX = Math.min(minX, leftEdge);
    maxX = Math.max(maxX, rightEdge);
    minY = Math.min(minY, sTopY - 0.12);
    maxY = Math.max(maxY, sTopY + dim.height + 0.16);
    rowsWithBooks.add(p.row);
    rowMaxX.set(p.row, Math.max(rowMaxX.get(p.row) ?? -Infinity, rightEdge));
    matched++;
  }

  if (matched === 0) {
    return { camX: 0, camY: 0.15, camZ: DEFINITIVE_SHELF_Z, lookX: 0, lookY: 0 };
  }

  // Include room for the sculpted brass or festive bronze Christmas tree bookend sitting to the right of populated rows
  for (const rRight of rowMaxX.values()) {
    maxX = Math.max(maxX, Math.min(SHELF_WIDTH / 2 - 0.05, rRight + bookendRightSpan));
  }

  const safeAspect = Math.max(0.32, viewportAspect || 1);
  const tanHalfV = Math.tan((22.5 * Math.PI) / 180); // 45° vertical FOV
  const tanHalfH = tanHalfV * safeAspect;

  const centerX = THREE.MathUtils.clamp((minX + maxX) * 0.5, -2.4, 2.4);
  const halfSpanX = (maxX - minX) * 0.5 + 0.50;
  const halfSpanY = (maxY - minY) * 0.5 + 0.52;

  const zBookFront = 0.92;
  const zForWidth = zBookFront + halfSpanX / Math.max(0.14, tanHalfH * 0.92);
  const zForHeight = zBookFront + halfSpanY / (tanHalfV * 0.72);

  const camZ = THREE.MathUtils.clamp(
    Math.max(DEFINITIVE_SHELF_Z, zForWidth, zForHeight),
    DEFINITIVE_SHELF_Z,
    43.0
  );

  const midRow = Math.floor(totalShelves / 2);
  const onlyMiddleRow = rowsWithBooks.size === 1 && rowsWithBooks.has(midRow);
  const lookY = onlyMiddleRow
    ? 0.0
    : THREE.MathUtils.clamp((minY + maxY) * 0.5 - 0.08, -5.0, 5.0);

  const blendCenter = camZ > DEFINITIVE_SHELF_Z + 0.25 ? centerX * 0.65 : 0;

  return {
    camX: blendCenter,
    camY: lookY + 0.15,
    camZ,
    lookX: blendCenter,
    lookY
  };
}

export function getBookcaseFloorY(shelfCount: number): number {
  return -((shelfCount - 1) / 2) * SHELF_HEIGHT_GAP - 1.67;
}

export interface ResolvedBookData {
  title: string;
  author: string;
  isbn: string;
  coverUrl: string;
  blurb: string;
  pageCount?: number;
  format?: string;
  customHeight?: number;
  customDepth?: number;
  customThickness?: number;
}

export interface BookDimensions {
  thickness: number;
  height: number;
  depth: number;
  pageHeight: number;
  isHardcover: boolean;
  overhangY: number;
}

export function getFoilColors(hex: string, foilStyle: FoilStyle = 'auto') {
  const c = new THREE.Color(hex || '#3d3028');
  const lum = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;

  if (foilStyle === 'gold') {
    return {
      text: '#f3d999',
      mutedText: 'rgba(243, 217, 153, 0.82)',
      border: 'rgba(235, 196, 108, 0.65)',
      shadow: 'rgba(0, 0, 0, 0.88)',
      isMetallic: true
    };
  }
  if (foilStyle === 'silver') {
    return {
      text: '#eef2f6',
      mutedText: 'rgba(238, 242, 246, 0.82)',
      border: 'rgba(215, 224, 234, 0.6)',
      shadow: 'rgba(0, 0, 0, 0.85)',
      isMetallic: true
    };
  }
  if (foilStyle === 'ink') {
    const darkInk = lum > 0.45;
    return darkInk
      ? {
          text: '#1c1917',
          mutedText: 'rgba(28, 25, 23, 0.76)',
          border: 'rgba(28, 25, 23, 0.34)',
          shadow: 'rgba(255, 255, 255, 0.35)',
          isMetallic: false
        }
      : {
          text: '#faf6ee',
          mutedText: 'rgba(250, 246, 238, 0.78)',
          border: 'rgba(250, 246, 238, 0.34)',
          shadow: 'rgba(0, 0, 0, 0.75)',
          isMetallic: false
        };
  }

  if (lum < 0.34) {
    return {
      text: '#edd7a1',
      mutedText: 'rgba(237, 215, 161, 0.80)',
      border: 'rgba(225, 188, 114, 0.55)',
      shadow: 'rgba(0, 0, 0, 0.9)',
      isMetallic: true
    };
  } else if (lum < 0.68) {
    return {
      text: '#fffdf7',
      mutedText: 'rgba(255, 253, 247, 0.82)',
      border: 'rgba(255, 253, 247, 0.42)',
      shadow: 'rgba(0, 0, 0, 0.72)',
      isMetallic: true
    };
  } else {
    return {
      text: '#1c1917',
      mutedText: 'rgba(28, 25, 23, 0.75)',
      border: 'rgba(28, 25, 23, 0.32)',
      shadow: 'rgba(255, 255, 255, 0.4)',
      isMetallic: false
    };
  }
}

export function getIsbnVariants(isbn: string): string[] {
  const clean = isbn.replace(/[^0-9X]/gi, '').toUpperCase();
  if (!clean) return [];
  const variants = [clean];

  if (clean.length === 13 && clean.startsWith('978')) {
    const core = clean.slice(3, 12);
    let sum = 0;
    for (let i = 0; i < 9; i++) {
      sum += (10 - i) * parseInt(core[i], 10);
    }
    const rem = (11 - (sum % 11)) % 11;
    const check = rem === 10 ? 'X' : String(rem);
    variants.push(core + check);
  } else if (clean.length === 10) {
    const core = '978' + clean.slice(0, 9);
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      sum += parseInt(core[i], 10) * (i % 2 === 0 ? 1 : 3);
    }
    const check = (10 - (sum % 10)) % 10;
    variants.push(core + String(check));
  }
  return [...new Set(variants)];
}

export function isValidBookBarcode(raw: string): string | null {
  const digits = raw.replace(/[^0-9X]/gi, '').toUpperCase();
  // Standard EAN-13 Bookland ISBN (978 or 979)
  if (digits.length === 13 && (digits.startsWith('978') || digits.startsWith('979'))) {
    return digits;
  }
  // EAN-13 + 5-digit price add-on concatenated
  if (digits.length === 18 && (digits.startsWith('978') || digits.startsWith('979'))) {
    return digits.slice(0, 13);
  }
  // ISBN-10
  if (digits.length === 10 && /^[0-9]{9}[0-9X]$/.test(digits)) {
    return digits;
  }
  // 12-digit UPC-A on older mass-market paperbacks
  if (digits.length === 12 && /^[0-9]{12}$/.test(digits)) {
    return digits;
  }
  return null;
}

export function parseDimensionUnit(str?: string): number | null {
  if (!str) return null;
  const match = str.toLowerCase().match(/([\d.]+)\s*(cm|mm|in|inches|inch)?/);
  if (!match) return null;
  const val = parseFloat(match[1]);
  const unit = match[2] || 'cm';
  if (unit.startsWith('in')) return val * 2.54;
  if (unit === 'mm') return val / 10;
  return val;
}

export function parseThreePartDimensions(dimStr?: string) {
  if (!dimStr) return null;
  const isInch = dimStr.toLowerCase().includes('in');
  const nums = dimStr.match(/[\d.]+/g)?.map(Number);
  if (!nums || nums.length < 2) return null;
  const factor = isInch ? 2.54 : 1.0;

  if (nums.length >= 3) {
    return {
      heightCm: Math.max(nums[0], nums[1]) * factor,
      depthCm: Math.min(nums[0], nums[1]) * factor,
      thicknessCm: nums[2] * factor,
    };
  } else if (nums.length === 2) {
    return {
      heightCm: Math.max(nums[0], nums[1]) * factor,
      depthCm: Math.min(nums[0], nums[1]) * factor,
      thicknessCm: null,
    };
  }
  return null;
}

export function getBookDimensions(book: SavedBook): BookDimensions {
  const fmt = (book.format || '').toLowerCase();
  const isHardcover =
    fmt.includes('hard') ||
    fmt.includes('bound') ||
    fmt.includes('cloth') ||
    fmt.includes('leather') ||
    fmt.includes('tapa dura') ||
    fmt.includes('cartoné') ||
    fmt.includes('cartone');
  const overhangY = isHardcover ? 0.065 : 0;

  if (book.customHeight && book.customThickness && book.customDepth) {
    const baseH = book.customHeight;
    return {
      thickness: book.customThickness,
      height: baseH + overhangY * 2,
      depth: book.customDepth,
      pageHeight: baseH,
      isHardcover,
      overhangY
    };
  }

  const pages = Math.max(book.pageCount || 300, 16);

  const thickness = book.customThickness ?? Math.min(
    Math.max((pages * 0.00058) + (isHardcover ? 0.08 : 0.032), 0.13),
    0.95
  );

  let baseHeight = book.customHeight ?? 2.12;
  if (!book.customHeight) {
    if (pages > 850) baseHeight = 2.45;
    else if (pages > 550) baseHeight = 2.32;
    else if (pages < 200) baseHeight = 1.95;
    else if (pages < 350) baseHeight = 2.08;
  }

  const outerHeight = baseHeight + overhangY * 2;
  const depth = book.customDepth ?? (1.48 + thickness * 0.08);

  return {
    thickness,
    height: outerHeight,
    depth,
    pageHeight: baseHeight,
    isHardcover,
    overhangY
  };
}

// Memory-cached rich cover color & local compressed cover bitmap cache (0ms Cover Table & immune to spine-update reloads!)
const coverColorCache = new Map<string, string>();
const inflightColorPromises = new Map<string, Promise<string>>();
const coverDataUrlCache = new Map<string, string>();
const inflightCoverCachePromises = new Map<string, Promise<string | null>>();
const invalidCoverUrls = new Set<string>();
const prewarmedImageElements = new Map<string, HTMLImageElement>();

export function upgradeBookCoverUrl(rawUrl?: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('data:')) return rawUrl;
  let u = rawUrl.trim().replace(/^http:\/\//i, 'https://');

  if (u.includes('books.google.') || u.includes('googleapis.com')) {
    u = u.replace(/&edge=curl/gi, '').replace(/\?edge=curl&/gi, '?');
    if (/[?&]zoom=[15]\b/.test(u)) {
      u = u.replace(/([?&]zoom=)[15]\b/, '$12');
    }
  } else if (u.includes('covers.openlibrary.org')) {
    u = u.replace(/-[SM]\.jpg(\?.*)?$/i, '-L.jpg$1');
  } else if (u.includes('mzstatic.com')) {
    u = u.replace(/\/\d+x\d+bb\.(jpg|webp|png)$/i, '/900x900bb.$1');
  }
  return u;
}

export function isKnownInvalidCoverUrl(url?: string): boolean {
  return Boolean(url && invalidCoverUrls.has(url));
}

export function getInstantCoverSrc(book: Pick<SavedBook, 'coverDataUrl' | 'coverUrl'>): string {
  if (book.coverDataUrl) return book.coverDataUrl;
  if (!book.coverUrl || invalidCoverUrls.has(book.coverUrl)) return '';
  const upgraded = upgradeBookCoverUrl(book.coverUrl);
  return coverDataUrlCache.get(upgraded) || coverDataUrlCache.get(book.coverUrl) || upgraded;
}

export async function cacheBookCoverLocally(
  rawCoverUrl: string,
  bookId?: number
): Promise<string | null> {
  const coverUrl = upgradeBookCoverUrl(rawCoverUrl);
  if (!coverUrl || invalidCoverUrls.has(coverUrl)) return null;
  if (coverUrl.startsWith('data:')) return coverUrl;
  if (coverDataUrlCache.has(coverUrl)) {
    const hit = coverDataUrlCache.get(coverUrl)!;
    if (bookId !== undefined) {
      db.books.update(bookId, { coverDataUrl: hit }).catch(() => {});
    }
    return hit;
  }
  if (inflightCoverCachePromises.has(coverUrl)) {
    return inflightCoverCachePromises.get(coverUrl)!;
  }

  const promise = new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.onload = () => {
      const nw = img.naturalWidth || img.width;
      const nh = img.naturalHeight || img.height;
      // OpenLibrary returns a 1x1 blank pixel when an ISBN has no cover; reject it so covers never turn blank/white!
      if (nw <= 3 || nh <= 3) {
        invalidCoverUrls.add(coverUrl);
        if (bookId !== undefined && coverUrl === rawCoverUrl) {
          db.books.update(bookId, { coverUrl: '', coverDataUrl: undefined }).catch(() => {});
        }
        resolve(null);
        return;
      }

      try {
        const maxW = 720;
        const maxH = 1080;
        const scale = Math.min(1, maxW / nw, maxH / nh);
        const cw = Math.max(40, Math.round(nw * scale));
        const ch = Math.max(60, Math.round(nh * scale));
        const cv = document.createElement('canvas');
        cv.width = cw;
        cv.height = ch;
        const ctx = cv.getContext('2d');
        if (ctx) {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, cw, ch);
          const dataUrl = cv.toDataURL('image/jpeg', 0.92);
          coverDataUrlCache.set(coverUrl, dataUrl);
          if (rawCoverUrl) coverDataUrlCache.set(rawCoverUrl, dataUrl);
          if (bookId !== undefined) {
            db.books.update(bookId, { coverUrl, coverDataUrl: dataUrl }).catch(() => {});
          }
          resolve(dataUrl);
          return;
        }
      } catch {
        // Non-CORS host: still pre-warm decoded image in memory for instant Cover Table display
      }

      prewarmedImageElements.set(coverUrl, img);
      resolve(null);
    };
    img.onerror = () => {
      // Fallback: pre-warm without crossOrigin if server lacked CORS headers
      if (!prewarmedImageElements.has(coverUrl)) {
        const plainImg = new Image();
        plainImg.decoding = 'async';
        plainImg.onload = () => {
          if ((plainImg.naturalWidth || 0) <= 3 || (plainImg.naturalHeight || 0) <= 3) {
            invalidCoverUrls.add(coverUrl);
          } else {
            prewarmedImageElements.set(coverUrl, plainImg);
          }
        };
        plainImg.src = coverUrl;
      }
      resolve(null);
    };
    img.src = coverUrl;
  });

  inflightCoverCachePromises.set(coverUrl, promise);
  promise.finally(() => inflightCoverCachePromises.delete(coverUrl));
  return promise;
}

export function prewarmBookCovers(books: SavedBook[]): void {
  for (const b of books) {
    if (!b.coverDataUrl && b.coverUrl && !invalidCoverUrls.has(b.coverUrl)) {
      cacheBookCoverLocally(b.coverUrl, b.id).catch(() => {});
    }
  }
}

export async function extractRichCoverColor(coverUrl: string, fallback: string, bookId?: number): Promise<string> {
  if (!coverUrl) return fallback;
  if (coverColorCache.has(coverUrl)) {
    return coverColorCache.get(coverUrl)!;
  }
  if (inflightColorPromises.has(coverUrl)) {
    return inflightColorPromises.get(coverUrl)!;
  }

  const promise = new Promise<string>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.onload = () => {
      try {
        const cv = document.createElement('canvas');
        cv.width = 24;
        cv.height = 24;
        const ctx = cv.getContext('2d');
        if (!ctx) {
          resolve(fallback);
          return;
        }
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;

        let rSum = 0, gSum = 0, bSum = 0, weightSum = 0;
        // Sample interior pixels (skip 2px outer border which is often white/black scan margin)
        for (let y = 2; y < 22; y++) {
          for (let x = 2; x < 10; x++) {
            // Bias slightly toward spine-side edge (x: 2..10) so spine blends naturally with front cover!
            const idx = (y * 24 + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const a = data[idx + 3];
            if (a < 128) continue;

            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
            const sat = max === 0 ? 0 : (max - min) / max;

            // Down-weight pure white or pure black background pixels unless that's all there is
            let w = 1.0 + sat * 1.6;
            if (lum > 0.93 || lum < 0.05) w *= 0.18;

            rSum += r * w;
            gSum += g * w;
            bSum += b * w;
            weightSum += w;
          }
        }

        if (weightSum > 0) {
          const rf = Math.round(rSum / weightSum);
          const gf = Math.round(gSum / weightSum);
          const bf = Math.round(bSum / weightSum);
          const hex = `#${((1 << 24) + (rf << 16) + (gf << 8) + bf).toString(16).slice(1)}`;
          coverColorCache.set(coverUrl, hex);
          if (bookId !== undefined) {
            db.books.update(bookId, { extractedColor: hex }).catch(() => {});
          }
          resolve(hex);
          return;
        }
      } catch {
        // Tainted CORS canvas fallback
      }
      coverColorCache.set(coverUrl, fallback);
      resolve(fallback);
    };
    img.onerror = () => {
      resolve(fallback);
    };
    img.src = coverUrl;
  });

  inflightColorPromises.set(coverUrl, promise);
  promise.finally(() => inflightColorPromises.delete(coverUrl));
  return promise;
}

export function getBookHue(hex: string): number {
  const c = new THREE.Color(hex || '#3d3028');
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  return hsl.h;
}

function stripHtmlTags(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeMatchText(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatHyphenatedIsbn13(digits: string): string | null {
  // Helpful for Wikidata P212 & full-text queries on Spanish 979-13 / 978-84 prefixes
  if (digits.length !== 13) return null;
  if (digits.startsWith('97884')) {
    return `978-84-${digits.slice(5, 12)}-${digits.slice(12)}`;
  }
  if (digits.startsWith('97913')) {
    return `979-13-${digits.slice(5, 12)}-${digits.slice(12)}`;
  }
  return null;
}

function mapRawBindingFormat(raw?: string): string | undefined {
  if (!raw) return undefined;
  const f = raw.toLowerCase();
  if (
    f.includes('hard') ||
    f.includes('bound') ||
    f.includes('tapa dura') ||
    f.includes('cartoné') ||
    f.includes('cartone') ||
    f.includes('tela') ||
    f.includes('cloth')
  ) {
    return 'Hardcover';
  }
  if (
    f.includes('paper') ||
    f.includes('pocket') ||
    f.includes('mass') ||
    f.includes('blanda') ||
    f.includes('bolsillo') ||
    f.includes('rústica') ||
    f.includes('rustica')
  ) {
    return 'Paperback';
  }
  return undefined;
}

function buildCasaDelLibroCoverUrl(ean: string): string {
  if (!/^\d{13}$/.test(ean)) return '';
  const last1 = ean.slice(-1);
  const last2 = ean.slice(-2);
  return `https://imagessl${last1}.casadellibro.com/a/l/s7/${last2}/${ean}.webp`;
}

const OPENLIBRARY_SEARCH_FIELDS =
  'key,title,author_name,number_of_pages_median,cover_i,isbn,editions,editions.number_of_pages,editions.physical_dimensions,editions.physical_format';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchJsonWithTimeout(url: string, timeoutMs = 6500): Promise<any | null> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(
  url: string,
  timeoutMs = 5200,
  headers?: Record<string, string>
): Promise<string | null> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

interface CasaDelLibroFichaSpecs {
  pageCount?: number;
  heightCm?: number;
  widthCm?: number;
  thickCm?: number;
  format?: string;
  synopsis?: string;
}

function parseSpanishMetricCm(valStr: string, unitStr?: string): number | null {
  const clean = parseFloat(valStr.replace(',', '.'));
  if (!Number.isFinite(clean) || clean <= 0) return null;
  const u = (unitStr || 'cm').toLowerCase();
  if (u === 'mm') return clean / 10;
  // Values >= 45 without unit on book dimensions are in millimeters (e.g. 190 -> 19.0 cm)
  if (!unitStr && clean >= 45) return clean / 10;
  return clean;
}

function extractCasaDelLibroFichaSpecs(md: string): CasaDelLibroFichaSpecs {
  const out: CasaDelLibroFichaSpecs = {};
  if (!md) return out;

  const pagesMatch = md.match(
    /n[uú]mero\s+de\s+p[aá]ginas\s*:\s*\*{0,3}\s*(\d{2,5})\b/i
  );
  if (pagesMatch) {
    const p = parseInt(pagesMatch[1], 10);
    if (p >= 16 && p <= 5000) out.pageCount = p;
  }

  const altoMatch = md.match(
    /\balto\s*:\s*\*{0,3}\s*([\d]+(?:[.,]\d+)?)\s*(cm|mm)?\b/i
  );
  if (altoMatch) {
    const cm = parseSpanishMetricCm(altoMatch[1], altoMatch[2]);
    if (cm && cm >= 10 && cm <= 38) out.heightCm = cm;
  }

  const anchoMatch = md.match(
    /\bancho\s*:\s*\*{0,3}\s*([\d]+(?:[.,]\d+)?)\s*(cm|mm)?\b/i
  );
  if (anchoMatch) {
    const cm = parseSpanishMetricCm(anchoMatch[1], anchoMatch[2]);
    if (cm && cm >= 7 && cm <= 30) out.widthCm = cm;
  }

  const gruesoMatch = md.match(
    /\bgrueso\s*:\s*\*{0,3}\s*([\d]+(?:[.,]\d+)?)\s*(cm|mm)?\b/i
  );
  if (gruesoMatch) {
    const cm = parseSpanishMetricCm(gruesoMatch[1], gruesoMatch[2]);
    if (cm && cm >= 0.3 && cm <= 11) out.thickCm = cm;
  }

  const encMatch = md.match(/\bencuadernaci[oó]n\s*:\s*\*{0,3}\s*([^\n*]+)/i);
  if (encMatch) {
    const mapped = mapRawBindingFormat(encMatch[1]);
    if (mapped) out.format = mapped;
  }

  const fichaIdx = md.search(/##\s*Ficha\s+T[eé]cnica/i);
  if (fichaIdx > 120) {
    const beforeFicha = md.slice(Math.max(0, fichaIdx - 2200), fichaIdx);
    const resenaMatch = beforeFicha.match(
      /(?:Sinopsis|Resumen)\s+de\s+[^\n]+\n+([\s\S]{60,1600}?)(?:\n+Ver\s+m[aá]s|\n*$)/i
    );
    if (resenaMatch?.[1]) {
      const cleaned = resenaMatch[1]
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[*_#]+/g, '')
        .replace(/\s+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (cleaned.length >= 50) out.synopsis = cleaned;
    }
  }

  return out;
}

async function fetchCasaDelLibroFichaByUrl(rawUrl?: string): Promise<CasaDelLibroFichaSpecs | null> {
  if (!rawUrl) return null;
  const fullUrl = rawUrl.startsWith('http')
    ? rawUrl
    : `https://www.casadellibro.com${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
  // X-Engine: direct parses Casa del Libro's SSR HTML directly (~2.4s instead of 18s headless Chromium!)
  const md = await fetchTextWithTimeout(`https://r.jina.ai/${fullUrl}`, 8500, {
    'X-Engine': 'direct',
    'X-Return-Format': 'markdown'
  });
  if (!md) return null;
  return extractCasaDelLibroFichaSpecs(md);
}

export async function lookupBookByIsbn(rawIsbn: string): Promise<ResolvedBookData | null> {
  const cleanIsbn = rawIsbn
    .replace(/^isbn[:\s-]*/i, '')
    .replace(/[^0-9X]/gi, '')
    .toUpperCase()
    .trim();
  if (!cleanIsbn) return null;
  const isbnVariants = getIsbnVariants(cleanIsbn);
  const variantSet = new Set(isbnVariants.map((v) => v.toUpperCase()));
  const primary13 = isbnVariants.find((v) => v.length === 13) || cleanIsbn;
  const hyphGuess = formatHyphenatedIsbn13(primary13);

  // Query 6 complementary international & Spanish book catalogs in parallel:
  // 1. OpenLibrary Edition JSON
  // 2. OpenLibrary Search (isbn + general query)
  // 3. Google Books (strict isbn: + raw unprefixed fallback for Spanish 979-13 / 978-84 & biographies)
  // 4. Casa del Libro Empathy Catalog (complete Spanish print market: 979-13, 978-84, biographies, essays, hardcover/paperback)
  // 5. Apple Books / iTunes Lookup (ES & global stores: high-res 900x900 covers + full synopses, zero rate limit)
  // 6. Internet Archive Metadata Search (classic biographies, academic & historical non-fiction)
  const [
    olEdList,
    olSearchRes,
    gbStrictRes,
    cdlList,
    appleEsList,
    appleGlobalList,
    archiveRes
  ] = await Promise.all([
    Promise.all(isbnVariants.map((v) => fetchJsonWithTimeout(`https://openlibrary.org/isbn/${v}.json`))),
    fetchJsonWithTimeout(
      `https://openlibrary.org/search.json?q=${encodeURIComponent(
        primary13
      )}&fields=${OPENLIBRARY_SEARCH_FIELDS}&limit=3`
    ),
    // Single primary Google Books query avoids 429 Too Many Requests IP throttling!
    fetchJsonWithTimeout(`https://www.googleapis.com/books/v1/volumes?q=isbn:${primary13}`),
    Promise.all(
      isbnVariants.map((v) =>
        fetchJsonWithTimeout(
          `https://api.empathy.co/search/v1/query/cdl/search?query=${encodeURIComponent(
            v
          )}&lang=es&rows=4&start=0&origin=search_box%3Anone&scope=desktop&currency=EUR&store=ES`
        )
      )
    ),
    Promise.all(
      isbnVariants.map((v) =>
        fetchJsonWithTimeout(`https://itunes.apple.com/lookup?isbn=${encodeURIComponent(v)}&country=ES`)
      )
    ),
    Promise.all(
      isbnVariants.map((v) =>
        fetchJsonWithTimeout(`https://itunes.apple.com/lookup?isbn=${encodeURIComponent(v)}`)
      )
    ),
    fetchJsonWithTimeout(
      `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
        `isbn:${primary13}`
      )}&fl[]=title,creator,description,imagecount&rows=2&output=json`
    )
  ]);

  const olEd = olEdList.find(Boolean) || null;
  const olSearchDoc = (olSearchRes?.docs || []).find(Boolean) || null;
  const olSubEdition = olSearchDoc?.editions?.docs?.[0] || null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const matchesVariantInGb = (item: any): boolean => {
    const ids: Array<{ identifier?: string }> = item?.volumeInfo?.industryIdentifiers || [];
    if (ids.some((id) => variantSet.has(String(id.identifier || '').replace(/[^0-9X]/gi, '').toUpperCase()))) {
      return true;
    }
    const blob = JSON.stringify(item?.volumeInfo || '');
    return isbnVariants.some((v) => blob.includes(v));
  };

  let gbVolumes = (gbStrictRes?.items || []).filter(Boolean);
  if (gbVolumes.length === 0) {
    const fallbackQ = hyphGuess || primary13;
    const gbRawRes = await fetchJsonWithTimeout(
      `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(`"${fallbackQ}"`)}&maxResults=3`,
      4200
    );
    gbVolumes = (gbRawRes?.items || []).filter((it: unknown) => it && matchesVariantInGb(it));
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let gbItem: any =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    gbVolumes.find((v: any) => v.volumeInfo?.pageCount || v.volumeInfo?.dimensions) || gbVolumes[0] || null;

  // Match Casa del Libro item strictly by EAN / ISBN / URL so unrelated fuzzy hits are never accepted
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cdlItem: any =
    cdlList
      .flatMap((r) => r?.catalog?.content || [])
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .find((it: any) => {
        if (!it) return false;
        const ean = String(it.ean || '').replace(/[^0-9X]/gi, '').toUpperCase();
        const isb = String(it.isbn || '').replace(/[^0-9X]/gi, '').toUpperCase();
        const urlStr = String(it.url || '');
        return (
          variantSet.has(ean) ||
          variantSet.has(isb) ||
          (primary13.length === 13 && primary13.slice(3, 12) === isb.slice(0, 9)) ||
          isbnVariants.some((v) => urlStr.includes(v))
        );
      }) || null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const appleItem: any =
    [...appleEsList, ...appleGlobalList]
      .flatMap((r) => r?.results || [])
      .find(Boolean) || null;

  const archiveDoc = archiveRes?.response?.docs?.[0] || null;

  if (!olEd && !olSearchDoc && !gbItem && !cdlItem && !appleItem && !archiveDoc) {
    return null;
  }

  // Kick off Casa del Libro Ficha Técnica SSR fetch immediately in parallel with any GB/OL follow-ups!
  const cdlFichaPromise: Promise<CasaDelLibroFichaSpecs | null> = cdlItem?.url
    ? fetchCasaDelLibroFichaByUrl(String(cdlItem.url))
    : Promise.resolve(null);

  if (gbItem?.id && (!gbItem.volumeInfo?.dimensions || !gbItem.volumeInfo?.pageCount)) {
    const deepData = await fetchJsonWithTimeout(
      `https://www.googleapis.com/books/v1/volumes/${gbItem.id}`,
      4000
    );
    if (deepData?.volumeInfo) {
      gbItem = deepData;
    }
  }

  let title =
    cdlItem?.name ||
    olEd?.title ||
    gbItem?.volumeInfo?.title ||
    appleItem?.trackName ||
    appleItem?.trackCensoredName ||
    olSearchDoc?.title ||
    archiveDoc?.title ||
    'Unknown Title';
  const subtitle = gbItem?.volumeInfo?.subtitle;
  if (subtitle && !title.toLowerCase().includes(subtitle.toLowerCase())) {
    title = `${title}: ${subtitle}`;
  }

  const isCJK = (str: string) => /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(str);
  let author = '';
  if (cdlItem?.author1) {
    author = String(cdlItem.author1).trim();
  } else if (Array.isArray(cdlItem?.authors) && cdlItem.authors.length > 0) {
    author = String(cdlItem.authors[0]).trim();
  }
  if (!author && olSearchDoc?.author_name?.length) {
    author = olSearchDoc.author_name.join(', ');
  }
  if (!author || isCJK(author)) {
    const gbAuthors = gbItem?.volumeInfo?.authors;
    if (gbAuthors?.length) {
      const joined = gbAuthors.join(', ');
      if (!isCJK(joined) || !author) author = joined;
    }
  }
  if (!author && appleItem?.artistName) {
    author = String(appleItem.artistName).trim();
  }
  if (!author && archiveDoc?.creator) {
    author = Array.isArray(archiveDoc.creator)
      ? archiveDoc.creator.join(', ')
      : String(archiveDoc.creator);
  }
  if (!author && olEd?.authors?.length) {
    const authKey = olEd.authors[0].key;
    const authJson = await fetchJsonWithTimeout(`https://openlibrary.org${authKey}.json`, 3500);
    if (authJson?.name) author = authJson.name;
  }
  if (!author) author = 'Unknown Author';

  let pageCount: number | undefined = undefined;
  if (olEd?.number_of_pages && Number(olEd.number_of_pages) > 0) {
    pageCount = Number(olEd.number_of_pages);
  } else if (olSubEdition?.number_of_pages && Number(olSubEdition.number_of_pages) > 0) {
    pageCount = Number(olSubEdition.number_of_pages);
  } else if (gbItem?.volumeInfo?.pageCount && Number(gbItem.volumeInfo.pageCount) > 0) {
    pageCount = Number(gbItem.volumeInfo.pageCount);
  } else if (gbItem?.volumeInfo?.printedPageCount && Number(gbItem.volumeInfo.printedPageCount) > 0) {
    pageCount = Number(gbItem.volumeInfo.printedPageCount);
  } else if (olSearchDoc?.number_of_pages_median && Number(olSearchDoc.number_of_pages_median) > 0) {
    pageCount = Number(olSearchDoc.number_of_pages_median);
  } else if (archiveDoc?.imagecount && Number(archiveDoc.imagecount) > 10) {
    pageCount = Math.max(24, Number(archiveDoc.imagecount) - 8);
  }

  if (!pageCount && olEd?.pagination) {
    const match = String(olEd.pagination).match(/(\d+)\s*(?:p|pages)?/i);
    if (match) pageCount = parseInt(match[1], 10);
  }

  if (!pageCount && olEd?.works?.[0]?.key) {
    const workData = await fetchJsonWithTimeout(
      `https://openlibrary.org${olEd.works[0].key}/editions.json?limit=5`,
      3500
    );
    for (const ed of workData?.entries || []) {
      if (ed.number_of_pages && Number(ed.number_of_pages) > 0) {
        pageCount = Number(ed.number_of_pages);
        break;
      }
    }
  }

  let format =
    mapRawBindingFormat(cdlItem?.encuadernation) ||
    mapRawBindingFormat(olEd?.physical_format) ||
    mapRawBindingFormat(olSubEdition?.physical_format) ||
    mapRawBindingFormat(gbItem?.volumeInfo?.printType);

  let customHeight: number | undefined = undefined;
  let customDepth: number | undefined = undefined;
  let customThickness: number | undefined = undefined;

  const gbDim = gbItem?.volumeInfo?.dimensions;
  if (gbDim) {
    const h = parseDimensionUnit(gbDim.height);
    const w = parseDimensionUnit(gbDim.width);
    const t = parseDimensionUnit(gbDim.thickness);
    if (h) customHeight = THREE.MathUtils.clamp(h / 10, 1.70, 2.75);
    if (w) customDepth = THREE.MathUtils.clamp(w / 10, 1.15, 1.95);
    if (t) customThickness = THREE.MathUtils.clamp(t / 10, 0.12, 0.95);
  }

  const rawOlDimensions = olEd?.physical_dimensions || olSubEdition?.physical_dimensions;
  if (!customHeight && rawOlDimensions) {
    const parsed = parseThreePartDimensions(rawOlDimensions);
    if (parsed) {
      customHeight = THREE.MathUtils.clamp(parsed.heightCm / 10, 1.70, 2.75);
      customDepth = THREE.MathUtils.clamp(parsed.depthCm / 10, 1.15, 1.95);
      if (parsed.thicknessCm) {
        customThickness = THREE.MathUtils.clamp(parsed.thicknessCm / 10, 0.12, 0.95);
      }
    }
  }

  // Exact Spanish & Biography Ficha Técnica Enrichment from Casa del Libro product page (Número de páginas + Alto × Ancho × Grueso!)
  let cdlSynopsis = '';
  if (cdlItem?.url && (!customHeight || !customDepth || !customThickness || !pageCount || Boolean(cdlItem))) {
    const cdlSpecs = await cdlFichaPromise;
    if (cdlSpecs) {
      if (cdlSpecs.pageCount && (!pageCount || Boolean(cdlItem))) {
        // Prefer exact Spanish edition page count over English work median!
        pageCount = cdlSpecs.pageCount;
      }
      if (!customHeight && cdlSpecs.heightCm) {
        customHeight = THREE.MathUtils.clamp(cdlSpecs.heightCm / 10, 1.70, 2.75);
      }
      if (!customDepth && cdlSpecs.widthCm) {
        customDepth = THREE.MathUtils.clamp(cdlSpecs.widthCm / 10, 1.15, 1.95);
      }
      if (!customThickness && cdlSpecs.thickCm) {
        customThickness = THREE.MathUtils.clamp(cdlSpecs.thickCm / 10, 0.12, 0.95);
      }
      if (!format && cdlSpecs.format) {
        format = cdlSpecs.format;
      }
      if (cdlSpecs.synopsis) {
        cdlSynopsis = cdlSpecs.synopsis;
      }
    }
  }

  // Authentic Spanish editorial binding proportions fallback if Ficha Técnica had no explicit cm measurements
  if (cdlItem && (!customHeight || !customDepth)) {
    const encRaw = `${cdlItem.encuadernation || ''} ${cdlItem.editorial || ''}`.toLowerCase();
    if (encRaw.includes('bolsillo') || encRaw.includes('pocket')) {
      if (!customHeight) customHeight = 1.90;
      if (!customDepth) customDepth = 1.25;
    } else if (encRaw.includes('dura') || encRaw.includes('carton')) {
      if (!customHeight) customHeight = 2.34;
      if (!customDepth) customDepth = 1.54;
    } else if (encRaw.includes('blanda') || encRaw.includes('rústica') || encRaw.includes('rustica')) {
      if (!customHeight) customHeight = 2.26;
      if (!customDepth) customDepth = 1.48;
    }
  }

  let coverUrl = '';
  if (gbItem?.volumeInfo?.imageLinks) {
    const primary =
      gbItem.volumeInfo.imageLinks.extraLarge ||
      gbItem.volumeInfo.imageLinks.large ||
      gbItem.volumeInfo.imageLinks.medium ||
      gbItem.volumeInfo.imageLinks.thumbnail;
    if (primary) coverUrl = upgradeBookCoverUrl(primary);
  }
  if (!coverUrl && cdlItem?.ean) {
    coverUrl = buildCasaDelLibroCoverUrl(String(cdlItem.ean));
  }
  if (!coverUrl && appleItem?.artworkUrl100) {
    coverUrl = upgradeBookCoverUrl(String(appleItem.artworkUrl100));
  }
  if (!coverUrl) {
    const olCoverId = olEd?.covers?.[0] || olSearchDoc?.cover_i;
    if (olCoverId && Number(olCoverId) > 0) {
      coverUrl = `https://covers.openlibrary.org/b/id/${olCoverId}-L.jpg`;
    }
  }

  let blurb = stripHtmlTags(
    gbItem?.volumeInfo?.description ||
      cdlSynopsis ||
      appleItem?.description ||
      olEd?.description?.value ||
      olEd?.description ||
      (Array.isArray(archiveDoc?.description) ? archiveDoc.description[0] : archiveDoc?.description) ||
      ''
  );

  // Stage 2 Cross-Catalog Enrichment: if a print edition (e.g. Spanish 979-13 / 978-84 or biography)
  // resolved title + author from Casa del Libro / OpenLibrary without synopsis, cover, or page count,
  // cross-query Apple Books (ES/US) & OpenLibrary by Title + Author to backfill rich synopsis, HD cover & pages!
  if (title !== 'Unknown Title' && (!blurb || !coverUrl || !pageCount)) {
    const searchPhrase = `${title.split(':')[0]} ${author !== 'Unknown Author' ? author : ''}`.trim();
    const normTitle = normalizeMatchText(title.split(':')[0]);
    const isLikelySpanish = primary13.startsWith('97884') || primary13.startsWith('97913') || Boolean(cdlItem);

    const [appleEnrich, olEnrich] = await Promise.all([
      !blurb || !coverUrl
        ? fetchJsonWithTimeout(
            `https://itunes.apple.com/search?term=${encodeURIComponent(
              searchPhrase
            )}&media=ebook&country=${isLikelySpanish ? 'ES' : 'US'}&limit=4`,
            4000
          )
        : Promise.resolve(null),
      !pageCount || !coverUrl
        ? fetchJsonWithTimeout(
            `https://openlibrary.org/search.json?q=${encodeURIComponent(
              searchPhrase
            )}&fields=${OPENLIBRARY_SEARCH_FIELDS}&limit=4`,
            4000
          )
        : Promise.resolve(null)
    ]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const matchedApple = (appleEnrich?.results || []).find((r: any) => {
      const rt = normalizeMatchText(String(r?.trackName || r?.trackCensoredName || ''));
      return rt && (rt.includes(normTitle) || normTitle.includes(rt));
    });
    if (matchedApple) {
      if (!blurb && matchedApple.description) {
        blurb = stripHtmlTags(matchedApple.description);
      }
      if (!coverUrl && matchedApple.artworkUrl100) {
        coverUrl = upgradeBookCoverUrl(String(matchedApple.artworkUrl100));
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const matchedOl = (olEnrich?.docs || []).find((d: any) => {
      const dt = normalizeMatchText(String(d?.title || ''));
      return dt && (dt.includes(normTitle) || normTitle.includes(dt));
    });
    if (matchedOl) {
      if (!pageCount && matchedOl.number_of_pages_median && Number(matchedOl.number_of_pages_median) > 0) {
        pageCount = Number(matchedOl.number_of_pages_median);
      }
      if (!coverUrl && matchedOl.cover_i) {
        coverUrl = `https://covers.openlibrary.org/b/id/${matchedOl.cover_i}-L.jpg`;
      }
    }
  }

  if (!coverUrl) {
    coverUrl = `https://covers.openlibrary.org/b/isbn/${primary13}-L.jpg?default=false`;
  }

  return {
    title,
    author,
    isbn: primary13,
    coverUrl,
    blurb,
    pageCount,
    format,
    customHeight,
    customDepth,
    customThickness
  };
}

export async function searchBooksByQuery(query: string): Promise<ResolvedBookData[]> {
  const q = query.trim();
  if (!q) return [];

  // Multi-source search across Google Books, Casa del Libro (Spanish + translations + biographies),
  // Apple Books (ES + US, immune to Google 429 rate limits!), and OpenLibrary!
  const [gbData, cdlData, appleEsData, appleUsData, olData] = await Promise.all([
    fetchJsonWithTimeout(
      `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=6`,
      5000
    ),
    fetchJsonWithTimeout(
      `https://api.empathy.co/search/v1/query/cdl/search?query=${encodeURIComponent(
        q
      )}&lang=es&rows=5&start=0&origin=search_box%3Anone&scope=desktop&currency=EUR&store=ES`,
      5000
    ),
    fetchJsonWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=ebook&country=ES&limit=5`,
      5000
    ),
    fetchJsonWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=ebook&country=US&limit=5`,
      5000
    ),
    fetchJsonWithTimeout(
      `https://openlibrary.org/search.json?q=${encodeURIComponent(
        q
      )}&fields=${OPENLIBRARY_SEARCH_FIELDS}&limit=5`,
      5000
    )
  ]);

  const results: ResolvedBookData[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (item: ResolvedBookData) => {
    if (!item.title || item.title === 'Unknown Title') return;
    const dedupeKey = `${normalizeMatchText(item.title.split(':')[0])}::${normalizeMatchText(
      item.author.split(',')[0] || ''
    )}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    results.push(item);
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const item of gbData?.items || [] as any[]) {
    const info = item.volumeInfo || {};
    const identifiers: Array<{ type: string; identifier: string }> = info.industryIdentifiers || [];
    const isbn13 = identifiers.find((i) => i.type === 'ISBN_13')?.identifier;
    const isbn10 = identifiers.find((i) => i.type === 'ISBN_10')?.identifier;
    const isbn = isbn13 || isbn10 || '';
    const img =
      info.imageLinks?.large ||
      info.imageLinks?.medium ||
      info.imageLinks?.thumbnail ||
      (isbn ? `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false` : '');

    pushUnique({
      title: info.subtitle ? `${info.title}: ${info.subtitle}` : info.title || 'Unknown Title',
      author: info.authors?.length ? info.authors.join(', ') : 'Unknown Author',
      isbn,
      coverUrl: upgradeBookCoverUrl(img),
      blurb: stripHtmlTags(info.description || ''),
      pageCount: info.pageCount && Number(info.pageCount) > 0 ? Number(info.pageCount) : undefined,
      format: mapRawBindingFormat(info.printType)
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const it of cdlData?.catalog?.content || [] as any[]) {
    const ean = String(it?.ean || '').trim();
    const author =
      (it?.author1 && String(it.author1).trim()) ||
      (Array.isArray(it?.authors) && it.authors[0] ? String(it.authors[0]).trim() : 'Unknown Author');
    pushUnique({
      title: String(it?.name || 'Unknown Title').trim(),
      author,
      isbn: ean || String(it?.isbn || '').trim(),
      coverUrl: ean ? buildCasaDelLibroCoverUrl(ean) : '',
      blurb: '',
      pageCount: undefined,
      format: mapRawBindingFormat(it?.encuadernation)
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const it of [...(appleEsData?.results || []), ...(appleUsData?.results || [])] as any[]) {
    pushUnique({
      title: String(it?.trackName || it?.trackCensoredName || 'Unknown Title').trim(),
      author: String(it?.artistName || 'Unknown Author').trim(),
      isbn: '',
      coverUrl: it?.artworkUrl100 ? upgradeBookCoverUrl(String(it.artworkUrl100)) : '',
      blurb: stripHtmlTags(it?.description || ''),
      pageCount: undefined,
      format: undefined
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const doc of olData?.docs || [] as any[]) {
    const isbn = Array.isArray(doc?.isbn) ? String(doc.isbn[0] || '') : '';
    const coverUrl = doc?.cover_i
      ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`
      : isbn
      ? `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`
      : '';
    pushUnique({
      title: String(doc?.title || 'Unknown Title').trim(),
      author: Array.isArray(doc?.author_name) ? doc.author_name.join(', ') : 'Unknown Author',
      isbn,
      coverUrl,
      blurb: '',
      pageCount:
        doc?.number_of_pages_median && Number(doc.number_of_pages_median) > 0
          ? Number(doc.number_of_pages_median)
          : undefined,
      format: undefined
    });
  }

  return results.slice(0, 10);
}

const backfilledBookIdsInSession = new Set<number>();
let isBackfillingDimensions = false;

/**
 * Quietly upgrades existing shelf books (especially Spanish 978-84 / 979-13 & biography ISBNs added earlier)
 * that lacked physical dimensions or fell back to generic 300/320 page counts.
 */
export function backfillMissingBookDimensions(books: SavedBook[]): void {
  if (isBackfillingDimensions || typeof window === 'undefined') return;
  const candidates = books.filter((b) => {
    if (b.id === undefined || backfilledBookIdsInSession.has(b.id)) return false;
    const clean = (b.isbn || '').replace(/[^0-9X]/gi, '');
    if (clean.length !== 10 && clean.length !== 13) return false;
    try {
      if (localStorage.getItem(`book_dim_v3_${b.id}`) === '1') return false;
    } catch {
      // ignore
    }
    const isSpanishIsbn = clean.startsWith('97884') || clean.startsWith('97913');
    if (b.customHeight && b.customDepth && b.customThickness && b.pageCount !== 320 && !isSpanishIsbn) {
      return false;
    }
    return (
      !b.customHeight ||
      !b.customThickness ||
      b.pageCount === 320 ||
      b.pageCount === 300 ||
      isSpanishIsbn
    );
  });

  if (candidates.length === 0) return;
  isBackfillingDimensions = true;

  void (async () => {
    try {
      for (const b of candidates) {
        if (b.id === undefined) continue;
        backfilledBookIdsInSession.add(b.id);
        const clean = (b.isbn || '').replace(/[^0-9X]/gi, '');
        const isSpanishIsbn = clean.startsWith('97884') || clean.startsWith('97913');
        const resolved = await lookupBookByIsbn(b.isbn);
        if (!resolved) continue;

        const patch: Partial<SavedBook> = {};
        if ((!b.customHeight || isSpanishIsbn) && resolved.customHeight) {
          patch.customHeight = resolved.customHeight;
        }
        if ((!b.customDepth || isSpanishIsbn) && resolved.customDepth) {
          patch.customDepth = resolved.customDepth;
        }
        if ((!b.customThickness || isSpanishIsbn) && resolved.customThickness) {
          patch.customThickness = resolved.customThickness;
        }
        if (
          resolved.pageCount &&
          resolved.pageCount > 0 &&
          (!b.pageCount || b.pageCount === 320 || b.pageCount === 300 || isSpanishIsbn)
        ) {
          patch.pageCount = resolved.pageCount;
        }

        if (Object.keys(patch).length > 0) {
          await db.books.update(b.id, patch).catch(() => {});
        }
        if (resolved.customHeight || resolved.pageCount) {
          try {
            localStorage.setItem(`book_dim_v3_${b.id}`, '1');
          } catch {
            // ignore
          }
        }
      }
    } finally {
      isBackfillingDimensions = false;
    }
  })();
}
