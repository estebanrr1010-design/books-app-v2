import React, { useState, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { db, type BookPageEntry, type FormattedBlock, type SavedBook } from '../db';
import { audioManager } from '../audio/SoundSystem';
import {
  detectAutoPageQuarterTurns,
  detectBookPageInteriorBox,
  extractFormattedPageFromCroppedCanvas,
  parseEditableTextToBlocks,
  blocksToEditableText,
  type PageCropBox,
  type OcrProgressUpdate
} from '../ocr/pageOcrFormatter';

export function TypesetBookPageView({
  bookTitle,
  bookAuthor,
  entry,
  compact = false,
  previewCollapsed = false
}: {
  bookTitle: string;
  bookAuthor: string;
  entry: Pick<BookPageEntry, 'pageNumber' | 'chapterTitle' | 'blocks' | 'rawText' | 'dropCap'>;
  compact?: boolean;
  previewCollapsed?: boolean;
}) {
  const blocks: FormattedBlock[] =
    entry.blocks && entry.blocks.length > 0
      ? entry.blocks
      : parseEditableTextToBlocks(entry.rawText || '');

  return (
    <div
      style={{
        background: 'linear-gradient(135deg, #fbf7ec 0%, #f5eedc 60%, #efe6d0 100%)',
        color: '#1e1813',
        borderRadius: 14,
        padding: compact ? '15px 17px 14px' : '20px 24px 18px',
        boxShadow:
          'inset 10px 0 20px rgba(82, 60, 32, 0.06), 0 10px 28px rgba(0, 0, 0, 0.30)',
        border: '1px solid rgba(168, 145, 110, 0.32)',
        position: 'relative',
        maxHeight: previewCollapsed ? 156 : 'none',
        overflow: previewCollapsed ? 'hidden' : 'visible',
        userSelect: previewCollapsed ? 'none' : 'text',
        WebkitUserSelect: previewCollapsed ? 'none' : 'text'
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: 10,
          fontWeight: 600,
          letterSpacing: '0.12em',
          textTransform: 'uppercase',
          color: '#827461',
          borderBottom: '1px solid rgba(130, 112, 84, 0.18)',
          paddingBottom: 7,
          marginBottom: 12
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '46%' }}>
          {bookAuthor}
        </span>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '48%' }}>
          {bookTitle.split(':')[0]}
        </span>
      </div>

      {entry.chapterTitle && (
        <div
          style={{
            textAlign: 'center',
            fontSize: 13.5,
            fontWeight: 700,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            color: '#1e1813',
            marginBottom: 10
          }}
        >
          {entry.chapterTitle}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {blocks.map((blk) => {
          if (blk.type === 'divider') {
            return (
              <div
                key={blk.id}
                style={{
                  textAlign: 'center',
                  color: '#827461',
                  letterSpacing: '0.35em',
                  fontSize: 12,
                  margin: '6px 0'
                }}
              >
                • • •
              </div>
            );
          }

          if (blk.type === 'chapter') {
            return (
              <div
                key={blk.id}
                style={{
                  textAlign: 'center',
                  fontWeight: 700,
                  fontSize: 14,
                  margin: '6px 0 4px'
                }}
              >
                {blk.text}
              </div>
            );
          }

          const isVerse = blk.type === 'verse';
          const isQuote = blk.type === 'blockquote';

          return (
            <div
              key={blk.id}
              style={{
                fontSize: compact ? 13.5 : 14.5,
                lineHeight: 1.66,
                fontStyle: isQuote || isVerse ? 'italic' : 'normal',
                textAlign: isVerse ? 'left' : blk.align === 'center' ? 'center' : 'justify',
                textIndent: blk.indent && !isQuote && !isVerse ? '1.5em' : '0',
                paddingLeft: isQuote || isVerse ? 14 : 0,
                borderLeft: isQuote ? '2px solid rgba(130, 112, 84, 0.35)' : 'none',
                whiteSpace: isVerse ? 'pre-wrap' : 'normal'
              }}
            >
              {blk.text}
            </div>
          );
        })}
      </div>

      {!previewCollapsed && entry.pageNumber && (
        <div
          style={{
            marginTop: 14,
            paddingTop: 6,
            borderTop: '1px solid rgba(130, 112, 84, 0.14)',
            textAlign: 'center',
            fontSize: 11,
            fontWeight: 600,
            color: '#827461'
          }}
        >
          p. {entry.pageNumber}
        </div>
      )}

      {/* Smooth paper fade-out veil when collapsed on Saved Pages tab */}
      {previewCollapsed && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            height: 62,
            background:
              'linear-gradient(180deg, rgba(245, 238, 220, 0) 0%, rgba(242, 233, 212, 0.92) 72%, #efe6d0 100%)',
            pointerEvents: 'none'
          }}
        />
      )}
    </div>
  );
}

