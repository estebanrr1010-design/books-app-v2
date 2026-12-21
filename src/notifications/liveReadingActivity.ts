import type { SavedBook } from '../db';
import { getInstantCoverSrc } from '../books/bookUtils';

const PERSISTED_SESSION_KEY = 'books_active_reading_session_v1';
const ANDROID_LIVE_TAG = 'shelf-live-reading-bar';

export interface PersistedActiveReadingSession {
  bookId: number;
  chronoMode: 'timer' | 'stopwatch';
  timerGoalSeconds: number;
  isRunning: boolean;
  accumulatedSeconds: number;
  lastStartedWallMs: number | null;
  isMinimized: boolean;
  updatedAtMs: number;
}

export function savePersistedReadingSession(session: PersistedActiveReadingSession): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PERSISTED_SESSION_KEY, JSON.stringify(session));
  } catch {
    // ignore storage errors
  }
}

export function clearPersistedReadingSession(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(PERSISTED_SESSION_KEY);
  } catch {
    // ignore
  }
}

export function loadPersistedReadingSession(): {
  session: PersistedActiveReadingSession;
  computedElapsedSeconds: number;
} | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PERSISTED_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedActiveReadingSession;
    if (
      !parsed ||
      typeof parsed.bookId !== 'number' ||
      (parsed.chronoMode !== 'timer' && parsed.chronoMode !== 'stopwatch')
    ) {
      return null;
    }

    const baseAcc = Math.max(0, Number(parsed.accumulatedSeconds) || 0);
    const deltaSec =
      parsed.isRunning && typeof parsed.lastStartedWallMs === 'number'
        ? Math.max(0, (Date.now() - parsed.lastStartedWallMs) / 1000)
        : 0;
    // Cap runaway sessions older than 24 hours
    const computedElapsedSeconds = Math.min(24 * 3600, baseAcc + deltaSec);
    return { session: parsed, computedElapsedSeconds };
  } catch {
    return null;
  }
}

function isAndroidPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent || '');
}

