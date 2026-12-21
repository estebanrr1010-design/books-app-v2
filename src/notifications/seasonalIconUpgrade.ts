import { SMART_PUSH_WORKER_URL } from './notificationManager';
import type { BookPageEntry, BookReadingSession, SavedBook, ShelfCollection } from '../db';

export const CURRENT_HOLIDAY_ICON_ID = '2026-holiday-v1';
const ICON_SEASON_STORAGE_KEY = 'books_installed_icon_season_v1';
const SAFARI_XFER_SESSION_KEY = 'books_safari_pending_xfer_v1';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface ShelfBackupPayload {
  app?: string;
  backupFormatVersion?: number;
  appVersion?: string;
  exportedAt?: number;
  prefs?: {
    theme?: 'dark' | 'light';
    bookTiltEnabled?: boolean;
    activeShelfId?: number;
  };
  shelves?: ShelfCollection[];
  books: SavedBook[];
  entries?: BookPageEntry[];
  sessions?: BookReadingSession[];
}

export interface GeneratedTransferCredentials {
  code: string;
  keyBytes: Uint8Array<ArrayBuffer>;
  keyB64: string;
  token: string;
  reinstallUrl: string;
}

export function getInstalledIconSeasonId(): string {
  if (typeof window === 'undefined') return CURRENT_HOLIDAY_ICON_ID;
  try {
    return localStorage.getItem(ICON_SEASON_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function markInstalledIconSeasonDone(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(ICON_SEASON_STORAGE_KEY, CURRENT_HOLIDAY_ICON_ID);
  } catch {
    // ignore storage errors
  }
}

function bytesToB64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return window
    .btoa(bin)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function b64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const b64 = (b64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(b64);
  const buf = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

export function getCanonicalAppBaseUrl(): string {
  if (typeof window === 'undefined') return 'https://estebanrr1010-design.github.io/books-app-v2/';
  const cleanPath = `${window.location.origin}${window.location.pathname}`;
  return cleanPath.endsWith('/') ? cleanPath : cleanPath.replace(/\/[^/]*$/, '/');
}

export function generateTransferCredentials(): GeneratedTransferCredentials {
  const randCodeBytes = new Uint8Array(6);
  crypto.getRandomValues(randCodeBytes);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += CODE_ALPHABET[randCodeBytes[i] % CODE_ALPHABET.length];
  }

  const keyBuf = new ArrayBuffer(16);
  const keyBytes = new Uint8Array(keyBuf);
  crypto.getRandomValues(keyBytes);
  const keyB64 = bytesToB64Url(keyBytes);
  const token = `${code}.${keyB64}`;
  const reinstallUrl = `${getCanonicalAppBaseUrl()}?xfer=${token}`;

  return { code, keyBytes, keyB64, token, reinstallUrl };
}

export function copyTextImmediateFromGesture(text: string): Promise<boolean> {
  // 1. Synchronous execCommand fallback first while strictly inside iOS user gesture
  let syncCopied = false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    syncCopied = document.execCommand('copy');
    document.body.removeChild(ta);
  } catch {
    syncCopied = false;
  }

  // 2. Modern navigator.clipboard API (invoked synchronously inside gesture)
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => syncCopied);
  }
  return Promise.resolve(syncCopied);
}

export function triggerDirectJsonDownload(jsonStr: string, fileName: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 8000);
}

async function maybeGzipCompress(rawBytes: Uint8Array<ArrayBuffer>): Promise<{
  flag: number;
  bytes: Uint8Array<ArrayBuffer>;
}> {
  if (typeof CompressionStream === 'undefined') {
    return { flag: 0, bytes: rawBytes };
  }
  try {
    const cs = new CompressionStream('gzip');
    const stream = new Blob([rawBytes]).stream().pipeThrough(cs);
    const ab = await new Response(stream).arrayBuffer();
    return { flag: 1, bytes: new Uint8Array(ab) };
  } catch {
    return { flag: 0, bytes: rawBytes };
  }
}

async function maybeGzipDecompress(
  flag: number,
  payloadBytes: Uint8Array<ArrayBuffer>
): Promise<Uint8Array<ArrayBuffer>> {
  if (flag !== 1) return payloadBytes;
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Gzip decompression is not supported in this browser.');
  }
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([payloadBytes]).stream().pipeThrough(ds);
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

