import React, { useState, useRef, useCallback } from 'react';
import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  GlobalHistogramBinarizer,
  HybridBinarizer,
  MultiFormatReader
} from '@zxing/library';
import { HTMLCanvasElementLuminanceSource } from '@zxing/browser';
import { audioManager } from '../audio/SoundSystem';
import {
  isValidBookBarcode,
  lookupBookByIsbn,
  searchBooksByQuery,
  type ResolvedBookData
} from '../books/bookUtils';
import type { BindingFinish, ReadingStatus, SavedBook } from '../db';
import { SpineScannerModal } from './SpineScannerModal';

function hasValidBarcodeChecksum(code: string): boolean {
  if (code.length === 13 && /^\d{13}$/.test(code)) {
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      sum += parseInt(code[i], 10) * (i % 2 === 0 ? 1 : 3);
    }
    const check = (10 - (sum % 10)) % 10;
    return check === parseInt(code[12], 10);
  }
  if (code.length === 12 && /^\d{12}$/.test(code)) {
    let sum = 0;
    for (let i = 0; i < 11; i++) {
      sum += parseInt(code[i], 10) * (i % 2 === 0 ? 3 : 1);
    }
    const check = (10 - (sum % 10)) % 10;
    return check === parseInt(code[11], 10);
  }
  if (code.length === 10 && /^\d{9}[\dX]$/.test(code)) {
    let sum = 0;
    for (let i = 0; i < 9; i++) {
      sum += (10 - i) * parseInt(code[i], 10);
    }
    const last = code[9] === 'X' ? 10 : parseInt(code[9], 10);
    return (sum + last) % 11 === 0;
  }
  return false;
}

function extractValidIsbnFromFreeText(text: string): string | null {
  if (!text) return null;
  // Normalize common OCR digit confusions inside numeric clusters
  const normalized = text
    .replace(/[–—−]/g, '-')
    .replace(/ISBN[-:\s]*/gi, ' ISBN ');

  // Match 13-digit 978 / 979 sequences with optional hyphens or spaces (e.g. "979-13-88015-46-5" or "9 791388 015465")
  const eanMatches = normalized.match(/9\s*7\s*[89](?:[-\s]*\d){10}/g) || [];
  for (const m of eanMatches) {
    const digits = m.replace(/\D/g, '');
    if (digits.length === 13 && hasValidBarcodeChecksum(digits)) {
      return digits;
    }
  }

  // Match 10-digit ISBN-10 following "ISBN"
  const isbn10Matches = normalized.match(/ISBN\s*([0-9][-\s0-9]{8,13}[0-9Xx])/gi) || [];
  for (const m of isbn10Matches) {
    const clean = m.replace(/^ISBN\s*/i, '').replace(/[^0-9X]/gi, '').toUpperCase();
    if ((clean.length === 10 || clean.length === 13) && hasValidBarcodeChecksum(clean)) {
      return clean;
    }
  }
  return null;
}

function createConfiguredZxingReader(): MultiFormatReader {
  const hints = new Map();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.UPC_A,
    BarcodeFormat.UPC_E,
    BarcodeFormat.CODE_128
  ]);
  hints.set(DecodeHintType.TRY_HARDER, true);
  const reader = new MultiFormatReader();
  reader.setHints(hints);
  return reader;
}

function enhanceBarcodeCanvas(srcCanvas: HTMLCanvasElement, dstCanvas: HTMLCanvasElement) {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  dstCanvas.width = w;
  dstCanvas.height = h;
  const ctx = dstCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || w < 16 || h < 16) return;
  ctx.drawImage(srcCanvas, 0, 0);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  // 1. Extract luminance plane
  const lum = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    lum[p] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  }

  // 2. O(W*H) vertical box-average (±radiusY along vertical barcode bars) eliminates camera noise,
  // paper grain, and JPEG blocks by 5x WITHOUT blurring horizontal bar transitions!
  const radiusY = Math.max(4, Math.min(14, Math.round(h * 0.01)));
  const colSums = new Int32Array(w);
  const vAvg = new Float32Array(w * h);

  // Initialize prefix window for y = 0 (rows 0..radiusY)
  const initMaxY = Math.min(h - 1, radiusY);
  for (let yy = 0; yy <= initMaxY; yy++) {
    const rowOff = yy * w;
    for (let x = 0; x < w; x++) {
      colSums[x] += lum[rowOff + x];
    }
  }

  for (let y = 0; y < h; y++) {
    const yTop = Math.max(0, y - radiusY);
    const yBot = Math.min(h - 1, y + radiusY);
    const count = yBot - yTop + 1;
    const invCount = 1 / count;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      vAvg[rowOff + x] = colSums[x] * invCount;
    }
    // Slide vertical window from y to y + 1
    const nextAddY = y + 1 + radiusY;
    const prevRemY = y - radiusY;
    if (nextAddY < h) {
      const addOff = nextAddY * w;
      for (let x = 0; x < w; x++) colSums[x] += lum[addOff + x];
    }
    if (prevRemY >= 0) {
      const remOff = prevRemY * w;
      for (let x = 0; x < w; x++) colSums[x] -= lum[remOff + x];
    }
  }

  // 3. 1D Horizontal Unsharp Deconvolution across bar transitions so soft-focus 1-module EAN-13 bars snap razor-sharp
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const c = vAvg[rowOff + x];
      const xm3 = vAvg[rowOff + Math.max(0, x - 3)];
      const xm2 = vAvg[rowOff + Math.max(0, x - 2)];
      const xp2 = vAvg[rowOff + Math.min(w - 1, x + 2)];
      const xp3 = vAvg[rowOff + Math.min(w - 1, x + 3)];
      const blurH = (xm3 + xm2 + c + xp2 + xp3) * 0.2;
      const sharp = Math.max(0, Math.min(255, Math.round(c + (c - blurH) * 2.25)));
      const di = (rowOff + x) * 4;
      d[di] = sharp;
      d[di + 1] = sharp;
      d[di + 2] = sharp;
    }
  }

  ctx.putImageData(imgData, 0, 0);
}