function formatCompactClock(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

function buildTextProgressBar(fraction01: number, slots = 12): string {
  const clamped = Math.max(0, Math.min(1, fraction01));
  const filled = Math.round(clamped * slots);
  return '▰'.repeat(filled) + '▱'.repeat(Math.max(0, slots - filled));
}

/**
 * Generates a 3-second 22.05kHz 16-bit PCM WAV Blob URL in memory with -84 dBFS
 * sub-threshold samples (±2 / 32767) — completely silent to human ears even at
 * max volume, while keeping iOS CoreAudio & Android MediaSession Lock Screen cards alive!
 */
let cachedKeepaliveWavUrl: string | null = null;
function getOrCreateKeepaliveWavUrl(): string {
  if (cachedKeepaliveWavUrl) return cachedKeepaliveWavUrl;

  const sampleRate = 22050;
  const numSeconds = 3;
  const numSamples = sampleRate * numSeconds;
  const numChannels = 1;
  const bytesPerSample = 2;
  const dataSize = numSamples * numChannels * bytesPerSample;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, bytesPerSample * 8, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  for (let i = 0; i < numSamples; i++) {
    // Sub-audible ±2 LSB warm dither so iOS/Android never strip digital-zero silence
    const sample = i % 2 === 0 ? 2 : -2;
    view.setInt16(44 + i * 2, sample, true);
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  cachedKeepaliveWavUrl = URL.createObjectURL(blob);
  return cachedKeepaliveWavUrl;
}

const artworkBlobUrlCache = new Map<string, string>();

async function loadCoverImageForCanvas(src: string): Promise<HTMLImageElement | null> {
  if (!src) return null;
  return new Promise((resolve) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    const timeout = window.setTimeout(() => resolve(null), 3500);
    img.onload = () => {
      window.clearTimeout(timeout);
      resolve(img.naturalWidth > 4 ? img : null);
    };
    img.onerror = () => {
      window.clearTimeout(timeout);
      resolve(null);
    };
    img.src = src;
  });
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Renders a crisp CORS-safe 512x512 square PNG blob URL framing the full book cover
 * on a warm dark velvet spotlight backdrop so iOS Lock Screen / Dynamic Island and
 * Android Material You Media Controls display uncropped high-DPI book artwork!
 */
async function getOrCreateLockScreenArtworkUrl(book: SavedBook): Promise<string> {
  const cacheKey = `${book.id ?? book.title}:${book.coverUrl || ''}:${book.extractedColor || book.color || ''}`;
  const existing = artworkBlobUrlCache.get(cacheKey);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return './icon-512.png?v=2.9.0';

  const accent = book.extractedColor || book.color || '#9c6b3c';

  // Studio dark library backdrop with subtle warm radial glow
  ctx.fillStyle = '#120e0c';
  ctx.fillRect(0, 0, 512, 512);

  const grad = ctx.createRadialGradient(256, 235, 30, 256, 256, 300);
  grad.addColorStop(0, `${accent}44`);
  grad.addColorStop(0.65, '#1c1613');
  grad.addColorStop(1, '#0e0b09');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  const coverSrc = getInstantCoverSrc(book) || book.coverDataUrl || book.coverUrl || '';
  const img = await loadCoverImageForCanvas(coverSrc);

  if (img) {
    const maxH = 424;
    const maxW = 340;
    const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
    let drawH = maxH;
    let drawW = drawH * aspect;
    if (drawW > maxW) {
      drawW = maxW;
      drawH = drawW / aspect;
    }
    const dx = Math.round((512 - drawW) / 2);
    const dy = Math.round((512 - drawH) / 2);

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 14;
    drawRoundedRectPath(ctx, dx, dy, drawW, drawH, 12);
    ctx.fillStyle = '#1e1915';
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundedRectPath(ctx, dx, dy, drawW, drawH, 12);
    ctx.clip();
    ctx.drawImage(img, dx, dy, drawW, drawH);
    ctx.restore();

    // Subtle book spine crease highlight
    ctx.save();
    drawRoundedRectPath(ctx, dx, dy, drawW, drawH, 12);
    ctx.strokeStyle = 'rgba(255, 248, 240, 0.18)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  } else {
    // Elegant cloth-bound typographic cover fallback
    const drawW = 286;
    const drawH = 416;
    const dx = (512 - drawW) / 2;
    const dy = (512 - drawH) / 2;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 12;
    drawRoundedRectPath(ctx, dx, dy, drawW, drawH, 14);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundedRectPath(ctx, dx + 16, dy + 16, drawW - 32, drawH - 32, 8);
    ctx.strokeStyle = 'rgba(255, 245, 225, 0.42)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#faf5ec';
    ctx.font = '700 26px "Plus Jakarta Sans", -apple-system, sans-serif';
    ctx.textAlign = 'center';
    const words = (book.title || 'Shelf').split(/\s+/);
    const lines: string[] = [];
    let currentLine = '';
    for (const w of words) {
      const test = currentLine ? `${currentLine} ${w}` : w;
      if (test.length > 16 && currentLine) {
        lines.push(currentLine);
        currentLine = w;
      } else {
        currentLine = test;
      }
      if (lines.length >= 4) break;
    }
    if (currentLine && lines.length < 4) lines.push(currentLine);

    const startY = 230 - ((lines.length - 1) * 32) / 2;
    lines.forEach((line, idx) => {
      ctx.fillText(line, 256, startY + idx * 34, drawW - 56);
    });

    if (book.author) {
      ctx.fillStyle = 'rgba(250, 245, 236, 0.78)';
      ctx.font = '500 18px "Plus Jakarta Sans", -apple-system, sans-serif';
      ctx.fillText(book.author, 256, dy + drawH - 42, drawW - 56);
    }
    ctx.restore();
  }

  const blobUrl = await new Promise<string>((resolve) => {
    canvas.toBlob(
      (b) => {
        if (b) {
          resolve(URL.createObjectURL(b));
        } else {
          resolve('./icon-512.png?v=2.9.0');
        }
      },
      'image/png',
      0.92
    );
  });

  artworkBlobUrlCache.set(cacheKey, blobUrl);
  return blobUrl;
}

export interface LiveActivityUpdateParams {
  enabled: boolean;
  book: SavedBook | null;
  mode: 'timer' | 'stopwatch';
  isRunning: boolean;
  elapsedSeconds: number;
  timerGoalSeconds: number;
  onRemoteToggleRun?: (shouldRun: boolean) => void;
}

class LiveReadingActivityManager {
  private audioEl: HTMLAudioElement | null = null;
  private isActive = false;
  private lastArtworkSrc = './icon-512.png?v=2.9.0';
  private lastBookKey = '';
  private lastMetadataTextKey = '';
  private lastPositionSyncMs = 0;
  private lastAndroidNotifSyncMs = 0;
  private remoteToggleCallback: ((shouldRun: boolean) => void) | null = null;

  private ensureAudioElement(): HTMLAudioElement | null {
    if (typeof document === 'undefined') return null;
    if (this.audioEl) return this.audioEl;

    const el = document.createElement('audio');
    el.src = getOrCreateKeepaliveWavUrl();
    el.loop = true;
    el.preload = 'auto';
    el.volume = 0.02;
    el.setAttribute('playsinline', 'true');
    el.setAttribute('webkit-playsinline', 'true');
    el.style.display = 'none';
    document.body.appendChild(el);
    this.audioEl = el;
    return el;
  }

  /**
   * Call synchronously inside a user click/tap gesture (Start Timer / Stopwatch / Resume)
   * so iOS Safari & Home Screen WebKit immediately grant background audio & Lock Screen MediaSession!
   */
  public unlockFromUserGesture(enabled: boolean): void {
    if (!enabled) return;
    const el = this.ensureAudioElement();
    if (!el) return;
    if (el.paused) {
      el.play().catch(() => {
        // Ignore if autoplay blocked outside gesture
      });
    }
  }

  private registerMediaActionHandlers(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', () => {
        const el = this.ensureAudioElement();
        el?.play().catch(() => {});
        this.remoteToggleCallback?.(true);
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        this.audioEl?.pause();
        this.remoteToggleCallback?.(false);
      });
      // Disable Lock Screen scrubbing so pocket touches cannot alter logged reading time!
      const blockedActions: MediaSessionAction[] = [
        'seekbackward',
        'seekforward',
        'seekto',
        'previoustrack',
        'nexttrack'
      ];
      for (const act of blockedActions) {
        try {
          navigator.mediaSession.setActionHandler(act, null);
        } catch {
          // unsupported action on platform
        }
      }
    } catch {
      // ignore
    }
  }

  public sync(params: LiveActivityUpdateParams): void {
    this.remoteToggleCallback = params.onRemoteToggleRun ?? null;

    if (!params.enabled || !params.book) {
      if (this.isActive) {
        this.stop();
      }
      return;
    }

    this.isActive = true;
    const el = this.ensureAudioElement();
    if (el) {
      if (params.isRunning && el.paused) {
        el.play().catch(() => {});
      } else if (!params.isRunning && !el.paused) {
        el.pause();
      }
    }

    this.registerMediaActionHandlers();

    const book = params.book;
    const bookKey = `${book.id ?? book.title}:${book.coverUrl || ''}`;
    if (bookKey !== this.lastBookKey) {
      this.lastBookKey = bookKey;
      void getOrCreateLockScreenArtworkUrl(book).then((artUrl) => {
        if (this.lastBookKey === bookKey && this.isActive) {
          this.lastArtworkSrc = artUrl;
          this.lastMetadataTextKey = ''; // force metadata refresh with crisp cover artwork
          this.applyMediaMetadata(params);
        }
      });
    }

    this.applyMediaMetadata(params);
    this.applyPositionState(params);

    if (isAndroidPlatform()) {
      this.syncAndroidOngoingProgressNotification(params);
    }
  }

  private applyMediaMetadata(params: LiveActivityUpdateParams): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !params.book) return;
    const book = params.book;
    const isAndroid = isAndroidPlatform();

    let subtitle: string;
    if (isAndroid) {
      // On Android Material You card, show live remaining/elapsed minute summary right in subtitle too!
      if (params.mode === 'timer') {
        const remMin = Math.max(0, Math.ceil((params.timerGoalSeconds - params.elapsedSeconds) / 60));
        subtitle = `${params.isRunning ? '⏳' : '⏸'} ${remMin}m left · ${book.author || 'Shelf'}`;
      } else {
        const elMin = Math.floor(params.elapsedSeconds / 60);
        subtitle = `${params.isRunning ? '⏱️' : '⏸'} ${elMin}m read · ${book.author || 'Shelf'}`;
      }
    } else {
      // On iOS Lock Screen & Dynamic Island, iOS natively ticks exact MM:SS & -MM:SS on the progress bar!
      if (params.mode === 'timer') {
        const goalMin = Math.max(1, Math.round(params.timerGoalSeconds / 60));
        subtitle = `${book.author || 'Reading'} · ${goalMin}m Timer`;
      } else {
        subtitle = `${book.author || 'Reading'} · Stopwatch`;
      }
    }

    const metaKey = `${book.title}|${subtitle}|${this.lastArtworkSrc}`;
    if (metaKey !== this.lastMetadataTextKey) {
      this.lastMetadataTextKey = metaKey;
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: book.title || 'Reading Session',
          artist: subtitle,
          album: 'Shelf',
          artwork: [
            {
              src: this.lastArtworkSrc,
              sizes: '512x512',
              type: 'image/png'
            }
          ]
        });
      } catch {
        // ignore
      }
    }

    try {
      navigator.mediaSession.playbackState = params.isRunning ? 'playing' : 'paused';
    } catch {
      // ignore
    }
  }

  private applyPositionState(params: LiveActivityUpdateParams): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (typeof navigator.mediaSession.setPositionState !== 'function') return;

    const now = Date.now();
    // Sync position state every ~1.5s or immediately when paused/resumed
    if (params.isRunning && now - this.lastPositionSyncMs < 1400) return;
    this.lastPositionSyncMs = now;

    try {
      const duration =
        params.mode === 'timer'
          ? Math.max(1, params.timerGoalSeconds)
          : Math.max(3600, Math.ceil((params.elapsedSeconds + 600) / 1800) * 1800);
      const position = Math.min(duration, Math.max(0, params.elapsedSeconds));
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: params.isRunning ? 1 : 0,
        position
      });
    } catch {
      // ignore transient range errors
    }
  }

  private syncAndroidOngoingProgressNotification(params: LiveActivityUpdateParams): void {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;

    const now = Date.now();
    if (params.isRunning && now - this.lastAndroidNotifSyncMs < 15000) return;
    this.lastAndroidNotifSyncMs = now;

    const bookTitle = params.book?.title || 'Book';
    let body: string;
    if (params.mode === 'timer') {
      const remSec = Math.max(0, params.timerGoalSeconds - params.elapsedSeconds);
      const frac =
        params.timerGoalSeconds > 0
          ? Math.min(1, Math.max(0, params.elapsedSeconds / params.timerGoalSeconds))
          : 0;
      const bar = buildTextProgressBar(1 - frac, 10);
      body = `${params.isRunning ? '⏳' : '⏸ Paused ·'} ${formatCompactClock(remSec)} left  ${bar}`;
    } else {
      body = `${params.isRunning ? '⏱️ Reading ·' : '⏸ Paused ·'} ${formatCompactClock(params.elapsedSeconds)} elapsed`;
    }

    void navigator.serviceWorker.getRegistration().then((reg) => {
      if (!reg || !('showNotification' in reg)) return;
      reg
        .showNotification(`📖 ${bookTitle}`, {
          body,
          icon: this.lastArtworkSrc || './icon-192.png?v=2.9.0',
          tag: ANDROID_LIVE_TAG,
          silent: true,
          data: { url: './' }
        })
        .catch(() => {});
    });
  }

  public stop(): void {
    this.isActive = false;
    this.lastMetadataTextKey = '';
    this.lastPositionSyncMs = 0;
    this.lastAndroidNotifSyncMs = 0;

    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
      } catch {
        // ignore
      }
    }

    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'none';
        navigator.mediaSession.metadata = null;
      } catch {
        // ignore
      }
    }

    if (isAndroidPlatform() && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.getRegistration().then(async (reg) => {
        if (!reg || typeof reg.getNotifications !== 'function') return;
        const active = await reg.getNotifications({ tag: ANDROID_LIVE_TAG }).catch(() => []);
        for (const n of active) {
          n.close();
        }
      });
    }
  }
}

export const liveReadingActivity = new LiveReadingActivityManager();
