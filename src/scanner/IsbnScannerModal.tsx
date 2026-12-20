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
  dstCanvas.width = srcCanvas.width;
  dstCanvas.height = srcCanvas.height;
  const ctx = dstCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  ctx.drawImage(srcCanvas, 0, 0);
  const imgData = ctx.getImageData(0, 0, dstCanvas.width, dstCanvas.height);
  const d = imgData.data;

  let minLum = 255;
  let maxLum = 0;
  for (let i = 0; i < d.length; i += 16) {
    const lum = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
  }
  const range = Math.max(25, maxLum - minLum);
  const scale = 255 / range;

  for (let i = 0; i < d.length; i += 4) {
    const lum = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    let stretched = (lum - minLum) * scale;
    const n = Math.max(0, Math.min(1, stretched / 255));
    stretched = Math.round(n * n * (3 - 2 * n) * 255);
    d[i] = stretched;
    d[i + 1] = stretched;
    d[i + 2] = stretched;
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

    const digitsOnly = trimmed.replace(/[-\s]/g, '');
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
      const workCv = document.createElement('canvas');
      const enhCv = document.createElement('canvas');

      const scales = [1400, 960, 1900];
      const rotations = [0, 90];

      for (const rot of rotations) {
        for (const maxDim of scales) {
          const ratio = Math.min(1, maxDim / Math.max(natW, natH));
          const sw = Math.max(60, Math.round(natW * ratio));
          const sh = Math.max(60, Math.round(natH * ratio));

          if (rot === 0) {
            workCv.width = sw;
            workCv.height = sh;
            const ctx = workCv.getContext('2d', { willReadFrequently: true })!;
            ctx.drawImage(img, 0, 0, sw, sh);
          } else {
            workCv.width = sh;
            workCv.height = sw;
            const ctx = workCv.getContext('2d', { willReadFrequently: true })!;
            ctx.save();
            ctx.translate(sh / 2, sw / 2);
            ctx.rotate(Math.PI / 2);
            ctx.drawImage(img, -sw / 2, -sh / 2, sw, sh);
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
        inset: 0,
        background: 'rgba(8, 6, 5, 0.72)',
        backdropFilter: 'blur(14px)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 1000,
        padding: isMobile ? '14px' : '20px',
        boxSizing: 'border-box'
      }}
    >
      <div
        className="seamless-glass-scroll"
        style={{
          background: isLight ? 'rgba(28, 24, 21, 0.96)' : 'rgba(22, 19, 17, 0.95)',
          backdropFilter: 'blur(28px)',
          border: uiPillBorder,
          borderRadius: 24,
          padding: isMobile ? '18px 16px' : '22px 24px',
          width: isMobile ? '100%' : '420px',
          maxHeight: '86vh',
          overflowY: 'auto',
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
                gridTemplateColumns: isEditMode ? '1fr 1.1fr 1.2fr' : '1fr 1fr',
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