export function OpenBookStudio({
  book,
  entries,
  currentPageIndex,
  onChangePageIndex,
  isLight,
  isMobile,
  uiPillBorder,
  onCloseBook
}: {
  book: SavedBook;
  entries: BookPageEntry[];
  currentPageIndex: number;
  onChangePageIndex: (idx: number) => void;
  isLight: boolean;
  isMobile: boolean;
  uiPillBorder: string;
  onCloseBook: () => void;
}) {
  const [viewState, setViewState] = useState<'read' | 'frame' | 'compose'>('read');
  const [editingEntryId, setEditingEntryId] = useState<number | null>(null);
  const [draftPageNumber, setDraftPageNumber] = useState('');
  const [draftChapter, setDraftChapter] = useState('');
  const [draftText, setDraftText] = useState('');

  // Clean 1-step photo framing state (excludes background/desk/opposite page & allows 90° rotation)
  const [rawPhotoUrl, setRawPhotoUrl] = useState<string | null>(null);
  const [orientedPreviewUrl, setOrientedPreviewUrl] = useState<string | null>(null);
  const [quarterTurns, setQuarterTurns] = useState(0);
  const [cropBox, setCropBox] = useState<PageCropBox>({ x: 0.08, y: 0.07, w: 0.84, h: 0.86 });

  const [ocrProgress, setOcrProgress] = useState<OcrProgressUpdate | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null!);
  const orientedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cropContainerRef = useRef<HTMLDivElement>(null!);
  const dragCornerRef = useRef<'tl' | 'tr' | 'bl' | 'br' | 'move' | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; box: PageCropBox }>({
    x: 0,
    y: 0,
    box: { x: 0.08, y: 0.07, w: 0.84, h: 0.86 }
  });

  const safeIdx = entries.length > 0 ? Math.min(currentPageIndex, entries.length - 1) : 0;
  const activeEntry = entries[safeIdx] ?? null;

  const buildOrientedPageCanvas = useCallback((dataUrl: string, turns: number | 'auto') => {
    const img = new Image();
    img.onload = () => {
      const resolvedTurns = turns === 'auto' ? detectAutoPageQuarterTurns(img) : turns;
      setQuarterTurns(resolvedTurns);

      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;
      const maxDim = 2300;
      const scale = Math.min(1, maxDim / Math.max(natW, natH));
      const dw = Math.max(64, Math.round(natW * scale));
      const dh = Math.max(64, Math.round(natH * scale));

      const cv = document.createElement('canvas');
      const odd = resolvedTurns % 2 !== 0;
      cv.width = odd ? dh : dw;
      cv.height = odd ? dw : dh;

      const ctx = cv.getContext('2d', { willReadFrequently: true })!;
      if (resolvedTurns % 4 === 0) {
        ctx.drawImage(img, 0, 0, dw, dh);
      } else {
        ctx.save();
        ctx.translate(cv.width / 2, cv.height / 2);
        ctx.rotate(((resolvedTurns % 4) * Math.PI) / 2);
        ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();
      }

      orientedCanvasRef.current = cv;
      const prevCv = document.createElement('canvas');
      const pScale = Math.min(1, 900 / Math.max(cv.width, cv.height));
      prevCv.width = Math.round(cv.width * pScale);
      prevCv.height = Math.round(cv.height * pScale);
      prevCv.getContext('2d')!.drawImage(cv, 0, 0, prevCv.width, prevCv.height);

      setOrientedPreviewUrl(prevCv.toDataURL('image/jpeg', 0.86));
      setCropBox(detectBookPageInteriorBox(prevCv));
      setViewState('frame');
    };
    img.src = dataUrl;
  }, []);

  const handlePagePhotoSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setOcrError(null);
    const fr = new FileReader();
    fr.onload = () => {
      const url = String(fr.result);
      setRawPhotoUrl(url);
      buildOrientedPageCanvas(url, 'auto');
    };
    fr.readAsDataURL(file);
  };

  const handleRotatePagePhoto = () => {
    if (!rawPhotoUrl) return;
    audioManager.playButtonHum();
    const next = (quarterTurns + 1) % 4;
    setQuarterTurns(next);
    buildOrientedPageCanvas(rawPhotoUrl, next);
  };

  const handleCropPointerMove = (e: React.PointerEvent) => {
    if (!dragCornerRef.current || !cropContainerRef.current) return;
    const rect = cropContainerRef.current.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;

    const dx = (e.clientX - dragStartRef.current.x) / rect.width;
    const dy = (e.clientY - dragStartRef.current.y) / rect.height;
    const b0 = dragStartRef.current.box;

    if (dragCornerRef.current === 'move') {
      setCropBox({
        ...b0,
        x: Math.max(0, Math.min(1 - b0.w, b0.x + dx)),
        y: Math.max(0, Math.min(1 - b0.h, b0.y + dy))
      });
    } else if (dragCornerRef.current === 'tl') {
      const nx = Math.max(0, Math.min(b0.x + b0.w - 0.14, b0.x + dx));
      const ny = Math.max(0, Math.min(b0.y + b0.h - 0.10, b0.y + dy));
      setCropBox({
        x: nx,
        y: ny,
        w: b0.x + b0.w - nx,
        h: b0.y + b0.h - ny
      });
    } else if (dragCornerRef.current === 'tr') {
      const nw = Math.max(0.14, Math.min(1 - b0.x, b0.w + dx));
      const ny = Math.max(0, Math.min(b0.y + b0.h - 0.10, b0.y + dy));
      setCropBox({
        x: b0.x,
        y: ny,
        w: nw,
        h: b0.y + b0.h - ny
      });
    } else if (dragCornerRef.current === 'bl') {
      const nx = Math.max(0, Math.min(b0.x + b0.w - 0.14, b0.x + dx));
      const nh = Math.max(0.10, Math.min(1 - b0.y, b0.h + dy));
      setCropBox({
        x: nx,
        y: b0.y,
        w: b0.x + b0.w - nx,
        h: nh
      });
    } else if (dragCornerRef.current === 'br') {
      setCropBox({
        ...b0,
        w: Math.max(0.14, Math.min(1 - b0.x, b0.w + dx)),
        h: Math.max(0.10, Math.min(1 - b0.y, b0.h + dy))
      });
    }
  };

  const handleRunFramedOcr = async () => {
    const srcCv = orientedCanvasRef.current;
    if (!srcCv) return;

    audioManager.playButtonHum();
    setOcrError(null);
    setOcrProgress({ stage: 'Reading page…', progress: 0.08 });

    try {
      const res = await extractFormattedPageFromCroppedCanvas(srcCv, cropBox, (u) => {
        setOcrProgress(u);
      });

      if (!res.rawText.trim()) {
        setOcrError('No clear print found inside frame — adjust box or rotate photo.');
        return;
      }

      audioManager.playScanSuccess();
      setEditingEntryId(null);
      setDraftPageNumber(res.pageNumber || '');
      setDraftChapter(res.chapterTitle || '');
      setDraftText(res.rawText);
      setViewState('compose');
    } catch (err) {
      console.error('Page OCR error:', err);
      setOcrError('Could not read photo — try adjusting frame or type a quote.');
    } finally {
      setOcrProgress(null);
    }
  };

  const openBlankQuoteComposer = () => {
    audioManager.playButtonHum();
    setOcrError(null);
    setEditingEntryId(null);
    setDraftPageNumber('');
    setDraftChapter('');
    setDraftText('');
    setViewState('compose');
  };

  const openEditComposer = (entry: BookPageEntry) => {
    audioManager.playButtonHum();
    setOcrError(null);
    setEditingEntryId(entry.id ?? null);
    setDraftPageNumber(entry.pageNumber || '');
    setDraftChapter(entry.chapterTitle || '');
    setDraftText(entry.rawText || blocksToEditableText(entry.blocks || []));
    setViewState('compose');
  };

  const handleSave = async () => {
    if (!book.id || !draftText.trim()) return;
    const blocks = parseEditableTextToBlocks(draftText);
    const cleanRaw = blocksToEditableText(blocks);

    audioManager.playPageTurn();

    if (editingEntryId !== null) {
      await db.entries.update(editingEntryId, {
        pageNumber: draftPageNumber.trim() || undefined,
        chapterTitle: draftChapter.trim() || undefined,
        rawText: cleanRaw,
        blocks
      });
    } else {
      await db.entries.add({
        bookId: book.id,
        pageNumber: draftPageNumber.trim() || undefined,
        chapterTitle: draftChapter.trim() || undefined,
        rawText: cleanRaw,
        blocks,
        isFavorite: true,
        createdAt: Date.now()
      });
      onChangePageIndex(entries.length);
    }

    setViewState('read');
  };

  const handleDeleteCurrent = async () => {
    if (!activeEntry?.id) return;
    audioManager.playButtonHum();
    await db.entries.delete(activeEntry.id);
    if (safeIdx > 0) onChangePageIndex(safeIdx - 1);
  };

  const iconBtnStyle: React.CSSProperties = {
    width: 35,
    height: 35,
    borderRadius: '50%',
    border: '1px solid rgba(255, 248, 240, 0.16)',
    background: 'rgba(255, 248, 240, 0.08)',
    color: '#f5f0e8',
    fontSize: 14,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    padding: 0
  };

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        left: isMobile ? 12 : 'auto',
        right: isMobile ? 12 : 28,
        top:
          isMobile && viewState === 'compose'
            ? 'calc(var(--vv-top, 0px) + max(12px, env(safe-area-inset-top, 0px) + 10px))'
            : isMobile
            ? 'auto'
            : '50%',
        bottom:
          isMobile && viewState === 'compose'
            ? 'auto'
            : isMobile
            ? 'calc(env(safe-area-inset-bottom, 12px) + var(--vv-bottom-offset, 0px) + var(--kb-inset, 0px) + 12px)'
            : 'auto',
        transform: isMobile ? 'none' : 'translateY(-50%)',
        width: isMobile ? 'calc(100vw - 24px)' : 374,
        maxHeight:
          isMobile && viewState === 'compose'
            ? 'calc(var(--vv-height, 100dvh) - env(safe-area-inset-top, 0px) - 24px)'
            : isMobile
            ? '44vh'
            : '78vh',
        display: 'flex',
        flexDirection: 'column',
        background: isLight ? 'rgba(28, 24, 21, 0.94)' : 'rgba(22, 19, 17, 0.93)',
        backdropFilter: 'blur(28px)',
        border: uiPillBorder,
        borderRadius: 22,
        padding: isMobile ? '12px 14px' : '16px 18px',
        color: '#f5f0e8',
        boxShadow: '0 24px 56px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 248, 240, 0.14)',
        zIndex: 82,
        boxSizing: 'border-box'
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handlePagePhotoSelected}
        style={{ display: 'none' }}
      />

      {/* Minimal Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 10,
          flexShrink: 0
        }}
      >
        <span style={{ fontSize: 12.5, fontWeight: 600, color: '#bfb6ab' }}>
          {viewState === 'frame'
            ? 'Frame Text to Scan'
            : viewState === 'compose'
            ? editingEntryId !== null
              ? 'Edit Page'
              : 'Save Page / Quote'
            : entries.length > 0
            ? `Page ${safeIdx + 1} / ${entries.length}`
            : 'Saved Pages'}
        </span>

        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {viewState === 'read' && (
            <>
              <button
                onClick={() => {
                  audioManager.playButtonHum();
                  fileInputRef.current?.click();
                }}
                title="Scan Page Photo"
                style={{
                  ...iconBtnStyle,
                  background: 'rgba(132, 169, 140, 0.22)',
                  border: '1px solid rgba(132, 169, 140, 0.45)'
                }}
              >
                📷
              </button>
              <button
                onClick={openBlankQuoteComposer}
                title="Type Quote"
                style={iconBtnStyle}
              >
                ✍️
              </button>
              {activeEntry && (
                <>
                  <button
                    onClick={() => openEditComposer(activeEntry)}
                    title="Edit Text"
                    style={iconBtnStyle}
                  >
                    ✏️
                  </button>
                  <button
                    onClick={handleDeleteCurrent}
                    title="Delete Page"
                    style={iconBtnStyle}
                  >
                    🗑️
                  </button>
                </>
              )}
            </>
          )}
          <button
            onClick={() => {
              audioManager.playPageTurn();
              onCloseBook();
            }}
            title="Close Book"
            style={iconBtnStyle}
          >
            ✕
          </button>
        </div>
      </div>

      {ocrError && (
        <div
          style={{
            fontSize: 11.5,
            color: '#f2b8b5',
            background: 'rgba(220, 80, 70, 0.16)',
            border: '1px solid rgba(220, 80, 70, 0.32)',
            borderRadius: 10,
            padding: '7px 10px',
            marginBottom: 8
          }}
        >
          {ocrError}
        </div>
      )}

      {/* Full-Screen Page Framing Portal so mobile & desktop users see a large, uncramped page preview */}
      {viewState === 'frame' &&
        orientedPreviewUrl &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(8, 6, 5, 0.86)',
              backdropFilter: 'blur(18px)',
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              zIndex: 2250,
              padding: isMobile ? 14 : 24,
              boxSizing: 'border-box'
            }}
          >
            <div
              style={{
                width: '100%',
                maxWidth: 460,
                background: 'rgba(22, 19, 17, 0.98)',
                border: '1px solid rgba(255, 248, 240, 0.16)',
                borderRadius: 24,
                padding: isMobile ? '16px 15px' : '20px 22px',
                color: '#f5f0e8',
                boxShadow: '0 28px 64px rgba(0, 0, 0, 0.88)',
                display: 'flex',
                flexDirection: 'column',
                gap: 11,
                boxSizing: 'border-box'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: '#f5f0e8' }}>
                    Frame Text to Scan
                  </div>
                  <div style={{ fontSize: 11.5, color: '#a39a90' }}>
                    Keep words upright & crop out fingers or opposite page
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setViewState('read')}
                  style={iconBtnStyle}
                >
                  ✕
                </button>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={handleRotatePagePhoto}
                  style={{
                    padding: '5px 11px',
                    borderRadius: 9,
                    background: 'rgba(255,248,240,0.09)',
                    border: '1px solid rgba(255,248,240,0.18)',
                    color: '#f5f0e8',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  ↻ Rotate 90°
                </button>
                <button
                  type="button"
                  onClick={() => {
                    audioManager.playButtonHum();
                    setCropBox({ x: 0.02, y: 0.02, w: 0.96, h: 0.96 });
                  }}
                  style={{
                    padding: '5px 11px',
                    borderRadius: 9,
                    background: 'rgba(255,248,240,0.07)',
                    border: '1px solid rgba(255,248,240,0.15)',
                    color: '#cfc7bd',
                    fontSize: 12,
                    cursor: 'pointer'
                  }}
                >
                  Full Frame
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  style={{
                    padding: '5px 11px',
                    borderRadius: 9,
                    background: 'rgba(255,248,240,0.07)',
                    border: '1px solid rgba(255,248,240,0.15)',
                    color: '#bfb6ab',
                    fontSize: 12,
                    cursor: 'pointer'
                  }}
                >
                  Retake
                </button>
              </div>

              {ocrError && (
                <div
                  style={{
                    fontSize: 12,
                    color: '#f2b8b5',
                    background: 'rgba(220, 80, 70, 0.16)',
                    border: '1px solid rgba(220, 80, 70, 0.32)',
                    borderRadius: 10,
                    padding: '7px 10px'
                  }}
                >
                  {ocrError}
                </div>
              )}

              <div
                style={{
                  background: '#0b0908',
                  borderRadius: 14,
                  padding: 8,
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center'
                }}
              >
                <div
                  ref={cropContainerRef}
                  onPointerMove={handleCropPointerMove}
                  onPointerUp={() => {
                    dragCornerRef.current = null;
                  }}
                  onPointerLeave={() => {
                    dragCornerRef.current = null;
                  }}
                  style={{
                    position: 'relative',
                    display: 'inline-block',
                    maxHeight: isMobile ? '50vh' : '54vh',
                    overflow: 'hidden',
                    borderRadius: 8,
                    touchAction: 'none',
                    userSelect: 'none'
                  }}
                >
                  <img
                    src={orientedPreviewUrl}
                    alt="Page to scan"
                    style={{
                      display: 'block',
                      maxWidth: '100%',
                      maxHeight: isMobile ? '50vh' : '54vh',
                      pointerEvents: 'none'
                    }}
                  />

                  <div
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      dragCornerRef.current = 'move';
                      dragStartRef.current = { x: e.clientX, y: e.clientY, box: { ...cropBox } };
                    }}
                    style={{
                      position: 'absolute',
                      left: `${cropBox.x * 100}%`,
                      top: `${cropBox.y * 100}%`,
                      width: `${cropBox.w * 100}%`,
                      height: `${cropBox.h * 100}%`,
                      border: '2px solid #9ec7a7',
                      boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.62)',
                      borderRadius: 4,
                      cursor: 'move',
                      boxSizing: 'border-box'
                    }}
                  >
                    {(
                      [
                        { id: 'tl', style: { left: -10, top: -10, cursor: 'nwse-resize' } },
                        { id: 'tr', style: { right: -10, top: -10, cursor: 'nesw-resize' } },
                        { id: 'bl', style: { left: -10, bottom: -10, cursor: 'nesw-resize' } },
                        { id: 'br', style: { right: -10, bottom: -10, cursor: 'nwse-resize' } }
                      ] as const
                    ).map((h) => (
                      <div
                        key={h.id}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          dragCornerRef.current = h.id;
                          dragStartRef.current = { x: e.clientX, y: e.clientY, box: { ...cropBox } };
                        }}
                        style={{
                          position: 'absolute',
                          width: 22,
                          height: 22,
                          borderRadius: '50%',
                          background: '#9ec7a7',
                          border: '2px solid #161311',
                          ...h.style
                        }}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {ocrProgress && (
                <div
                  style={{
                    background: 'rgba(132, 169, 140, 0.16)',
                    border: '1px solid rgba(132, 169, 140, 0.38)',
                    borderRadius: 10,
                    padding: '8px 11px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: '#cce3d1', marginBottom: 5 }}>
                    <span>✨ {ocrProgress.stage}</span>
                    <span>{Math.round(ocrProgress.progress * 100)}%</span>
                  </div>
                  <div style={{ width: '100%', height: 4, background: 'rgba(255,255,255,0.12)', borderRadius: 99 }}>
                    <div
                      style={{
                        width: `${Math.round(ocrProgress.progress * 100)}%`,
                        height: '100%',
                        background: '#8fb999',
                        borderRadius: 99,
                        transition: 'width 0.2s ease'
                      }}
                    />
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  disabled={Boolean(ocrProgress)}
                  onClick={handleRunFramedOcr}
                  style={{
                    flex: 1,
                    padding: '11px 16px',
                    borderRadius: 12,
                    background: 'rgba(132, 169, 140, 0.30)',
                    border: '1px solid rgba(132, 169, 140, 0.58)',
                    color: '#eaf4ec',
                    fontWeight: 700,
                    fontSize: 13.5,
                    cursor: ocrProgress ? 'wait' : 'pointer'
                  }}
                >
                  {ocrProgress ? 'Reading Page…' : '✓ Read Words'}
                </button>
                <button
                  type="button"
                  onClick={() => setViewState('read')}
                  style={{
                    padding: '11px 15px',
                    borderRadius: 12,
                    background: 'rgba(255,248,240,0.07)',
                    border: '1px solid rgba(255,248,240,0.16)',
                    color: '#bfb6ab',
                    fontSize: 13.5,
                    cursor: 'pointer'
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Body */}
      <div className="seamless-glass-scroll" style={{ overflowY: 'auto', flex: 1, paddingRight: 2 }}>
        {viewState === 'compose' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                placeholder="Page #"
                value={draftPageNumber}
                onChange={(e) => setDraftPageNumber(e.target.value)}
                style={{
                  width: 96,
                  padding: '7px 10px',
                  background: 'rgba(255, 248, 240, 0.07)',
                  border: '1px solid rgba(255, 248, 240, 0.16)',
                  borderRadius: 10,
                  color: '#f5f0e8',
                  fontSize: 13,
                  outline: 'none'
                }}
              />
              <input
                type="text"
                placeholder="Heading (optional)"
                value={draftChapter}
                onChange={(e) => setDraftChapter(e.target.value)}
                style={{
                  flex: 1,
                  padding: '7px 10px',
                  background: 'rgba(255, 248, 240, 0.07)',
                  border: '1px solid rgba(255, 248, 240, 0.16)',
                  borderRadius: 10,
                  color: '#f5f0e8',
                  fontSize: 13,
                  outline: 'none'
                }}
              />
            </div>

            <textarea
              rows={isMobile ? 4 : 8}
              placeholder="Favorite quote or page text…"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '11px 13px',
                background: '#f8f2e4',
                color: '#1e1813',
                border: '1px solid rgba(168, 145, 110, 0.4)',
                borderRadius: 12,
                fontSize: 15,
                lineHeight: 1.55,
                resize: 'vertical',
                outline: 'none'
              }}
            />

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                disabled={!draftText.trim()}
                onClick={handleSave}
                style={{
                  flex: 1,
                  padding: '9px 14px',
                  borderRadius: 11,
                  border: '1px solid rgba(132, 169, 140, 0.5)',
                  background: draftText.trim()
                    ? 'rgba(132, 169, 140, 0.28)'
                    : 'rgba(255, 248, 240, 0.06)',
                  color: draftText.trim() ? '#e6f2e8' : '#787067',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: draftText.trim() ? 'pointer' : 'not-allowed'
                }}
              >
                ✓ Save
              </button>
              <button
                onClick={() => setViewState('read')}
                style={{
                  padding: '9px 14px',
                  borderRadius: 11,
                  border: '1px solid rgba(255, 248, 240, 0.16)',
                  background: 'rgba(255, 248, 240, 0.07)',
                  color: '#bfb6ab',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer'
                }}
              >
                ✕
              </button>
            </div>
          </div>
        ) : entries.length === 0 ? (
          <div
            style={{
              padding: '20px 14px',
              textAlign: 'center',
              background: 'rgba(255, 248, 240, 0.03)',
              border: '1px dashed rgba(255, 248, 240, 0.14)',
              borderRadius: 16,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 12
            }}
          >
            <div style={{ fontSize: 13, color: '#a89f94' }}>
              Save a favorite page or quote
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                onClick={() => {
                  audioManager.playButtonHum();
                  fileInputRef.current?.click();
                }}
                style={{
                  padding: '9px 16px',
                  borderRadius: 12,
                  background: 'rgba(132, 169, 140, 0.22)',
                  border: '1px solid rgba(132, 169, 140, 0.45)',
                  color: '#d9ebe0',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6
                }}
              >
                <span>📷</span>
                <span>Scan Page</span>
              </button>
              <button
                onClick={openBlankQuoteComposer}
                style={{
                  padding: '9px 16px',
                  borderRadius: 12,
                  background: 'rgba(255, 248, 240, 0.09)',
                  border: '1px solid rgba(255, 248, 240, 0.18)',
                  color: '#f5f0e8',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6
                }}
              >
                <span>✍️</span>
                <span>Quote</span>
              </button>
            </div>
          </div>
        ) : (
          activeEntry && (
            <TypesetBookPageView
              bookTitle={book.title}
              bookAuthor={book.author}
              entry={activeEntry}
              compact={isMobile}
            />
          )
        )}
      </div>

      {/* Minimal Page Flip Arrows */}
      {viewState === 'read' && entries.length > 1 && (
        <div
          style={{
            marginTop: 10,
            paddingTop: 8,
            borderTop: '1px solid rgba(255, 248, 240, 0.10)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexShrink: 0
          }}
        >
          <button
            disabled={safeIdx <= 0}
            onClick={() => {
              if (safeIdx > 0) {
                audioManager.playPageTurn();
                onChangePageIndex(safeIdx - 1);
              }
            }}
            style={{
              ...iconBtnStyle,
              width: 34,
              height: 34,
              opacity: safeIdx > 0 ? 1 : 0.3,
              cursor: safeIdx > 0 ? 'pointer' : 'not-allowed'
            }}
          >
            ‹
          </button>

          <span style={{ fontSize: 11.5, color: '#a89f94' }}>
            {safeIdx + 1} / {entries.length}
          </span>

          <button
            disabled={safeIdx >= entries.length - 1}
            onClick={() => {
              if (safeIdx < entries.length - 1) {
                audioManager.playPageTurn();
                onChangePageIndex(safeIdx + 1);
              }
            }}
            style={{
              ...iconBtnStyle,
              width: 34,
              height: 34,
              opacity: safeIdx < entries.length - 1 ? 1 : 0.3,
              cursor: safeIdx < entries.length - 1 ? 'pointer' : 'not-allowed'
            }}
          >
            ›
          </button>
        </div>
      )}
    </div>
  );
}