export async function uploadEncryptedShelfTransfer(
  jsonStr: string,
  creds: GeneratedTransferCredentials
): Promise<{ ok: boolean; error?: string }> {
  try {
    const encoded = new TextEncoder().encode(jsonStr);
    const rawBuf = new ArrayBuffer(encoded.byteLength);
    const rawBytes = new Uint8Array(rawBuf);
    rawBytes.set(encoded);

    const { flag, bytes: bodyToEncrypt } = await maybeGzipCompress(rawBytes);

    const ivBuf = new ArrayBuffer(12);
    const iv = new Uint8Array(ivBuf);
    crypto.getRandomValues(iv);

    const aesKey = await crypto.subtle.importKey(
      'raw',
      creds.keyBytes,
      { name: 'AES-GCM' },
      false,
      ['encrypt']
    );
    const cipherAb = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      aesKey,
      bodyToEncrypt
    );
    const cipherBytes = new Uint8Array(cipherAb);

    const packetBuf = new ArrayBuffer(1 + 12 + cipherBytes.byteLength);
    const packet = new Uint8Array(packetBuf);
    packet[0] = flag;
    packet.set(iv, 1);
    packet.set(cipherBytes, 13);

    const res = await fetch(
      `${SMART_PUSH_WORKER_URL}/api/transfer?code=${encodeURIComponent(creds.code)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: packet
      }
    );

    if (!res.ok) {
      return { ok: false, error: 'Could not upload encrypted transfer snapshot.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Encryption or network error while preparing transfer.' };
  }
}

export function parseTransferTokenFromInput(
  rawInput: string
): { code: string; keyB64: string; fullToken: string } | null {
  if (!rawInput) return null;
  const trimmed = rawInput.trim();
  const match = trimmed.match(/([A-HJ-NP-Z2-9]{6,10})\.([A-Za-z0-9_-]{20,26})/i);
  if (!match) return null;
  const code = match[1].toUpperCase();
  const keyB64 = match[2];
  return { code, keyB64, fullToken: `${code}.${keyB64}` };
}

export async function downloadAndDecryptShelfTransfer(
  rawTokenOrUrl: string
): Promise<{
  ok: boolean;
  code?: string;
  payload?: ShelfBackupPayload;
  error?: string;
}> {
  const parsedToken = parseTransferTokenFromInput(rawTokenOrUrl);
  if (!parsedToken) {
    return {
      ok: false,
      error: 'No valid Shelf transfer link or code found — copy the link from your old app or choose the .json backup file.'
    };
  }

  try {
    const res = await fetch(
      `${SMART_PUSH_WORKER_URL}/api/transfer?code=${encodeURIComponent(parsedToken.code)}`,
      { cache: 'no-store' }
    );
    if (res.status === 404) {
      return {
        ok: false,
        error: 'Transfer snapshot expired or was already used — please restore using your downloaded .json backup file.'
      };
    }
    if (!res.ok) {
      return { ok: false, error: 'Could not download transfer snapshot.' };
    }

    const packetAb = await res.arrayBuffer();
    if (packetAb.byteLength < 16) {
      return { ok: false, error: 'Corrupted transfer snapshot.' };
    }

    const packet = new Uint8Array(packetAb);
    const flag = packet[0];
    const ivBuf = packetAb.slice(1, 13);
    const cipherBuf = packetAb.slice(13);

    const keyBytes = b64UrlToBytes(parsedToken.keyB64);
    const aesKey = await crypto.subtle.importKey(
      'raw',
      keyBytes,
      { name: 'AES-GCM' },
      false,
      ['decrypt']
    );

    const plainAb = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(ivBuf) },
      aesKey,
      cipherBuf
    );
    const decompressed = await maybeGzipDecompress(flag, new Uint8Array(plainAb));
    const jsonText = new TextDecoder().decode(decompressed);
    const payload = JSON.parse(jsonText) as ShelfBackupPayload;

    if (!payload || !Array.isArray(payload.books)) {
      return { ok: false, error: 'Decrypted backup did not contain a valid Shelf library.' };
    }

    return { ok: true, code: parsedToken.code, payload };
  } catch {
    return {
      ok: false,
      error: 'Could not decrypt transfer link — make sure the entire link or code was pasted, or choose your .json backup file.'
    };
  }
}

export async function markTransferCompletedOnServer(code: string): Promise<void> {
  if (!code) return;
  try {
    await fetch(
      `${SMART_PUSH_WORKER_URL}/api/transfer-complete?code=${encodeURIComponent(code)}`,
      { method: 'POST' }
    );
  } catch {
    // non-blocking cleanup; KV 24h TTL auto-deletes regardless
  }
}

export function captureIncomingSafariTransferToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const xfer = params.get('xfer');
    if (xfer) {
      const parsed = parseTransferTokenFromInput(xfer);
      if (parsed) {
        sessionStorage.setItem(SAFARI_XFER_SESSION_KEY, parsed.fullToken);
        // Clean ?xfer=... from the URL bar so Safari "Add to Home Screen" bookmarks the clean canonical start_url!
        window.history.replaceState(null, '', getCanonicalAppBaseUrl());
        return parsed.fullToken;
      }
    }
    return sessionStorage.getItem(SAFARI_XFER_SESSION_KEY);
  } catch {
    return null;
  }
}

export function clearSafariTransferSession(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(SAFARI_XFER_SESSION_KEY);
  } catch {
    // ignore
  }
}
