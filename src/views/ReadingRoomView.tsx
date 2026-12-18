import { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { BookPageEntry, ReadingStatus, SavedBook } from '../db';
import {
  getBookDimensions,
  getBookHue,
  getFoilColors,
  getInstantCoverSrc,
  prewarmBookCovers
} from '../books/bookUtils';
import { audioManager } from '../audio/SoundSystem';
import { TypesetBookPageView } from '../components/OpenBookStudio';

type SubViewMode = 'covers' | 'spectrum' | 'commonplace';
type SortMode = 'recent' | 'rating' | 'pages' | 'title' | 'shelf';
type FilterMode = 'all' | 'with-pages' | 'hardcover' | ReadingStatus;
type SpectrumSort = 'color' | 'height' | 'pages' | 'rating';

export function ReadingRoomView({
  books,
  entries,
  shelfName,
  unseenSavedCount,
  onMarkSavedPagesSeen,
  onExpandedPageChange,
  isLight,
  isMobile,
  onInspectOnShelf,
  onOpenBookReader,
  onAddBookClick
}: {
  books: SavedBook[];
  entries: BookPageEntry[];
  shelfName?: string;
  unseenSavedCount: number;
  onMarkSavedPagesSeen: () => void;
  onExpandedPageChange?: (expanded: boolean) => void;
  isLight: boolean;
  isMobile: boolean;
  onInspectOnShelf: (bookId: number) => void;
  onOpenBookReader: (bookId: number, entryIndex?: number) => void;
  onAddBookClick: () => void;
}) {
  const [subView, setSubView] = useState<SubViewMode>('covers');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [spectrumSort, setSpectrumSort] = useState<SpectrumSort>('color');
  const [selectedSpectrumId, setSelectedSpectrumId] = useState<number | null>(null);
  const [failedCoverIds, setFailedCoverIds] = useState<Record<number, boolean>>({});
  const [expandedEntry, setExpandedEntry] = useState<{
    entry: BookPageEntry;
    book: SavedBook;
    pageIdx: number;
  } | null>(null);

  useEffect(() => {
    prewarmBookCovers(books);
  }, [books]);

  useEffect(() => {
    onExpandedPageChange?.(expandedEntry !== null);
    return () => {
      onExpandedPageChange?.(false);
    };
  }, [expandedEntry, onExpandedPageChange]);

  const entriesByBook = useMemo(() => {
    const map = new Map<number, BookPageEntry[]>();
    for (const e of entries) {
      const list = map.get(e.bookId) || [];
      list.push(e);
      map.set(e.bookId, list);
    }
    return map;
  }, [entries]);

  const booksById = useMemo(() => {
    const map = new Map<number, SavedBook>();
    for (const b of books) {
      if (b.id !== undefined) map.set(b.id, b);
    }
    return map;
  }, [books]);

  const totalPages = useMemo(
    () => books.reduce((sum, b) => sum + (b.pageCount || 300), 0),
    [books]
  );

  const filteredSortedBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = books.filter((b) => {
      if (q) {
        const matchMeta =
          b.title.toLowerCase().includes(q) ||
          b.author.toLowerCase().includes(q) ||
          (b.isbn || '').toLowerCase().includes(q);
        const bookEntries = b.id !== undefined ? entriesByBook.get(b.id) || [] : [];
        const matchEntry = bookEntries.some(
          (e) =>
            e.rawText.toLowerCase().includes(q) ||
            (e.chapterTitle || '').toLowerCase().includes(q)
        );
        if (!matchMeta && !matchEntry) return false;
      }

      if (filterMode === 'with-pages') {
        return b.id !== undefined && (entriesByBook.get(b.id)?.length || 0) > 0;
      }
      if (filterMode === 'hardcover') {
        return getBookDimensions(b).isHardcover;
      }
      if (filterMode !== 'all') {
        return (b.readingStatus || 'unread') === filterMode;
      }
      return true;
    });

    return filtered.sort((a, b) => {
      if (sortMode === 'recent') return (b.dateAdded || 0) - (a.dateAdded || 0);
      if (sortMode === 'rating') return (b.rating || 0) - (a.rating || 0);
      if (sortMode === 'pages') return (b.pageCount || 0) - (a.pageCount || 0);
      if (sortMode === 'title') return a.title.localeCompare(b.title);
      if ((a.shelfRow ?? 0) !== (b.shelfRow ?? 0)) return (b.shelfRow ?? 0) - (a.shelfRow ?? 0);
      return (a.shelfIndex ?? 0) - (b.shelfIndex ?? 0);
    });
  }, [books, searchQuery, filterMode, sortMode, entriesByBook]);

  const spectrumBooks = useMemo(() => {
    const arr = [...books];
    arr.sort((a, b) => {
      if (spectrumSort === 'color') {
        return getBookHue(a.extractedColor || a.color) - getBookHue(b.extractedColor || b.color);
      }
      if (spectrumSort === 'height') {
        return getBookDimensions(b).height - getBookDimensions(a).height;
      }
      if (spectrumSort === 'pages') {
        return (b.pageCount || 300) - (a.pageCount || 300);
      }
      return (b.rating || 0) - (a.rating || 0);
    });
    return arr;
  }, [books, spectrumSort]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const sorted = [...entries].sort((a, b) => b.createdAt - a.createdAt);
    if (!q) return sorted;
    return sorted.filter((e) => {
      const b = booksById.get(e.bookId);
      return (
        e.rawText.toLowerCase().includes(q) ||
        (e.chapterTitle || '').toLowerCase().includes(q) ||
        (b?.title || '').toLowerCase().includes(q) ||
        (b?.author || '').toLowerCase().includes(q)
      );
    });
  }, [entries, searchQuery, booksById]);

  const activeSpectrumBook =
    spectrumBooks.find((b) => b.id === selectedSpectrumId) || spectrumBooks[0] || null;

  // Pure warm charcoal / espresso dark palette (zero blue hues!) & warm oatmeal/limestone light palette (less white!)
  const pageBg = isLight
    ? 'radial-gradient(circle at 50% 0%, #ede4d5 0%, #e3d7c5 65%, #d8cab6 100%)'
    : 'radial-gradient(circle at 50% 0%, #191513 0%, #110e0c 60%, #0c0a09 100%)';
  const cardBg = isLight ? 'rgba(248, 242, 232, 0.90)' : 'rgba(26, 22, 20, 0.82)';
  const cardBorder = isLight
    ? '1px solid rgba(112, 88, 60, 0.18)'
    : '1px solid rgba(255, 248, 240, 0.10)';
  const primaryText = isLight ? '#211c17' : '#f5f0e8';
  const secondaryText = isLight ? '#6e5f4e' : '#a39a90';
  const selectBg = isLight ? '#f4ede1' : '#1e1a17';

  return (
    <div
      className="seamless-glass-scroll"
      style={{
        position: 'absolute',
        inset: 0,
        background: pageBg,
        overflowY: 'auto',
        overflowX: 'hidden',
        paddingTop: isMobile ? 'calc(env(safe-area-inset-top, 0px) + 68px)' : 82,
        paddingBottom: isMobile ? 'calc(env(safe-area-inset-bottom, 16px) + 84px)' : 56,
        paddingLeft: isMobile ? 14 : 36,
        paddingRight: isMobile ? 14 : 36,
        zIndex: 25,
        boxSizing: 'border-box',
        touchAction: 'pan-y'
      }}
    >
      <div style={{ maxWidth: 1180, margin: '0 auto' }}>
        {/* Clean Single-Row Minimal Header + Inline Summary */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            flexWrap: 'wrap',
            gap: 8,
            marginBottom: 16
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            <h1
              style={{
                margin: 0,
                fontSize: isMobile ? 21 : 26,
                color: primaryText,
                fontWeight: 700,
                letterSpacing: '-0.02em'
              }}
            >
              Reading Room
            </h1>
            {shelfName && (
              <span style={{ fontSize: 12.5, fontWeight: 600, color: secondaryText }}>
                · {shelfName}
              </span>
            )}
          </div>

          {/* Uncluttered Single-Line Inline Summary */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: isMobile ? 12 : 13,
              color: secondaryText,
              fontWeight: 500
            }}
          >
            <span>{books.length} {books.length === 1 ? 'book' : 'books'}</span>
            <span style={{ opacity: 0.4 }}>·</span>
            <span>{totalPages.toLocaleString()} p</span>
            {entries.length > 0 && (
              <>
                <span style={{ opacity: 0.4 }}>·</span>
                <span>{entries.length} saved</span>
              </>
            )}
          </div>
        </div>

        {/* Single Unified Control Bar: 3 Main Tabs + Dropdown Filter/Sort + Compact Search */}
        <div
          style={{
            display: 'flex',
            flexDirection: isMobile ? 'column' : 'row',
            justifyContent: 'space-between',
            alignItems: isMobile ? 'stretch' : 'center',
            gap: 10,
            marginBottom: 20
          }}
        >
          {/* 3 Main Sub-Tabs */}
          <div
            style={{
              display: 'flex',
              gap: 4,
              padding: 4,
              background: isLight ? 'rgba(42, 34, 25, 0.07)' : 'rgba(255, 248, 240, 0.05)',
              borderRadius: 13,
              border: cardBorder
            }}
          >
            {(
              [
                { id: 'covers', label: 'Cover Table' },
                { id: 'spectrum', label: 'Spine Spectrum' },
                { id: 'commonplace', label: 'Saved Pages' }
              ] as Array<{ id: SubViewMode; label: string }>
            ).map((tab) => {
              const active = subView === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => {
                    audioManager.playButtonHum();
                    setSubView(tab.id);
                    if (tab.id === 'commonplace') {
                      onMarkSavedPagesSeen();
                    }
                  }}
                  style={{
                    flex: isMobile ? 1 : 'initial',
                    padding: isMobile ? '7px 8px' : '7px 14px',
                    borderRadius: 9,
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: isMobile ? 12 : 12.5,
                    fontWeight: 600,
                    background: active
                      ? isLight
                        ? '#241f1b'
                        : 'rgba(245, 240, 232, 0.16)'
                      : 'transparent',
                    color: active ? '#f5f0e8' : secondaryText,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    transition: 'all 0.16s ease'
                  }}
                >
                  <span>{tab.label}</span>
                  {tab.id === 'commonplace' && unseenSavedCount > 0 && (
                    <span
                      style={{
                        fontSize: 10.5,
                        padding: '1px 6px',
                        borderRadius: 999,
                        background: active
                          ? 'rgba(132, 169, 140, 0.32)'
                          : 'rgba(132, 169, 140, 0.22)',
                        color: active ? '#d9ebe0' : isLight ? '#2f5c3d' : '#a8cfb1',
                        fontWeight: 700
                      }}
                    >
                      {unseenSavedCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Search + Dropdown Filter & Sort (replaces cluttered row of filter buttons!) */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '7px 11px',
                background: cardBg,
                border: cardBorder,
                borderRadius: 11,
                flex: 1,
                minWidth: isMobile ? 110 : 190
              }}
            >
              <span style={{ fontSize: 12.5, opacity: 0.6 }}>🔍</span>
              <input
                type="text"
                placeholder="Search…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  outline: 'none',
                  color: primaryText,
                  fontSize: 13,
                  width: '100%'
                }}
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: secondaryText,
                    cursor: 'pointer',
                    fontSize: 14,
                    padding: 0
                  }}
                >
                  ✕
                </button>
              )}
            </div>

            {subView === 'covers' && (
              <>
                <select
                  value={filterMode}
                  onChange={(e) => {
                    audioManager.playButtonHum();
                    setFilterMode(e.target.value as FilterMode);
                  }}
                  title="Filter Collection"
                  style={{
                    padding: '7px 10px',
                    borderRadius: 11,
                    background: selectBg,
                    border: cardBorder,
                    color: primaryText,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    outline: 'none'
                  }}
                >
                  <option value="all">All Books</option>
                  <option value="with-pages">Saved Pages</option>
                  <option value="reading">Reading</option>
                  <option value="finished">Finished</option>
                  <option value="favorite">Favorites</option>
                  <option value="hardcover">Hardcovers</option>
                </select>

                <select
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                  title="Sort Order"
                  style={{
                    padding: '7px 10px',
                    borderRadius: 11,
                    background: selectBg,
                    border: cardBorder,
                    color: primaryText,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    outline: 'none'
                  }}
                >
                  <option value="recent">Recent</option>
                  <option value="rating">Rating</option>
                  <option value="pages">Pages</option>
                  <option value="title">A–Z</option>
                  <option value="shelf">Shelf</option>
                </select>
              </>
            )}

            {subView === 'spectrum' && (
              <select
                value={spectrumSort}
                onChange={(e) => {
                  audioManager.playButtonHum();
                  setSpectrumSort(e.target.value as SpectrumSort);
                }}
                style={{
                  padding: '7px 10px',
                  borderRadius: 11,
                  background: selectBg,
                  border: cardBorder,
                  color: primaryText,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  outline: 'none'
                }}
              >
                <option value="color">By Color</option>
                <option value="height">By Height</option>
                <option value="pages">By Thickness</option>
                <option value="rating">By Rating</option>
              </select>
            )}
          </div>
        </div>

        {/* Empty Library */}
        {books.length === 0 && (
          <div
            style={{
              padding: '48px 20px',
              textAlign: 'center',
              background: cardBg,
              border: cardBorder,
              borderRadius: 22
            }}
          >
            <div style={{ fontSize: 16, fontWeight: 600, color: primaryText, marginBottom: 12 }}>
              No books on your shelf yet
            </div>
            <button
              onClick={onAddBookClick}
              style={{
                padding: '10px 20px',
                borderRadius: 12,
                background: isLight ? '#241f1b' : 'rgba(245, 240, 232, 0.16)',
                color: '#f5f0e8',
                border: '1px solid rgba(255, 248, 240, 0.2)',
                fontWeight: 600,
                fontSize: 13,
                cursor: 'pointer'
              }}
            >
              + Add Book
            </button>
          </div>
        )}

        {/* 1. COVER TABLE */}
        {books.length > 0 && subView === 'covers' && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile
                ? 'repeat(auto-fill, minmax(148px, 1fr))'
                : 'repeat(auto-fill, minmax(205px, 1fr))',
              gap: isMobile ? 12 : 18
            }}
          >
            {filteredSortedBooks.map((book, cardIdx) => {
              const savedEntries = book.id !== undefined ? entriesByBook.get(book.id) || [] : [];
              const spineColor = book.extractedColor || book.color || '#3d3028';
              const foil = getFoilColors(spineColor, book.foilStyle || 'auto');
              const pageEdgePx = Math.max(5, Math.min(16, Math.round((book.pageCount || 300) / 58)));
              const instantCover =
                book.id !== undefined && failedCoverIds[book.id]
                  ? ''
                  : getInstantCoverSrc(book);

              return (
                <div
                  key={book.id}
                  style={{
                    background: cardBg,
                    border: cardBorder,
                    borderRadius: 18,
                    padding: isMobile ? 11 : 14,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    boxShadow: isLight
                      ? '0 8px 22px rgba(70, 52, 30, 0.06)'
                      : '0 12px 28px rgba(0, 0, 0, 0.42)'
                  }}
                >
                  <div>
                    <div
                      onClick={() => book.id && onOpenBookReader(book.id, 0)}
                      style={{
                        position: 'relative',
                        height: isMobile ? 176 : 218,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        marginBottom: 10,
                        cursor: 'pointer'
                      }}
                    >
                      <div
                        style={{
                          position: 'relative',
                          width: isMobile ? 112 : 138,
                          height: isMobile ? 164 : 204,
                          borderRadius: '3px 7px 7px 3px',
                          background: spineColor,
                          boxShadow: `-5px 10px 20px rgba(0,0,0,0.42), ${pageEdgePx}px 3px 0 #f2e9d8, ${pageEdgePx + 1}px 4px 9px rgba(0,0,0,0.32)`,
                          transform: 'perspective(800px) rotateY(-13deg)',
                          overflow: 'hidden'
                        }}
                      >
                        {instantCover ? (
                          <img
                            src={instantCover}
                            alt={book.title}
                            decoding="async"
                            loading={cardIdx < 16 ? 'eager' : 'lazy'}
                            onError={() => {
                              if (book.id !== undefined) {
                                setFailedCoverIds((prev) => ({ ...prev, [book.id!]: true }));
                              }
                            }}
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                          />
                        ) : (
                          <div
                            style={{
                              padding: 12,
                              height: '100%',
                              boxSizing: 'border-box',
                              border: `1px solid ${foil.border}`,
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'center',
                              justifyContent: 'center',
                              textAlign: 'center',
                              color: foil.text,
                              fontWeight: 700,
                              fontSize: 12.5,
                              gap: 6
                            }}
                          >
                            <span>{book.title.split(':')[0]}</span>
                            <span style={{ fontSize: 10, fontWeight: 500, color: foil.mutedText }}>
                              {book.author}
                            </span>
                          </div>
                        )}
                        <div
                          style={{
                            position: 'absolute',
                            inset: '0 auto 0 0',
                            width: 10,
                            background:
                              'linear-gradient(90deg, rgba(0,0,0,0.42) 0%, rgba(255,255,255,0.2) 45%, transparent 100%)',
                            pointerEvents: 'none'
                          }}
                        />
                      </div>

                      {savedEntries.length > 0 && (
                        <div
                          style={{
                            position: 'absolute',
                            top: 4,
                            right: 4,
                            background: isLight ? '#3d6b4c' : 'rgba(132, 169, 140, 0.28)',
                            border: '1px solid rgba(132, 169, 140, 0.45)',
                            color: '#e8f3eb',
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: '2px 7px',
                            borderRadius: 999
                          }}
                        >
                          {savedEntries.length}
                        </div>
                      )}
                    </div>

                    <div
                      style={{
                        fontSize: isMobile ? 13 : 14,
                        fontWeight: 600,
                        color: primaryText,
                        lineHeight: 1.3,
                        marginBottom: 2,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis'
                      }}
                    >
                      {book.title}
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: secondaryText,
                        marginBottom: 10,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis'
                      }}
                    >
                      {book.author}
                    </div>
                  </div>

                  {/* Clean Emoji Footer Row */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 11.5, color: isLight ? '#b07d2b' : '#d9a962' }}>
                      {'★'.repeat(book.rating)}
                    </span>

                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        onClick={() => {
                          if (book.id !== undefined) {
                            audioManager.playPageTurn();
                            onOpenBookReader(book.id, 0);
                          }
                        }}
                        title="Open Saved Pages"
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 9,
                          border: cardBorder,
                          background: isLight ? 'rgba(0,0,0,0.05)' : 'rgba(255,248,240,0.08)',
                          cursor: 'pointer',
                          fontSize: 14
                        }}
                      >
                        📖
                      </button>
                      <button
                        onClick={() => {
                          if (book.id !== undefined) {
                            audioManager.playDeepSoftWhoosh();
                            onInspectOnShelf(book.id);
                          }
                        }}
                        title="Locate on 3D Shelf"
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 9,
                          border: cardBorder,
                          background: isLight ? 'rgba(0,0,0,0.05)' : 'rgba(255,248,240,0.08)',
                          cursor: 'pointer',
                          fontSize: 14
                        }}
                      >
                        🪵
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* 2. SPINE SPECTRUM */}
        {books.length > 0 && subView === 'spectrum' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div
              className="seamless-glass-scroll"
              style={{
                background: cardBg,
                border: cardBorder,
                borderRadius: 20,
                padding: '24px 20px 0',
                overflowX: 'auto'
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-end',
                  gap: 4,
                  minHeight: 265,
                  paddingBottom: 2
                }}
              >
                {spectrumBooks.map((book) => {
                  const dim = getBookDimensions(book);
                  const wPx = Math.max(26, Math.min(68, Math.round(dim.thickness * 102)));
                  const hPx = Math.max(165, Math.min(258, Math.round(dim.height * 98)));
                  const bg = book.extractedColor || book.color || '#3d3028';
                  const foil = getFoilColors(bg, book.foilStyle || 'auto');
                  const isChosen = activeSpectrumBook?.id === book.id;
                  const hasPages = book.id !== undefined && (entriesByBook.get(book.id)?.length || 0) > 0;

                  return (
                    <div
                      key={book.id}
                      onClick={() => {
                        audioManager.playSpineTick();
                        setSelectedSpectrumId(book.id ?? null);
                      }}
                      title={`${book.title} — ${book.author}`}
                      style={{
                        width: wPx,
                        height: hPx,
                        flexShrink: 0,
                        borderRadius: dim.isHardcover ? '5px 5px 2px 2px' : '3px 3px 2px 2px',
                        background: book.spineUrl
                          ? `url(${book.spineUrl}) center / 100% 100% no-repeat`
                          : `linear-gradient(90deg, rgba(0,0,0,0.34) 0%, rgba(255,255,255,0.09) 20%, transparent 50%, rgba(0,0,0,0.38) 100%), ${bg}`,
                        border: isChosen
                          ? '2px solid #b7d5be'
                          : `1px solid ${foil.border}`,
                        transform: isChosen ? 'translateY(-12px)' : 'translateY(0)',
                        transition: 'transform 0.2s ease',
                        cursor: 'pointer',
                        position: 'relative',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      {!book.spineUrl && (
                        <div
                          style={{
                            writingMode: 'vertical-rl',
                            textOrientation: 'mixed',
                            color: foil.text,
                            fontWeight: 600,
                            fontSize: Math.max(10, Math.min(12.5, Math.round(wPx * 0.31))),
                            letterSpacing: '0.05em',
                            maxHeight: hPx - 26,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            userSelect: 'none'
                          }}
                        >
                          {book.title.split(':')[0].toUpperCase()}
                        </div>
                      )}

                      {hasPages && (
                        <div
                          style={{
                            position: 'absolute',
                            top: 0,
                            right: 5,
                            width: 5,
                            height: 14,
                            background: '#8fb999',
                            borderRadius: '0 0 2px 2px'
                          }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              <div
                style={{
                  height: 14,
                  margin: '0 -20px',
                  background: isLight
                    ? 'linear-gradient(180deg, #d7c1a5 0%, #bfa483 100%)'
                    : 'linear-gradient(180deg, #3a2a1f 0%, #241912 100%)',
                  borderRadius: '0 0 20px 20px'
                }}
              />
            </div>

            {activeSpectrumBook && (
              <div
                style={{
                  background: cardBg,
                  border: cardBorder,
                  borderRadius: 18,
                  padding: isMobile ? 14 : 18,
                  display: 'flex',
                  gap: 14,
                  alignItems: 'center'
                }}
              >
                {getInstantCoverSrc(activeSpectrumBook) && (
                  <img
                    src={getInstantCoverSrc(activeSpectrumBook)}
                    alt=""
                    decoding="async"
                    style={{ width: 54, height: 80, objectFit: 'cover', borderRadius: 6, flexShrink: 0 }}
                  />
                )}
                <div style={{ flex: 1, overflow: 'hidden' }}>
                  <div
                    style={{
                      fontSize: 15.5,
                      fontWeight: 700,
                      color: primaryText,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis'
                    }}
                  >
                    {activeSpectrumBook.title}
                  </div>
                  <div style={{ fontSize: 12, color: secondaryText, marginTop: 2 }}>
                    {activeSpectrumBook.author} · {activeSpectrumBook.pageCount || 300} p
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                  <button
                    onClick={() => activeSpectrumBook.id && onOpenBookReader(activeSpectrumBook.id, 0)}
                    title="Open Book"
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 11,
                      border: '1px solid rgba(132, 169, 140, 0.4)',
                      background: 'rgba(132, 169, 140, 0.18)',
                      cursor: 'pointer',
                      fontSize: 16
                    }}
                  >
                    📖
                  </button>
                  <button
                    onClick={() => activeSpectrumBook.id && onInspectOnShelf(activeSpectrumBook.id)}
                    title="3D Shelf"
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 11,
                      border: cardBorder,
                      background: 'rgba(255, 248, 240, 0.08)',
                      cursor: 'pointer',
                      fontSize: 16
                    }}
                  >
                    🪵
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 3. SAVED PAGES (Compact Top Preview + View Full Page Modal!) */}
        {books.length > 0 && subView === 'commonplace' && (
          <div>
            {filteredEntries.length === 0 ? (
              <div
                style={{
                  padding: '40px 20px',
                  textAlign: 'center',
                  background: cardBg,
                  border: cardBorder,
                  borderRadius: 20,
                  color: secondaryText,
                  fontSize: 13.5
                }}
              >
                Open any book and tap Scan Page to capture your favorite page or quote.
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fill, minmax(360px, 1fr))',
                  gap: 16
                }}
              >
                {filteredEntries.map((entry) => {
                  const sourceBook = booksById.get(entry.bookId);
                  if (!sourceBook) return null;
                  const bookEntries = entriesByBook.get(entry.bookId) || [];
                  const pageIdx = Math.max(
                    0,
                    bookEntries.findIndex((e) => e.id === entry.id)
                  );

                  return (
                    <div
                      key={entry.id}
                      style={{
                        background: cardBg,
                        border: cardBorder,
                        borderRadius: 20,
                        padding: isMobile ? 12 : 16,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, overflow: 'hidden' }}>
                          {getInstantCoverSrc(sourceBook) && (
                            <img
                              src={getInstantCoverSrc(sourceBook)}
                              alt=""
                              decoding="async"
                              style={{ width: 28, height: 42, objectFit: 'cover', borderRadius: 4, flexShrink: 0 }}
                            />
                          )}
                          <div style={{ overflow: 'hidden' }}>
                            <div
                              style={{
                                fontSize: 13.5,
                                fontWeight: 600,
                                color: primaryText,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis'
                              }}
                            >
                              {sourceBook.title}
                            </div>
                            <div style={{ fontSize: 11, color: secondaryText }}>
                              {sourceBook.author}
                              {entry.pageNumber ? ` · p. ${entry.pageNumber}` : ''}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                          <button
                            onClick={() => {
                              audioManager.playButtonHum();
                              setExpandedEntry({ entry, book: sourceBook, pageIdx });
                            }}
                            style={{
                              height: 32,
                              padding: '0 12px',
                              borderRadius: 9,
                              border: '1px solid rgba(132, 169, 140, 0.42)',
                              background: isLight ? '#241f1b' : 'rgba(132, 169, 140, 0.20)',
                              color: isLight ? '#f5f0e8' : '#d9ebe0',
                              fontSize: 11.5,
                              fontWeight: 600,
                              cursor: 'pointer'
                            }}
                          >
                            View Page
                          </button>
                          <button
                            onClick={() => {
                              audioManager.playPageTurn();
                              onOpenBookReader(entry.bookId, pageIdx);
                            }}
                            title="Open in 3D Book"
                            style={{
                              width: 32,
                              height: 32,
                              borderRadius: 9,
                              border: cardBorder,
                              background: isLight ? 'rgba(0,0,0,0.05)' : 'rgba(255,248,240,0.08)',
                              cursor: 'pointer',
                              fontSize: 14
                            }}
                          >
                            📖
                          </button>
                        </div>
                      </div>

                      {/* Collapsed Top Preview Only — click to open full page reader */}
                      <div
                        onClick={() => {
                          audioManager.playButtonHum();
                          setExpandedEntry({ entry, book: sourceBook, pageIdx });
                        }}
                        style={{ cursor: 'pointer' }}
                      >
                        <TypesetBookPageView
                          bookTitle={sourceBook.title}
                          bookAuthor={sourceBook.author}
                          entry={entry}
                          compact
                          previewCollapsed
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Full-Page Reader Modal Portaled Above ALL Chrome so Background Buttons Fade & Top Never Clips! */}
        {expandedEntry &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              onClick={() => setExpandedEntry(null)}
              style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(8, 6, 5, 0.86)',
                backdropFilter: 'blur(20px)',
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                zIndex: 2300,
                paddingTop: 'max(22px, calc(env(safe-area-inset-top, 0px) + 18px))',
                paddingBottom: 'max(22px, calc(env(safe-area-inset-bottom, 0px) + 18px))',
                paddingLeft: isMobile ? 14 : 24,
                paddingRight: isMobile ? 14 : 24,
                boxSizing: 'border-box'
              }}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                style={{
                  width: '100%',
                  maxWidth: 540,
                  maxHeight: '100%',
                  background: isLight ? 'rgba(246, 240, 230, 0.98)' : 'rgba(24, 20, 18, 0.98)',
                  border: cardBorder,
                  borderRadius: 22,
                  padding: isMobile ? 16 : 22,
                  boxShadow: '0 28px 64px rgba(0, 0, 0, 0.88)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                  overflow: 'hidden',
                  boxSizing: 'border-box'
                }}
              >
                {/* Pinned Non-Clipping Action Header: ONLY Open in 3D and ✕ buttons! */}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    flexShrink: 0
                  }}
                >
                  <div style={{ overflow: 'hidden' }}>
                    <div
                      style={{
                        fontSize: 15,
                        fontWeight: 700,
                        color: primaryText,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis'
                      }}
                    >
                      {expandedEntry.book.title}
                    </div>
                    <div style={{ fontSize: 12, color: secondaryText }}>
                      {expandedEntry.book.author}
                      {expandedEntry.entry.pageNumber ? ` · Page ${expandedEntry.entry.pageNumber}` : ''}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                    <button
                      onClick={() => {
                        const { book, pageIdx } = expandedEntry;
                        setExpandedEntry(null);
                        if (book.id !== undefined) {
                          audioManager.playPageTurn();
                          onOpenBookReader(book.id, pageIdx);
                        }
                      }}
                      style={{
                        padding: '7px 13px',
                        borderRadius: 10,
                        border: '1px solid rgba(132, 169, 140, 0.48)',
                        background: isLight ? '#241f1b' : 'rgba(132, 169, 140, 0.24)',
                        color: '#eaf4ec',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      Open in 3D
                    </button>
                    <button
                      onClick={() => setExpandedEntry(null)}
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: '50%',
                        border: cardBorder,
                        background: isLight ? 'rgba(0,0,0,0.06)' : 'rgba(255, 248, 240, 0.10)',
                        color: primaryText,
                        cursor: 'pointer',
                        fontSize: 14,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      ✕
                    </button>
                  </div>
                </div>

                {/* Dedicated Inner Scroll Area so Top Header Never Scrolls Away or Clips */}
                <div className="seamless-glass-scroll" style={{ overflowY: 'auto', flex: 1, paddingRight: 2 }}>
                  <TypesetBookPageView
                    bookTitle={expandedEntry.book.title}
                    bookAuthor={expandedEntry.book.author}
                    entry={expandedEntry.entry}
                  />
                </div>
              </div>
            </div>,
            document.body
          )}
      </div>
    </div>
  );
}