function tryZxingDecodeCanvas(reader: MultiFormatReader, canvas: HTMLCanvasElement): string | null {
  if (canvas.width < 20 || canvas.height < 12) return null;
  const lumSource = new HTMLCanvasElementLuminanceSource(canvas);

  try {
    const res = reader.decodeWithState(new BinaryBitmap(new GlobalHistogramBinarizer(lumSource)));
    const valid = isValidBookBarcode(res.getText());
    if (valid && hasValidBarcodeChecksum(valid)) return valid;
  } catch {
    // continue
  }

  try {
    const res = reader.decodeWithState(new BinaryBitmap(new HybridBinarizer(lumSource)));
    const valid = isValidBookBarcode(res.getText());
    if (valid && hasValidBarcodeChecksum(valid)) return valid;
  } catch {
    // continue
  }

  return null;
}

interface NativeBarcodeDetector {
  detect(image: ImageBitmapSource): Promise<Array<{ rawValue: string }>>;
}

function createNativeBarcodeDetector(): NativeBarcodeDetector | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const DetectorCtor = (window as any).BarcodeDetector;
  if (!DetectorCtor) return null;
  try {
    return new DetectorCtor({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128']
    });
  } catch {
    try {
      return new DetectorCtor();
    } catch {
      return null;
    }
  }
}

export interface AddBookSavePayload {
  resolvedBook: ResolvedBookData;
  pageCount: number;
  format: string;
  bindingFinish: BindingFinish;
  readingStatus: ReadingStatus;
  rating: number;
  personalNotes: string;
  spineUrl?: string;
  spineDominantColor?: string;
}

export interface EditBookSavePayload {
  bookId: number;
  title: string;
  author: string;
  isbn: string;
  pageCount: number;
  format: string;
  readingStatus: ReadingStatus;
  rating: number;
  personalNotes: string;
  review: string;
  spineUrl?: string;
  spineDominantColor?: string;
}

interface AddBookModalProps {
  isOpen: boolean;
  isLight: boolean;
  isMobile: boolean;
  uiPillBorder: string;
  bookToEdit?: SavedBook | null;
  onClose: () => void;
  onSaveBook: (payload: AddBookSavePayload) => Promise<void>;
  onUpdateBook?: (payload: EditBookSavePayload) => Promise<void>;
}

export function AddBookModal(props: AddBookModalProps) {
  if (!props.isOpen) return null;
  const modalKey =
    props.bookToEdit?.id !== undefined ? `edit-book-${props.bookToEdit.id}` : 'add-new-book';
  return <AddBookModalInner key={modalKey} {...props} />;
}

