import * as THREE from 'three';
import { db, type SavedBook, type FoilStyle } from '../db';

export const BOOKS_PER_SHELF = 36;
export const SHELF_HEIGHT_GAP = 3.3;
export const SHELF_DEPTH = 2.4;
export const SHELF_THICKNESS = 0.22;
export const SHELF_WIDTH = 13.2;
export const BOOK_GAP = 0.03;

export function getBookcaseFloorY(shelfCount: number): number {
  return -((shelfCount - 1) / 2) * SHELF_HEIGHT_GAP - 1.67;
}

export function getResponsiveShelfCameraPose(
  aspect: number,
  totalShelves = 3
): {
  portraitT: number;
  fov: number;
  camY: number;
  camZ: number;
  pickingZ: number;
} {
  const safeAspect = Math.max(0.38, aspect || 1.4);
  const portraitT = THREE.MathUtils.clamp((1.08 - safeAspect) / 0.6, 0, 1);
  const fov = THREE.MathUtils.lerp(45, 54, portraitT);
  const tanHalfV = Math.tan(THREE.MathUtils.degToRad(fov * 0.5));
  const tanHalfH = Math.max(0.18, tanHalfV * safeAspect);

  const neededSpanY = Math.max(3, totalShelves) * SHELF_HEIGHT_GAP + 2.4;
  const zForHeight = (neededSpanY * 0.5) / tanHalfV;

  // Ensure narrow portrait phone screens fit practically the entire 13.2-unit bookcase width
  const targetWidthSpan = THREE.MathUtils.lerp(SHELF_WIDTH + 3.2, 12.4, portraitT);
  const zForWidth = (targetWidthSpan * 0.5) / tanHalfH;

  const camZ = THREE.MathUtils.clamp(Math.max(14.5, zForHeight, zForWidth), 14.5, 26.0);
  const pickingZ = THREE.MathUtils.clamp(camZ - 0.5, 13.9, 25.5);

  return {
    portraitT,
    fov,
    camY: 0.15,
    camZ,
    pickingZ
  };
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
  const isHardcover = fmt.includes('hard') || fmt.includes('bound') || fmt.includes('cloth') || fmt.includes('leather');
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

export function isKnownInvalidCoverUrl(url?: string): boolean {
  return Boolean(url && invalidCoverUrls.has(url));
}

export function getInstantCoverSrc(book: Pick<SavedBook, 'coverDataUrl' | 'coverUrl'>): string {
  if (book.coverDataUrl) return book.coverDataUrl;
  if (!book.coverUrl || invalidCoverUrls.has(book.coverUrl)) return '';
  return coverDataUrlCache.get(book.coverUrl) || book.coverUrl;
}

export async function cacheBookCoverLocally(
  coverUrl: string,
  bookId?: number
): Promise<string | null> {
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
        if (bookId !== undefined) {
          db.books.update(bookId, { coverUrl: '', coverDataUrl: undefined }).catch(() => {});
        }
        resolve(null);
        return;
      }

      try {
        const maxW = 320;
        const maxH = 480;
        const scale = Math.min(1, maxW / nw, maxH / nh);
        const cw = Math.max(40, Math.round(nw * scale));
        const ch = Math.max(60, Math.round(nh * scale));
        const cv = document.createElement('canvas');
        cv.width = cw;
        cv.height = ch;
        const ctx = cv.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, cw, ch);
          const dataUrl = cv.toDataURL('image/jpeg', 0.85);
          coverDataUrlCache.set(coverUrl, dataUrl);
          if (bookId !== undefined) {
            db.books.update(bookId, { coverDataUrl: dataUrl }).catch(() => {});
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

export async function lookupBookByIsbn(rawIsbn: string): Promise<ResolvedBookData | null> {
  const cleanIsbn = rawIsbn.replace(/[^0-9X]/gi, '').trim();
  if (!cleanIsbn) return null;
  const isbnVariants = getIsbnVariants(cleanIsbn);

  const [olEdResults, olSearchResults, gbResults] = await Promise.all([
    Promise.allSettled(isbnVariants.map(v => fetch(`https://openlibrary.org/isbn/${v}.json`).then(r => r.ok ? r.json() : null))),
    Promise.allSettled(isbnVariants.map(v => fetch(`https://openlibrary.org/search.json?q=${v}&limit=2`).then(r => r.ok ? r.json() : null))),
    Promise.allSettled(isbnVariants.map(v => fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${v}`).then(r => r.ok ? r.json() : null)))
  ]);

  const olEd = olEdResults.map(r => r.status === 'fulfilled' ? r.value : null).find(Boolean);
  const olSearchDoc = olSearchResults.map(r => r.status === 'fulfilled' ? r.value?.docs?.[0] : null).find(Boolean);
  const gbVolumes = gbResults.map(r => r.status === 'fulfilled' ? r.value?.items : null).flat().filter(Boolean);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let gbItem: any = gbVolumes.find((v: any) => v.volumeInfo?.pageCount || v.volumeInfo?.dimensions) || gbVolumes[0];

  if (!olEd && !olSearchDoc && !gbItem) {
    return null;
  }

  if (gbItem?.id && (!gbItem.volumeInfo?.dimensions || !gbItem.volumeInfo?.pageCount)) {
    try {
      const deepRes = await fetch(`https://www.googleapis.com/books/v1/volumes/${gbItem.id}`);
      if (deepRes.ok) {
        const deepData = await deepRes.json();
        if (deepData.volumeInfo) gbItem = deepData;
      }
    } catch {
      // ignore deep fetch errors
    }
  }

  let title = olEd?.title || gbItem?.volumeInfo?.title || olSearchDoc?.title || 'Unknown Title';
  const subtitle = gbItem?.volumeInfo?.subtitle;
  if (subtitle && !title.toLowerCase().includes(subtitle.toLowerCase())) {
    title = `${title}: ${subtitle}`;
  }

  const isCJK = (str: string) => /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(str);
  let author = '';
  if (olSearchDoc?.author_name?.length) {
    author = olSearchDoc.author_name.join(', ');
  }
  if (!author || isCJK(author)) {
    const gbAuthors = gbItem?.volumeInfo?.authors;
    if (gbAuthors?.length) {
      const joined = gbAuthors.join(', ');
      if (!isCJK(joined) || !author) author = joined;
    }
  }
  if (!author && olEd?.authors?.length) {
    try {
      const authKey = olEd.authors[0].key;
      const authRes = await fetch(`https://openlibrary.org${authKey}.json`);
      if (authRes.ok) {
        const authJson = await authRes.json();
        if (authJson.name) author = authJson.name;
      }
    } catch {
      // ignore
    }
  }
  if (!author) author = 'Unknown Author';

  let pageCount: number | undefined = undefined;
  if (olEd?.number_of_pages && Number(olEd.number_of_pages) > 0) {
    pageCount = Number(olEd.number_of_pages);
  } else if (gbItem?.volumeInfo?.pageCount && Number(gbItem.volumeInfo.pageCount) > 0) {
    pageCount = Number(gbItem.volumeInfo.pageCount);
  } else if (gbItem?.volumeInfo?.printedPageCount && Number(gbItem.volumeInfo.printedPageCount) > 0) {
    pageCount = Number(gbItem.volumeInfo.printedPageCount);
  } else if (olSearchDoc?.number_of_pages_median && Number(olSearchDoc.number_of_pages_median) > 0) {
    pageCount = Number(olSearchDoc.number_of_pages_median);
  }

  if (!pageCount && olEd?.pagination) {
    const match = String(olEd.pagination).match(/(\d+)\s*(?:p|pages)?/i);
    if (match) pageCount = parseInt(match[1], 10);
  }

  if (!pageCount && olEd?.works?.[0]?.key) {
    try {
      const workRes = await fetch(`https://openlibrary.org${olEd.works[0].key}/editions.json?limit=5`);
      if (workRes.ok) {
        const workData = await workRes.json();
        for (const ed of workData.entries || []) {
          if (ed.number_of_pages && Number(ed.number_of_pages) > 0) {
            pageCount = Number(ed.number_of_pages);
            break;
          }
        }
      }
    } catch {
      // ignore
    }
  }

  let format: string | undefined = undefined;
  const rawFormat = (olEd?.physical_format || gbItem?.volumeInfo?.printType || '').toLowerCase();
  if (rawFormat.includes('hard') || rawFormat.includes('bound')) {
    format = 'Hardcover';
  } else if (rawFormat.includes('paper') || rawFormat.includes('pocket') || rawFormat.includes('mass')) {
    format = 'Paperback';
  }

  let customHeight: number | undefined = undefined;
  let customDepth: number | undefined = undefined;
  let customThickness: number | undefined = undefined;

  const gbDim = gbItem?.volumeInfo?.dimensions;
  if (gbDim) {
    const h = parseDimensionUnit(gbDim.height);
    const w = parseDimensionUnit(gbDim.width);
    const t = parseDimensionUnit(gbDim.thickness);
    if (h) customHeight = THREE.MathUtils.clamp(h / 10, 1.75, 2.75);
    if (w) customDepth = THREE.MathUtils.clamp(w / 10, 1.25, 1.95);
    if (t) customThickness = THREE.MathUtils.clamp(t / 10, 0.12, 0.95);
  }

  if (!customHeight && olEd?.physical_dimensions) {
    const parsed = parseThreePartDimensions(olEd.physical_dimensions);
    if (parsed) {
      customHeight = THREE.MathUtils.clamp(parsed.heightCm / 10, 1.75, 2.75);
      customDepth = THREE.MathUtils.clamp(parsed.depthCm / 10, 1.25, 1.95);
      if (parsed.thicknessCm) {
        customThickness = THREE.MathUtils.clamp(parsed.thicknessCm / 10, 0.12, 0.95);
      }
    }
  }

  let coverUrl = '';
  if (gbItem?.volumeInfo?.imageLinks) {
    const primary =
      gbItem.volumeInfo.imageLinks.large ||
      gbItem.volumeInfo.imageLinks.medium ||
      gbItem.volumeInfo.imageLinks.extraLarge ||
      gbItem.volumeInfo.imageLinks.thumbnail;
    if (primary) coverUrl = primary.replace('&edge=curl', '').replace('http://', 'https://');
  }
  if (!coverUrl) {
    const olCoverId = olEd?.covers?.[0] || olSearchDoc?.cover_i;
    if (olCoverId && Number(olCoverId) > 0) {
      coverUrl = `https://covers.openlibrary.org/b/id/${olCoverId}-M.jpg`;
    } else {
      coverUrl = `https://covers.openlibrary.org/b/isbn/${cleanIsbn}-M.jpg?default=false`;
    }
  }

  const blurb = gbItem?.volumeInfo?.description || olEd?.description?.value || olEd?.description || '';

  return {
    title,
    author,
    isbn: cleanIsbn,
    coverUrl,
    blurb: typeof blurb === 'string' ? blurb.replace(/<[^>]+>/g, '') : '',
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
  const res = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=6`);
  if (!res.ok) return [];
  const data = await res.json();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data.items || []).map((item: any): ResolvedBookData => {
    const info = item.volumeInfo || {};
    const identifiers: Array<{ type: string; identifier: string }> = info.industryIdentifiers || [];
    const isbn13 = identifiers.find(i => i.type === 'ISBN_13')?.identifier;
    const isbn10 = identifiers.find(i => i.type === 'ISBN_10')?.identifier;
    const isbn = isbn13 || isbn10 || '';
    const img =
      info.imageLinks?.large ||
      info.imageLinks?.medium ||
      info.imageLinks?.thumbnail ||
      (isbn ? `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg?default=false` : '');

    return {
      title: info.subtitle ? `${info.title}: ${info.subtitle}` : (info.title || 'Unknown Title'),
      author: info.authors?.length ? info.authors.join(', ') : 'Unknown Author',
      isbn,
      coverUrl: img ? img.replace('&edge=curl', '').replace('http://', 'https://') : '',
      blurb: typeof info.description === 'string' ? info.description.replace(/<[^>]+>/g, '') : '',
      pageCount: info.pageCount && Number(info.pageCount) > 0 ? Number(info.pageCount) : undefined,
      format: undefined
    };
  });
}
