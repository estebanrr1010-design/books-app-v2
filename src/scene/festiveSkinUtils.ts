export const FESTIVE_SKIN_STORAGE_KEY = 'books_festive_skin_pref_v1';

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