function AddBookModalInner({
  isLight,
  isMobile,
  uiPillBorder,
  bookToEdit = null,
  onClose,
  onSaveBook,
  onUpdateBook
}: AddBookModalProps) {
  const isEditMode = Boolean(bookToEdit && bookToEdit.id !== undefined);

  const [isDecodingPhoto, setIsDecodingPhoto] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [queryInput, setQueryInput] = useState(() => bookToEdit?.isbn || '');
  const [searchResults, setSearchResults] = useState<ResolvedBookData[]>([]);
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [resolvedBook, setResolvedBook] = useState<ResolvedBookData | null>(null);

  const [fallbackPages, setFallbackPages] = useState<string>(() =>
    bookToEdit?.pageCount ? String(bookToEdit.pageCount) : ''
  );
  const [fallbackFormat, setFallbackFormat] = useState<string>(
    () => bookToEdit?.format || 'Paperback'
  );
  const [readingStatus, setReadingStatus] = useState<'reading' | 'finished' | 'unread'>(() => {
    const raw = bookToEdit?.readingStatus;
    if (raw === 'finished' || raw === 'unread' || raw === 'reading') return raw;
    return 'reading';
  });
  const [rating, setRating] = useState<number>(() => bookToEdit?.rating ?? 5);
  const [userReview, setUserReview] = useState<string>(() => bookToEdit?.personalNotes || '');
  const [bookDescription, setBookDescription] = useState<string>(() => {
    const raw = bookToEdit?.review || '';
    return raw === 'No publisher synopsis recorded.' ? '' : raw;
  });
  const [scannedSpineUrl, setScannedSpineUrl] = useState<string | undefined>(
    () => bookToEdit?.spineUrl
  );
  const [scannedSpineColor, setScannedSpineColor] = useState<string | undefined>(undefined);
  const [isSpineModalOpen, setIsSpineModalOpen] = useState(false);

  const [showManualCreate, setShowManualCreate] = useState(false);
  const [customTitle, setCustomTitle] = useState<string>(() => bookToEdit?.title || '');
  const [customAuthor, setCustomAuthor] = useState<string>(() => bookToEdit?.author || '');
  const [customIsbn, setCustomIsbn] = useState<string>(() => bookToEdit?.isbn || '');

  const photoInputRef = useRef<HTMLInputElement>(null!);

  const performIsbnLookup = useCallback(async (isbnToLookup: string) => {
    const clean = isbnToLookup.replace(/[^0-9X]/gi, '').trim();
    if (!clean) return;

    setIsLookingUp(true);
    setStatusMsg(null);
    setResolvedBook(null);
    setSearchResults([]);
    setShowManualCreate(false);

    try {
      const found = await lookupBookByIsbn(clean);
      if (found) {
        setResolvedBook(found);
        setCustomTitle(found.title);
        setCustomAuthor(found.author);
        setCustomIsbn(found.isbn);
        setFallbackPages(found.pageCount ? String(found.pageCount) : '320');
        setFallbackFormat(found.format || 'Paperback');
      } else {
        setStatusMsg('Edition not found — enter title below.');
        setShowManualCreate(true);
      }
    } catch {
      setStatusMsg('Lookup unavailable — enter title below.');
      setShowManualCreate(true);
    } finally {
      setIsLookingUp(false);
    }
  }, []);

  const handleSmartLookup = async () => {
    const trimmed = queryInput.trim();
    if (!trimmed) return;
    audioManager.playButtonHum();

    const digitsOnly = trimmed.replace(/^isbn[:\s-]*/i, '').replace(/[-\s]/g, '');
    if (/^\d{9}[\dXx]?$|^\d{12,13}$/.test(digitsOnly)) {
      await performIsbnLookup(digitsOnly);
      return;
    }

    // Otherwise search by title / author
    setIsLookingUp(true);
    setStatusMsg(null);
    setResolvedBook(null);
    setShowManualCreate(false);
    try {
      const results = await searchBooksByQuery(trimmed);
      setSearchResults(results);
      if (results.length === 0) {
        setStatusMsg('No matches — enter details manually below.');
        setShowManualCreate(true);
      }
    } catch {
      setStatusMsg('Search unavailable — enter details manually.');
      setShowManualCreate(true);
    } finally {
      setIsLookingUp(false);
    }
  };

  // Detect ISBN directly from a snapped/chosen photo!
  const handleBarcodePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsDecodingPhoto(true);
    setStatusMsg(null);

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result));
        fr.onerror = reject;
        fr.readAsDataURL(file);
      });

      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = dataUrl;
      });

      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;

      const nativeDetector = createNativeBarcodeDetector();
      if (nativeDetector) {
        try {
          const hits = await nativeDetector.detect(img);
          for (const h of hits) {
            const valid = isValidBookBarcode(h.rawValue || '');
            if (valid && hasValidBarcodeChecksum(valid)) {
              audioManager.playScanSuccess();
              setQueryInput(valid);
              await performIsbnLookup(valid);
              setIsDecodingPhoto(false);
              return;
            }
          }
        } catch {
          // continue to ZXing passes
        }
      }

      const zxingReader = createConfiguredZxingReader();
      const cropCv = document.createElement('canvas');
      const workCv = document.createElement('canvas');
      const enhCv = document.createElement('canvas');

      // Sub-regions ensure small corner barcodes on full back-cover photos (like bottom-right Spanish EAN-13 blocks)
      // fill the scanlines cleanly instead of getting drowned out by cover artwork or library stickers!
      const regions: Array<{ x: number; y: number; w: number; h: number; scales: number[] }> = [
        { x: 0, y: 0, w: 1, h: 1, scales: [1500, 1000, 2100] },
        { x: 0, y: 0.42, w: 1, h: 0.58, scales: [1300, 900] },
        { x: 0.16, y: 0.45, w: 0.84, h: 0.53, scales: [1200, 820] },
        { x: 0, y: 0.45, w: 0.84, h: 0.53, scales: [1200, 820] },
        { x: 0.10, y: 0.18, w: 0.80, h: 0.64, scales: [1200] },
        { x: 0, y: 0, w: 1, h: 0.56, scales: [1200] }
      ];
      const rotations = [0, 90, 270, 180];

      for (const reg of regions) {
        const sx = Math.floor(reg.x * natW);
        const sy = Math.floor(reg.y * natH);
        const sWidth = Math.max(40, Math.floor(reg.w * natW));
        const sHeight = Math.max(40, Math.floor(reg.h * natH));

        // Also test native browser BarcodeDetector on cropped sub-regions!
        if (nativeDetector && (reg.x > 0 || reg.y > 0 || reg.w < 1 || reg.h < 1)) {
          cropCv.width = Math.min(1400, sWidth);
          cropCv.height = Math.max(40, Math.round((sHeight / sWidth) * cropCv.width));
          const cCtx = cropCv.getContext('2d');
          if (cCtx) {
            cCtx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, cropCv.width, cropCv.height);
            try {
              const hits = await nativeDetector.detect(cropCv);
              for (const h of hits) {
                const valid = isValidBookBarcode(h.rawValue || '');
                if (valid && hasValidBarcodeChecksum(valid)) {
                  audioManager.playScanSuccess();
                  setQueryInput(valid);
                  await performIsbnLookup(valid);
                  setIsDecodingPhoto(false);
                  return;
                }
              }
            } catch {
              // continue
            }
          }
        }

        for (const rot of rotations) {
          // Skip 180/270 on secondary sub-crops after 0/90 to keep scans snappy while checking all 4 angles on key regions
          if ((rot === 180 || rot === 270) && reg.scales.length === 1) continue;

          for (const maxDim of reg.scales) {
            const ratio = Math.min(1.6, maxDim / Math.max(sWidth, sHeight));
            const sw = Math.max(60, Math.round(sWidth * ratio));
            const sh = Math.max(60, Math.round(sHeight * ratio));

            const odd = rot === 90 || rot === 270;
            workCv.width = odd ? sh : sw;
            workCv.height = odd ? sw : sh;
            const ctx = workCv.getContext('2d', { willReadFrequently: true })!;
            if (rot === 0) {
              ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, sw, sh);
            } else {
              ctx.save();
              ctx.translate(workCv.width / 2, workCv.height / 2);
              ctx.rotate((rot * Math.PI) / 180);
              ctx.drawImage(img, sx, sy, sWidth, sHeight, -sw / 2, -sh / 2, sw, sh);
              ctx.restore();
            }

            const hit = tryZxingDecodeCanvas(zxingReader, workCv);
            if (hit) {
              audioManager.playScanSuccess();
              setQueryInput(hit);
              await performIsbnLookup(hit);
              setIsDecodingPhoto(false);
              return;
            }

            enhanceBarcodeCanvas(workCv, enhCv);
            const enhHit = tryZxingDecodeCanvas(zxingReader, enhCv);
            if (enhHit) {
              audioManager.playScanSuccess();
              setQueryInput(enhHit);
              await performIsbnLookup(enhHit);
              setIsDecodingPhoto(false);
              return;
            }
          }
        }
      }

      // Fallback: OCR printed "ISBN 978-..." / "979-..." digits right above/below the barcode if bars had glare or curvature!
      try {
        const Tesseract = await import('tesseract.js');
        const ocrScale = Math.min(1, 1500 / Math.max(natW, natH));
        workCv.width = Math.max(120, Math.round(natW * ocrScale));
        workCv.height = Math.max(120, Math.round(natH * ocrScale));
        const oCtx = workCv.getContext('2d', { willReadFrequently: true })!;
        oCtx.drawImage(img, 0, 0, workCv.width, workCv.height);
        enhanceBarcodeCanvas(workCv, enhCv);

        const ocrRes = await Tesseract.recognize(enhCv, 'eng');
        const ocrIsbn = extractValidIsbnFromFreeText(ocrRes?.data?.text || '');
        if (ocrIsbn) {
          audioManager.playScanSuccess();
          setQueryInput(ocrIsbn);
          await performIsbnLookup(ocrIsbn);
          setIsDecodingPhoto(false);
          return;
        }
      } catch {
        // ignore OCR fallback error
      }

      setStatusMsg('No barcode detected in photo — try closer or type ISBN below.');
    } catch {
      setStatusMsg('Could not read photo — type ISBN or title below.');
    } finally {
      setIsDecodingPhoto(false);
    }
  };

  const handleConfirm = async () => {
    if (isEditMode && bookToEdit?.id !== undefined && onUpdateBook) {
      const cleanTitle = customTitle.trim();
      if (!cleanTitle) return;
      await onUpdateBook({
        bookId: bookToEdit.id,
        title: cleanTitle,
        author: customAuthor.trim() || 'Unknown Author',
        isbn: customIsbn.trim(),
        pageCount: Math.max(1, parseInt(fallbackPages, 10) || bookToEdit.pageCount || 300),
        format: fallbackFormat || bookToEdit.format || 'Paperback',
        readingStatus,
        rating,
        personalNotes: userReview.trim(),
        review: bookDescription.trim(),
        spineUrl: scannedSpineUrl,
        spineDominantColor: scannedSpineColor
      });
      return;
    }

    const cleanDigits = (customIsbn || queryInput).replace(/[^0-9X]/gi, '').trim();
    let targetBook = resolvedBook;
    if (targetBook) {
      targetBook = {
        ...targetBook,
        title: customTitle.trim() || targetBook.title,
        author: customAuthor.trim() || targetBook.author,
        isbn: cleanDigits || targetBook.isbn
      };
    } else if (showManualCreate && customTitle.trim()) {
      targetBook = {
        title: customTitle.trim(),
        author: customAuthor.trim() || 'Unknown Author',
        isbn: cleanDigits,
        coverUrl: cleanDigits
          ? `https://covers.openlibrary.org/b/isbn/${cleanDigits}-M.jpg?default=false`
          : '',
        blurb: '',
        pageCount: parseInt(fallbackPages, 10) || 300,
        format: fallbackFormat
      };
    }
    if (!targetBook) return;

    const finalPageCount =
      parseInt(fallbackPages, 10) > 0
        ? parseInt(fallbackPages, 10)
        : targetBook.pageCount || 300;

    await onSaveBook({
      resolvedBook: targetBook,
      pageCount: finalPageCount,
      format: fallbackFormat || targetBook.format || 'Paperback',
      bindingFinish: 'auto',
      readingStatus,
      rating,
      personalNotes: userReview.trim(),
      spineUrl: scannedSpineUrl,
      spineDominantColor: scannedSpineColor
    });
  };

  const canSave = isEditMode
    ? customTitle.trim().length > 0
    : (resolvedBook !== null && (Boolean(resolvedBook.pageCount) || Boolean(fallbackPages))) ||
      (showManualCreate && customTitle.trim().length > 0);

  return (
    <div
      style={{
        position: 'fixed',
        top: 'var(--vv-top, 0px)',
        left: 0,
        right: 0,
        height: 'var(--vv-height, var(--app-height, 100dvh))',
        background: 'rgba(8, 6, 5, 0.72)',
        backdropFilter: 'blur(14px)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: isMobile ? 'flex-start' : 'center',
        zIndex: 1000,
        paddingTop: isMobile ? 'max(12px, calc(env(safe-area-inset-top, 0px) + 10px))' : '20px',
        paddingBottom: isMobile ? '12px' : '20px',
        paddingLeft: isMobile ? '14px' : '20px',
        paddingRight: isMobile ? '14px' : '20px',
        boxSizing: 'border-box'
      }}
    >
      <div
        className="seamless-glass-scroll"
        onFocusCapture={(e) => {
          const el = e.target as HTMLElement | null;
          if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return;
          window.setTimeout(() => {
            try {
              el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            } catch {
              el.scrollIntoView();
            }
          }, 140);
        }}
        style={{
          background: isLight ? 'rgba(28, 24, 21, 0.96)' : 'rgba(22, 19, 17, 0.95)',
          backdropFilter: 'blur(28px)',
          border: uiPillBorder,
          borderRadius: 24,
          padding: isMobile ? '18px 16px 26px' : '22px 24px',
          width: isMobile ? '100%' : '420px',
          maxHeight: isMobile
            ? 'calc(var(--vv-height, var(--app-height, 100dvh)) - env(safe-area-inset-top, 0px) - 24px)'
            : '86vh',
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          color: '#f5f0e8',
          boxShadow: '0 28px 64px rgba(0, 0, 0, 0.8), inset 0 1px 0 rgba(255, 248, 240, 0.14)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          boxSizing: 'border-box'
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 17, fontWeight: 700, color: '#f5f0e8' }}>
            {isEditMode ? 'Edit Book' : 'Add Book'}
          </span>
          <button
            onClick={() => {
              audioManager.playButtonHum();
              onClose();
            }}
            style={{
              background: 'rgba(255, 248, 240, 0.08)',
              border: '1px solid rgba(255, 248, 240, 0.15)',
              color: '#bfb6ab',
              width: 32,
              height: 32,
              borderRadius: '50%',
              cursor: 'pointer',
              fontSize: 14
            }}
          >
            ✕
          </button>
        </div>

        {!isEditMode && (
          <>
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleBarcodePhotoUpload}
              style={{ display: 'none' }}
            />

            {/* Single Photo Barcode Button */}
            <button
              type="button"
              disabled={isDecodingPhoto}
              onClick={() => {
                audioManager.playButtonHum();
                photoInputRef.current?.click();
              }}
              style={{
                width: '100%',
                padding: '12px 14px',
                background: 'rgba(132, 169, 140, 0.20)',
                color: '#d9ebe0',
                border: '1px solid rgba(132, 169, 140, 0.42)',
                borderRadius: 14,
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: 13.5,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8
              }}
            >
              <span style={{ fontSize: 16 }}>📷</span>
              <span>{isDecodingPhoto ? 'Reading Barcode…' : 'Photo of ISBN Barcode'}</span>
            </button>

            {/* Smart Unified ISBN / Title Search Input */}
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                placeholder="ISBN or Book Title…"
                value={queryInput}
                onChange={(e) => {
                  setQueryInput(e.target.value);
                  setResolvedBook(null);
                  setStatusMsg(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && queryInput.trim()) {
                    handleSmartLookup();
                  }
                }}
                style={{
                  flex: 1,
                  padding: '10px 12px',
                  background: 'rgba(255, 248, 240, 0.06)',
                  border: '1px solid rgba(255, 248, 240, 0.16)',
                  borderRadius: 12,
                  color: '#f5f0e8',
                  fontSize: '15px',
                  outline: 'none'
                }}
              />
              <button
                type="button"
                disabled={isLookingUp || !queryInput.trim()}
                onClick={handleSmartLookup}
                title="Search"
                style={{
                  width: 44,
                  background: 'rgba(255, 248, 240, 0.14)',
                  color: '#f5f0e8',
                  border: '1px solid rgba(255, 248, 240, 0.22)',
                  borderRadius: 12,
                  cursor: isLookingUp || !queryInput.trim() ? 'not-allowed' : 'pointer',
                  fontSize: 16
                }}
              >
                {isLookingUp ? '…' : '🔍'}
              </button>
            </div>
          </>
        )}

        {statusMsg && (
          <div
            style={{
              fontSize: 12,
              color: '#e5c1b8',
              background: 'rgba(214, 120, 105, 0.14)',
              border: '1px solid rgba(214, 120, 105, 0.28)',
              borderRadius: 10,
              padding: '7px 10px'
            }}
          >
            {statusMsg}
          </div>
        )}

        {/* Title Search Matches */}
        {searchResults.length > 0 && !resolvedBook && (
          <div
            className="seamless-glass-scroll"
            style={{
              maxHeight: 160,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 6
            }}
          >
            {searchResults.map((item, idx) => (
              <div
                key={`${item.isbn}-${idx}`}
                onClick={() => {
                  audioManager.playButtonHum();
                  if (item.isbn && (!item.pageCount || !item.customHeight || !item.blurb)) {
                    setQueryInput(item.isbn);
                    void performIsbnLookup(item.isbn);
                    return;
                  }
                  setResolvedBook(item);
                  setCustomTitle(item.title);
                  setCustomAuthor(item.author);
                  setCustomIsbn(item.isbn);
                  setFallbackPages(item.pageCount ? String(item.pageCount) : '320');
                  setFallbackFormat(item.format || 'Paperback');
                }}
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'center',
                  padding: '7px 10px',
                  borderRadius: 11,
                  cursor: 'pointer',
                  background: 'rgba(255, 248, 240, 0.05)',
                  border: '1px solid rgba(255, 248, 240, 0.10)'
                }}
              >
                {item.coverUrl ? (
                  <img
                    src={item.coverUrl}
                    alt=""
                    style={{ width: 28, height: 42, objectFit: 'cover', borderRadius: 4, background: '#2a2420' }}
                  />
                ) : (
                  <div style={{ width: 28, height: 42, borderRadius: 4, background: '#2a2420' }} />
                )}
                <div style={{ flex: 1, overflow: 'hidden' }}>
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: '#f5f0e8',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis'
                    }}
                  >
                    {item.title}
                  </div>
                  <div style={{ fontSize: 11, color: '#a89f94' }}>
                    {item.author}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Editable Book Details Card (Used for both Add Book & Edit Book!) */}
        {(isEditMode || resolvedBook || showManualCreate) && (
          <div
            style={{
              background: 'rgba(0, 0, 0, 0.24)',
              border: '1px solid rgba(255, 248, 240, 0.12)',
              borderRadius: 14,
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 10
            }}
          >
            {/* Cover Preview + Editable Title & Author */}
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
              {(isEditMode ? bookToEdit?.coverDataUrl || bookToEdit?.coverUrl : resolvedBook?.coverUrl) ? (
                <img
                  src={
                    (isEditMode
                      ? bookToEdit?.coverDataUrl || bookToEdit?.coverUrl
                      : resolvedBook?.coverUrl) || ''
                  }
                  alt="Cover"
                  style={{
                    width: 46,
                    height: 68,
                    objectFit: 'cover',
                    borderRadius: 6,
                    background: '#2a2420',
                    flexShrink: 0
                  }}
                />
              ) : null}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 0 }}>
                <input
                  type="text"
                  placeholder="Book Title *"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '7px 10px',
                    background: 'rgba(255, 248, 240, 0.07)',
                    border: '1px solid rgba(255, 248, 240, 0.16)',
                    borderRadius: 9,
                    color: '#f5f0e8',
                    fontSize: 13.5,
                    fontWeight: 600,
                    outline: 'none'
                  }}
                />
                <input
                  type="text"
                  placeholder="Author"
                  value={customAuthor}
                  onChange={(e) => setCustomAuthor(e.target.value)}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '7px 10px',
                    background: 'rgba(255, 248, 240, 0.07)',
                    border: '1px solid rgba(255, 248, 240, 0.16)',
                    borderRadius: 9,
                    color: '#e5ddd3',
                    fontSize: 12.5,
                    outline: 'none'
                  }}
                />
              </div>
            </div>

            {/* Pages, Format & ISBN */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: isEditMode ? '0.72fr 1.32fr 1.25fr' : '0.85fr 1.15fr',
                gap: 8
              }}
            >
              <input
                type="number"
                placeholder="Pages"
                value={fallbackPages}
                onChange={(e) => setFallbackPages(e.target.value)}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '7px 10px',
                  background: 'rgba(255, 248, 240, 0.07)',
                  border: '1px solid rgba(255, 248, 240, 0.16)',
                  borderRadius: 9,
                  color: '#f5f0e8',
                  fontSize: 13.5,
                  outline: 'none'
                }}
              />
              <select
                value={fallbackFormat}
                onChange={(e) => setFallbackFormat(e.target.value)}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '7px 8px',
                  background: '#221e1b',
                  border: '1px solid rgba(255, 248, 240, 0.16)',
                  borderRadius: 9,
                  color: '#f5f0e8',
                  fontSize: 13.5,
                  outline: 'none'
                }}
              >
                <option value="Paperback">Paperback</option>
                <option value="Hardcover">Hardcover</option>
              </select>
              {isEditMode && (
                <input
                  type="text"
                  placeholder="ISBN"
                  value={customIsbn}
                  onChange={(e) => setCustomIsbn(e.target.value)}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '7px 9px',
                    background: 'rgba(255, 248, 240, 0.07)',
                    border: '1px solid rgba(255, 248, 240, 0.16)',
                    borderRadius: 9,
                    color: '#f5f0e8',
                    fontSize: 12.5,
                    outline: 'none'
                  }}
                />
              )}
            </div>

            {/* Reading Status Selector (Reading / Finished / To Read) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 11.5, color: '#a89f94', fontWeight: 600 }}>
                Reading Status
              </span>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, 1fr)',
                  gap: 6,
                  padding: 3,
                  borderRadius: 11,
                  background: 'rgba(255, 248, 240, 0.05)',
                  border: '1px solid rgba(255, 248, 240, 0.10)'
                }}
              >
                {(
                  [
                    { id: 'reading', label: 'Reading' },
                    { id: 'finished', label: 'Finished' },
                    { id: 'unread', label: 'To Read' }
                  ] as const
                ).map((opt) => {
                  const active = readingStatus === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        audioManager.playButtonHum();
                        setReadingStatus(opt.id);
                      }}
                      style={{
                        padding: '6px 8px',
                        borderRadius: 8,
                        border: active
                          ? '1px solid rgba(255, 248, 240, 0.45)'
                          : '1px solid transparent',
                        background: active ? 'rgba(245, 240, 232, 0.18)' : 'transparent',
                        color: active ? '#faf5ec' : '#a89f94',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Star Rating */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, color: '#a89f94', fontWeight: 600 }}>Rating</span>
              <div style={{ display: 'flex', gap: 5, fontSize: 19, cursor: 'pointer' }}>
                {[1, 2, 3, 4, 5].map((star) => (
                  <span
                    key={star}
                    onClick={() => {
                      audioManager.playButtonHum();
                      setRating(star);
                    }}
                    style={{ color: star <= rating ? '#d9a962' : '#4a433d' }}
                  >
                    ★
                  </span>
                ))}
              </div>
            </div>

            {/* User Book Review Section */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 11.5, color: '#a89f94', fontWeight: 600 }}>Review</span>
              <textarea
                rows={3}
                placeholder="Write your review or thoughts on this book…"
                value={userReview}
                onChange={(e) => setUserReview(e.target.value)}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '8px 10px',
                  background: 'rgba(255, 248, 240, 0.06)',
                  border: '1px solid rgba(255, 248, 240, 0.16)',
                  borderRadius: 10,
                  color: '#f5f0e8',
                  fontSize: 13,
                  lineHeight: 1.45,
                  fontFamily: 'inherit',
                  resize: 'vertical',
                  outline: 'none'
                }}
              />
            </div>

            {/* Editable Synopsis / Description when editing an existing book */}
            {isEditMode && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <span style={{ fontSize: 11.5, color: '#a89f94', fontWeight: 600 }}>
                  Description
                </span>
                <textarea
                  rows={2}
                  placeholder="Book synopsis or description…"
                  value={bookDescription}
                  onChange={(e) => setBookDescription(e.target.value)}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '8px 10px',
                    background: 'rgba(255, 248, 240, 0.05)',
                    border: '1px solid rgba(255, 248, 240, 0.13)',
                    borderRadius: 10,
                    color: '#d9d0c5',
                    fontSize: 12.5,
                    lineHeight: 1.45,
                    fontFamily: 'inherit',
                    resize: 'vertical',
                    outline: 'none'
                  }}
                />
              </div>
            )}

            {/* Real Book Spine Scan / Rescan / Reset */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                paddingTop: 4,
                borderTop: '1px solid rgba(255,248,240,0.08)'
              }}
            >
              {scannedSpineUrl ? (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <img
                      src={scannedSpineUrl}
                      alt="Scanned spine"
                      style={{
                        width: 16,
                        height: 42,
                        objectFit: 'cover',
                        borderRadius: 3,
                        border: '1px solid rgba(255,255,255,0.25)'
                      }}
                    />
                    <span style={{ fontSize: 12, color: '#b7d5be', fontWeight: 600 }}>
                      Custom spine set
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => setIsSpineModalOpen(true)}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 8,
                        background: 'rgba(255,248,240,0.08)',
                        border: '1px solid rgba(255,248,240,0.16)',
                        color: '#f5f0e8',
                        fontSize: 11,
                        cursor: 'pointer'
                      }}
                    >
                      Rescan
                    </button>
                    <button
                      type="button"
                      title="Reset to Default Spine"
                      onClick={() => {
                        setScannedSpineUrl(undefined);
                        setScannedSpineColor(undefined);
                      }}
                      style={{
                        padding: '4px 8px',
                        borderRadius: 8,
                        background: 'rgba(255,248,240,0.06)',
                        border: '1px solid rgba(255,248,240,0.12)',
                        color: '#a89f94',
                        fontSize: 11,
                        cursor: 'pointer'
                      }}
                    >
                      Reset
                    </button>
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    audioManager.playButtonHum();
                    setIsSpineModalOpen(true);
                  }}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 10,
                    background: 'rgba(255, 248, 240, 0.06)',
                    border: '1px dashed rgba(255, 248, 240, 0.20)',
                    color: '#d8cfc5',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6
                  }}
                >
                  <span>📷</span>
                  <span>{isEditMode ? 'Scan Book Spine' : 'Scan Book Spine (optional)'}</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Action Button */}
        <button
          disabled={!canSave}
          onClick={handleConfirm}
          style={{
            width: '100%',
            padding: '11px 14px',
            background: canSave ? 'rgba(245, 240, 232, 0.18)' : 'rgba(255, 248, 240, 0.05)',
            color: canSave ? '#f5f0e8' : '#6e665f',
            border: '1px solid rgba(255, 248, 240, 0.24)',
            borderRadius: 13,
            cursor: canSave ? 'pointer' : 'not-allowed',
            fontWeight: 600,
            fontSize: 13.5
          }}
        >
          {isEditMode ? '✓ Save Changes' : '✓ Place on Shelf'}
        </button>
      </div>

      <SpineScannerModal
        isOpen={isSpineModalOpen}
        onCancel={() => setIsSpineModalOpen(false)}
        onConfirmSpine={(spineUrl, domColor) => {
          setScannedSpineUrl(spineUrl);
          setScannedSpineColor(domColor);
          setIsSpineModalOpen(false);
        }}
      />
    </div>
  );
}
