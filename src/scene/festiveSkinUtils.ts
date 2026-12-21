import * as THREE from 'three';

export const FESTIVE_SKIN_STORAGE_KEY = 'books_festive_skin_pref_v1';

let cachedDeepForestPineTexture: THREE.CanvasTexture | null = null;

export function getSharedPineBoughTexture(): THREE.CanvasTexture {
  if (cachedDeepForestPineTexture) return cachedDeepForestPineTexture;
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d')!;

  // Rich, deep noble-fir forest evergreen base
  ctx.fillStyle = '#204228';
  ctx.fillRect(0, 0, size, size);

  let seed = 7331;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Layered dark spruce, noble fir & subtle frosted evergreen needle strokes
  for (let i = 0; i < 860; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 14 + rand() * 26;
    const ang = (rand() - 0.5) * 1.15 - Math.PI / 2;
    const shade = rand();
    ctx.strokeStyle =
      shade > 0.91
        ? 'rgba(138, 172, 144, 0.34)'
        : shade > 0.58
        ? 'rgba(54, 98, 62, 0.82)'
        : shade > 0.26
        ? 'rgba(30, 66, 38, 0.86)'
        : 'rgba(14, 34, 19, 0.90)';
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
  cachedDeepForestPineTexture = tex;
  return tex;
}

export interface StoredFestivePref {
  enabled: boolean;
  savedInSeason: boolean;
  seasonTag: string;
}

/**
 * Automatic Christmas / Holiday window: December 1 through January 7 (inclusive).
 * Automatically turns OFF starting January 8 unless explicitly toggled on outside the season.
 */
export function getFestiveSeasonStatus(now: Date = new Date()): {
  inSeason: boolean;
  seasonTag: string;
} {
  const month = now.getMonth(); // 0 = Jan, 11 = Dec
  const day = now.getDate();
  const year = now.getFullYear();

  if (month === 11 && day >= 1) {
    return { inSeason: true, seasonTag: `${year}-holiday` };
  }
  if (month === 0 && day <= 7) {
    return { inSeason: true, seasonTag: `${year - 1}-holiday` };
  }
  return { inSeason: false, seasonTag: `${year}-offseason` };
}

export function readInitialFestiveSkinEnabled(now: Date = new Date()): boolean {
  const { inSeason, seasonTag } = getFestiveSeasonStatus(now);
  if (typeof window === 'undefined') return inSeason;

  try {
    const raw = localStorage.getItem(FESTIVE_SKIN_STORAGE_KEY);
    if (!raw) return inSeason;
    const parsed = JSON.parse(raw) as Partial<StoredFestivePref>;
    if (typeof parsed?.enabled !== 'boolean') return inSeason;

    // If the user toggled the switch during the holiday season, honor it during that season,
    // and automatically revert back to OFF once the holiday window ends!
    if (parsed.savedInSeason) {
      if (!inSeason || parsed.seasonTag !== seasonTag) {
        return false;
      }
      return parsed.enabled;
    }

    // If toggled outside the holiday season (e.g. manual preview), honor for that offseason tag
    if (parsed.seasonTag === seasonTag) {
      return parsed.enabled;
    }
    return inSeason;
  } catch {
    return inSeason;
  }
}

export function persistFestiveSkinEnabled(enabled: boolean, now: Date = new Date()): void {
  if (typeof window === 'undefined') return;
  const { inSeason, seasonTag } = getFestiveSeasonStatus(now);
  const payload: StoredFestivePref = {
    enabled,
    savedInSeason: inSeason,
    seasonTag
  };
  try {
    localStorage.setItem(FESTIVE_SKIN_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}
