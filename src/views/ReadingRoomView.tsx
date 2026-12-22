import { useState, useMemo, useEffect, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { BookPageEntry, BookReadingSession, ReadingStatus, SavedBook } from '../db';
import {
  getBookDimensions,
  getBookHue,
  getFoilColors,
  getInstantCoverSrc,
  prewarmBookCovers
} from '../books/bookUtils';
import type {
  NotificationPrefs,
  ReadingStreakStats
} from '../notifications/notificationManager';
import { audioManager } from '../audio/SoundSystem';
import { TypesetBookPageView } from '../components/OpenBookStudio';
import {
  FestiveTabBackdrop,
  MiniBronzeTreeBookend,
  MiniShelfGarlandTrim
} from '../components/FestiveTabBackdrop';

export type SubViewMode = 'covers' | 'commonplace' | 'spectrum';
export interface ReadingRoomFocusTarget {
  subView: SubViewMode;
  bookId?: number;
  nonce: number;
}
type SortMode = 'recent' | 'rating' | 'pages' | 'title' | 'shelf';
type FilterMode = 'all' | 'with-pages' | 'hardcover' | ReadingStatus;
type SpectrumSort = 'color' | 'time' | 'height' | 'pages' | 'rating';

function toLocalDateKey(ts: number): string {
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function daysAgoDateKey(daysAgo: number): string {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return toLocalDateKey(d.getTime());
}

function formatFriendlyDateKey(dateKey: string): string {
  const todayKey = daysAgoDateKey(0);
  const yesterdayKey = daysAgoDateKey(1);
  if (dateKey === todayKey) return 'Today';
  if (dateKey === yesterdayKey) return 'Yesterday';
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatDurationHuman(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  if (sec === 0) return '0m';
  if (sec < 60) return `${sec}s`;
  const totalMin = Math.floor(sec / 60);
  const remSec = sec % 60;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs > 0) {
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  return remSec > 0 && totalMin < 10 ? `${totalMin}m ${remSec}s` : `${totalMin}m`;
}

export function ReadingRoomView({
  books,
  entries,
  readingSessions,
  shelfName,
  unseenSavedCount,
  onMarkSavedPagesSeen,
  onExpandedPageChange,
  isLight,
  isMobile,
  isFestive = false,
  initialFocus = null,
  onConsumeInitialFocus,
  streakStats,
  notifPrefs,
  pushStatusMsg,
  isPushBusy = false,
  onToggleStreakPush,
  onUpdateNotifPrefs,
  onInspectOnShelf,
  onOpenBookReader,
  onStartBookTimer,
  onAddManualReadingTime,
  onAddBookClick
}: {
  books: SavedBook[];
  entries: BookPageEntry[];
  readingSessions: BookReadingSession[];
  shelfName?: string;
  unseenSavedCount: number;
  onMarkSavedPagesSeen: () => void;
  onExpandedPageChange?: (expanded: boolean) => void;
  isLight: boolean;
  isMobile: boolean;
  isFestive?: boolean;
  initialFocus?: ReadingRoomFocusTarget | null;
  onConsumeInitialFocus?: () => void;
  streakStats?: ReadingStreakStats;
  notifPrefs?: NotificationPrefs;
  pushStatusMsg?: string;
  isPushBusy?: boolean;
  onToggleStreakPush?: () => void;
  onUpdateNotifPrefs?: (patch: Partial<NotificationPrefs>) => void;
  onInspectOnShelf: (bookId: number) => void;
  onOpenBookReader: (bookId: number, entryIndex?: number) => void;
  onStartBookTimer: (bookId: number) => void;
  onAddManualReadingTime: (bookId: number, durationMinutes: number, dateKey: string) => void;
  onAddBookClick: () => void;
}) {
  const [subView, setSubView] = useState<SubViewMode>(() => initialFocus?.subView ?? 'covers');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [spectrumSort, setSpectrumSort] = useState<SpectrumSort>('color');
  const [selectedSpectrumId, setSelectedSpectrumId] = useState<number | null>(
    () => initialFocus?.bookId ?? null
  );
  const [failedCoverIds, setFailedCoverIds] = useState<Record<number, boolean>>({});
  const [isAddTimeOpen, setIsAddTimeOpen] = useState(false);
  const [isSpectrumInfoExpanded, setIsSpectrumInfoExpanded] = useState(false);
  const [manualMinutes, setManualMinutes] = useState<number>(25);
  const [manualDateKey, setManualDateKey] = useState<string>(() => daysAgoDateKey(0));
  const [expandedEntry, setExpandedEntry] = useState<{
    entry: BookPageEntry;
    book: SavedBook;
    pageIdx: number;
  } | null>(null);

  useEffect(() => {
    if (!initialFocus) return;
    if (initialFocus.bookId !== undefined) {
      const targetBookId = initialFocus.bookId;
      window.requestAnimationFrame(() => {
        const el = document.querySelector(`[data-spine-book-id="${targetBookId}"]`);
        if (el && 'scrollIntoView' in el) {
          (el as HTMLElement).scrollIntoView({
            behavior: 'smooth',
            inline: 'center',
            block: 'nearest'
          });
        }
      });
    }
    onConsumeInitialFocus?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFocus?.nonce]);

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
      if (filterMode === 'favorite') {
        return Boolean(b.isFavorite || b.readingStatus === 'favorite');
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

  const statsByBookId = useMemo(() => {
    const map = new Map<
      number,
      {
        totalSeconds: number;
        sessionCount: number;
        longestSeconds: number;
        avgSeconds: number;
        daysMap: Map<string, number>;
        uniqueDaysCount: number;
        lastPickedUpKey: string | null;
        sessions: BookReadingSession[];
      }
    >();

    for (const b of books) {
      if (b.id === undefined) continue;
      const list = readingSessions
        .filter((s) => s.bookId === b.id)
        .sort((a, c) => c.dateKey.localeCompare(a.dateKey) || c.createdAt - a.createdAt);

      let totalSeconds = 0;
      let longestSeconds = 0;
      const daysMap = new Map<string, number>();

      for (const s of list) {
        totalSeconds += s.durationSeconds;
        if (s.durationSeconds > longestSeconds) longestSeconds = s.durationSeconds;
        daysMap.set(s.dateKey, (daysMap.get(s.dateKey) || 0) + s.durationSeconds);
      }

      const sortedDateKeys = Array.from(daysMap.keys()).sort((a, c) => c.localeCompare(a));
      map.set(b.id, {
        totalSeconds,
        sessionCount: list.length,
        longestSeconds,
        avgSeconds: list.length > 0 ? Math.round(totalSeconds / list.length) : 0,
        daysMap,
        uniqueDaysCount: daysMap.size,
        lastPickedUpKey: sortedDateKeys[0] ?? null,
        sessions: list
      });
    }

    return map;
  }, [books, readingSessions]);

  const last28Days = useMemo(() => {
    return Array.from({ length: 28 }, (_, idx) => {
      const daysAgo = 27 - idx;
      const key = daysAgoDateKey(daysAgo);
      return { key, label: formatFriendlyDateKey(key), daysAgo };
    });
  }, []);

  const spectrumBooks = useMemo(() => {
    const arr = [...books];
    arr.sort((a, b) => {
      if (spectrumSort === 'time') {
        const ta = (a.id !== undefined && statsByBookId.get(a.id)?.totalSeconds) || 0;
        const tb = (b.id !== undefined && statsByBookId.get(b.id)?.totalSeconds) || 0;
        return tb - ta;
      }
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
  }, [books, spectrumSort, statsByBookId]);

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
  const pageBg = isFestive
    ? isLight
      ? 'radial-gradient(circle at 50% 0%, #e7ede5 0%, #e4dac9 55%, #d8cab6 100%)'
      : 'radial-gradient(circle at 50% 0%, #17231b 0%, #120f0d 58%, #0c0a09 100%)'
    : isLight
    ? 'radial-gradient(circle at 50% 0%, #ede4d5 0%, #e3d7c5 65%, #d8cab6 100%)'
    : 'radial-gradient(circle at 50% 0%, #191513 0%, #110e0c 60%, #0c0a09 100%)';
  const cardBg = isLight ? 'rgba(248, 242, 232, 0.90)' : 'rgba(26, 22, 20, 0.82)';
  const cardBorder = isFestive
    ? isLight
      ? '1px solid rgba(58, 98, 68, 0.22)'
      : '1px solid rgba(223, 180, 106, 0.17)'
    : isLight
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
        paddingTop: isMobile ? 'calc(env(safe-area-inset-top, 0px) + 70px)' : 82,
        paddingBottom: isMobile
          ? 'calc(env(safe-area-inset-bottom, 16px) + var(--kb-inset, 0px) + 88px)'
          : 56,
        paddingLeft: isMobile ? 14 : 36,
        paddingRight: isMobile ? 14 : 36,
        zIndex: 25,
        boxSizing: 'border-box',
        touchAction: 'pan-y'
      }}
    >
      {isFestive && <FestiveTabBackdrop isLight={isLight} />}

      {/* Top Scroll Fade Backdrop so scrolled spines/cards never clash behind the floating top navigation pills */}
      <div
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          height: isMobile ? 'calc(env(safe-area-inset-top, 0px) + 64px)' : 76,
          background: isLight
            ? 'linear-gradient(180deg, rgba(235, 226, 211, 0.96) 58%, rgba(235, 226, 211, 0) 100%)'
            : 'linear-gradient(180deg, rgba(18, 15, 13, 0.96) 58%, rgba(18, 15, 13, 0) 100%)',
          pointerEvents: 'none',
          zIndex: 35
        }}
      />

      <div style={{ maxWidth: 1180, margin: '0 auto', position: 'relative', zIndex: 2 }}>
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
                letterSpacing: '-0.02em',
                display: 'flex',
                alignItems: 'center',
                gap: 8
              }}
            >
              <span>Reading Room</span>
              {isFestive && <span style={{ fontSize: isMobile ? 17 : 20 }}>🎄</span>}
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
                { id: 'commonplace', label: 'Saved Pages' },
                { id: 'spectrum', label: 'Spine Spectrum' }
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
                    border:
                      active && isFestive
                        ? '1px solid rgba(223, 180, 106, 0.44)'
                        : '1px solid transparent',
                    cursor: 'pointer',
                    fontSize: isMobile ? 12 : 12.5,
                    fontWeight: 600,
                    background: active
                      ? isFestive
                        ? isLight
                          ? '#1f3d28'
                          : 'rgba(42, 82, 52, 0.58)'
                        : isLight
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
                <option value="time">By Reading Time</option>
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
                    boxShadow: isFestive
                      ? isLight
                        ? '0 8px 22px rgba(48, 76, 54, 0.08), inset 0 2px 0 rgba(255, 255, 255, 0.85)'
                        : '0 12px 28px rgba(0, 0, 0, 0.46), inset 0 1.5px 0 rgba(240, 236, 228, 0.22)'
                      : isLight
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
                    <span style={{ fontSize: 11.5, color: isLight ? '#b07d2b' : '#d9a962', display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span>{'★'.repeat(book.rating)}</span>
                      {(book.isFavorite || book.readingStatus === 'favorite') && (
                        <span style={{ color: '#f39cb4', fontSize: 12.5 }} title="Favorite">
                          ♥
                        </span>
                      )}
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
                        {isFestive ? '🎄' : '🪵'}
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
                position: 'relative',
                background: cardBg,
                border: cardBorder,
                borderRadius: 20,
                padding: '24px 20px 0',
                overflowX: 'auto'
              }}
            >
              {isFestive && <MiniShelfGarlandTrim isLight={isLight} />}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-end',
                  gap: 4,
                  minHeight: isMobile ? 228 : 265,
                  paddingBottom: 2
                }}
              >
                {spectrumBooks.map((book) => {
                  const dim = getBookDimensions(book);
                  const mobileSpineScale = isMobile ? 0.86 : 1;
                  const wPx = Math.max(
                    24,
                    Math.min(66, Math.round(dim.thickness * 102 * mobileSpineScale))
                  );
                  const hPx = Math.max(
                    144,
                    Math.min(258, Math.round(dim.height * 98 * mobileSpineScale))
                  );
                  const bg = book.extractedColor || book.color || '#3d3028';
                  const foil = getFoilColors(bg, book.foilStyle || 'auto');
                  const isChosen = activeSpectrumBook?.id === book.id;
                  const hasPages = book.id !== undefined && (entriesByBook.get(book.id)?.length || 0) > 0;
                  const bStats = book.id !== undefined ? statsByBookId.get(book.id) : undefined;
                  const hasReadTime = (bStats?.totalSeconds || 0) > 0;

                  return (
                    <div
                      key={book.id}
                      data-spine-book-id={book.id}
                      onClick={() => {
                        audioManager.playSpineTick();
                        setSelectedSpectrumId(book.id ?? null);
                        setIsAddTimeOpen(false);
                        setIsSpectrumInfoExpanded(false);
                      }}
                      title={`${book.title} — ${book.author}${hasReadTime ? ` · ${formatDurationHuman(bStats?.totalSeconds || 0)} read` : ''}`}
                      style={{
                        width: wPx,
                        height: hPx,
                        flexShrink: 0,
                        borderRadius: dim.isHardcover ? '5px 5px 2px 2px' : '3px 3px 2px 2px',
                        background: book.spineUrl
                          ? `url(${book.spineUrl}) center / 100% 100% no-repeat`
                          : `linear-gradient(90deg, rgba(0,0,0,0.34) 0%, rgba(255,255,255,0.09) 20%, transparent 50%, rgba(0,0,0,0.38) 100%), ${bg}`,
                        border: isChosen
                          ? isFestive
                            ? '2px solid #dfb46a'
                            : '2px solid #b7d5be'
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

                      {hasReadTime && (
                        <div
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: 5,
                            width: 5,
                            height: 14,
                            background: '#d9a962',
                            borderRadius: '0 0 2px 2px'
                          }}
                        />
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
                {isFestive && spectrumBooks.length > 0 && (
                  <div style={{ marginLeft: 4, paddingBottom: 1 }}>
                    <MiniBronzeTreeBookend height={isMobile ? 68 : 82} />
                  </div>
                )}
              </div>
              <div
                style={{
                  position: 'relative',
                  height: 14,
                  margin: '0 -20px',
                  background: isLight
                    ? 'linear-gradient(180deg, #d7c1a5 0%, #bfa483 100%)'
                    : 'linear-gradient(180deg, #3a2a1f 0%, #241912 100%)',
                  borderRadius: '0 0 20px 20px'
                }}
              >
                {isFestive && (
                  <>
                    <span
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        left: 16,
                        top: -3,
                        width: 64,
                        height: 5,
                        borderRadius: '8px 8px 2px 2px',
                        background: isLight ? '#ffffff' : 'rgba(238, 234, 226, 0.86)'
                      }}
                    />
                    <span
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        right: 18,
                        top: -3,
                        width: 54,
                        height: 5,
                        borderRadius: '8px 8px 2px 2px',
                        background: isLight ? '#ffffff' : 'rgba(238, 234, 226, 0.86)'
                      }}
                    />
                  </>
                )}
              </div>
            </div>

            {/* Compact Streak, Weekly Reading Goal & Quick Daily Reminder Strip */}
            {streakStats && notifPrefs && (
              <div
                style={{
                  background: cardBg,
                  border: cardBorder,
                  borderRadius: 18,
                  padding: isMobile ? '12px 14px' : '13px 18px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10
                  }}
                >
                  {/* Streak + Weekly Goal Readout */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '4px 10px',
                        borderRadius: 999,
                        fontSize: 12,
                        fontWeight: 700,
                        background:
                          streakStats.currentStreak > 0
                            ? 'rgba(217, 169, 98, 0.20)'
                            : isLight
                            ? 'rgba(42, 34, 25, 0.06)'
                            : 'rgba(255, 248, 240, 0.06)',
                        border:
                          streakStats.currentStreak > 0
                            ? '1px solid rgba(217, 169, 98, 0.42)'
                            : cardBorder,
                        color:
                          streakStats.currentStreak > 0
                            ? isLight
                              ? '#825514'
                              : '#f2cf94'
                            : secondaryText
                      }}
                    >
                      <span>🔥</span>
                      <span>
                        {streakStats.currentStreak}{' '}
                        {streakStats.currentStreak === 1 ? 'day' : 'days'}
                      </span>
                      {streakStats.hasReadToday && (
                        <span style={{ opacity: 0.85, fontWeight: 600 }}>· ✓ today</span>
                      )}
                    </span>

                    <div
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 7,
                        padding: '4px 10px',
                        borderRadius: 999,
                        fontSize: 11.5,
                        fontWeight: 600,
                        background: isLight
                          ? 'rgba(42, 34, 25, 0.055)'
                          : 'rgba(255, 248, 240, 0.055)',
                        border: cardBorder,
                        color: primaryText
                      }}
                    >
                      <span>🏆</span>
                      <span>
                        Week: {streakStats.weeklyReadMinutes}m / {notifPrefs.weeklyGoalMinutes}m
                      </span>
                      <select
                        aria-label="Weekly reading goal"
                        value={notifPrefs.weeklyGoalMinutes}
                        onChange={(e) => {
                          audioManager.playButtonHum();
                          onUpdateNotifPrefs?.({
                            weeklyGoalMinutes: Number(e.target.value) || 120
                          });
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: isLight ? '#5c4b37' : '#d5cbc0',
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                          outline: 'none',
                          padding: 0
                        }}
                      >
                        <option value={60} style={{ color: '#1a1613' }}>1h goal</option>
                        <option value={120} style={{ color: '#1a1613' }}>2h goal</option>
                        <option value={180} style={{ color: '#1a1613' }}>3h goal</option>
                        <option value={300} style={{ color: '#1a1613' }}>5h goal</option>
                      </select>
                    </div>
                  </div>

                  {/* Quick Daily Streak Push Toggle & Time Picker */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <input
                      type="time"
                      aria-label="Daily reminder time"
                      value={notifPrefs.reminderTime}
                      onChange={(e) => {
                        if (e.target.value) {
                          onUpdateNotifPrefs?.({ reminderTime: e.target.value });
                        }
                      }}
                      style={{
                        height: 29,
                        padding: '0 8px',
                        borderRadius: 9,
                        border: cardBorder,
                        background: isLight
                          ? 'rgba(42, 34, 25, 0.06)'
                          : 'rgba(255, 248, 240, 0.07)',
                        color: primaryText,
                        fontSize: 11.5,
                        fontWeight: 600,
                        colorScheme: isLight ? 'light' : 'dark',
                        outline: 'none'
                      }}
                    />
                    <button
                      onClick={() => onToggleStreakPush?.()}
                      disabled={isPushBusy}
                      style={{
                        height: 29,
                        padding: '0 11px',
                        borderRadius: 999,
                        border: notifPrefs.streakReminderEnabled
                          ? '1px solid rgba(132, 169, 140, 0.55)'
                          : cardBorder,
                        background: notifPrefs.streakReminderEnabled
                          ? 'rgba(132, 169, 140, 0.24)'
                          : isLight
                          ? 'rgba(42, 34, 25, 0.06)'
                          : 'rgba(255, 248, 240, 0.07)',
                        color: notifPrefs.streakReminderEnabled
                          ? isLight
                            ? '#21482c'
                            : '#d2e9d7'
                          : secondaryText,
                        fontSize: 11.5,
                        fontWeight: 700,
                        cursor: isPushBusy ? 'default' : 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5
                      }}
                    >
                      <span>🔔</span>
                      <span>
                        {isPushBusy
                          ? '…'
                          : notifPrefs.streakReminderEnabled
                          ? 'Push ON'
                          : 'Push OFF'}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Thin Weekly Goal Progress Track */}
                <div
                  style={{
                    width: '100%',
                    height: 5,
                    borderRadius: 999,
                    background: isLight
                      ? 'rgba(42, 34, 25, 0.08)'
                      : 'rgba(255, 248, 240, 0.08)',
                    overflow: 'hidden'
                  }}
                >
                  <div
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          (streakStats.weeklyReadMinutes /
                            Math.max(1, notifPrefs.weeklyGoalMinutes)) *
                            100
                        )
                      )}%`,
                      height: '100%',
                      borderRadius: 999,
                      background:
                        streakStats.weeklyReadMinutes >= notifPrefs.weeklyGoalMinutes
                          ? '#79ab86'
                          : '#d9a962',
                      transition: 'width 0.35s ease'
                    }}
                  />
                </div>

                {pushStatusMsg && (
                  <div
                    style={{
                      fontSize: 11,
                      color: pushStatusMsg.startsWith('✓')
                        ? isLight
                          ? '#255634'
                          : '#b8e0c1'
                        : secondaryText,
                      fontWeight: 500
                    }}
                  >
                    {pushStatusMsg}
                  </div>
                )}
              </div>
            )}

            {activeSpectrumBook && (() => {
              const activeStats =
                (activeSpectrumBook.id !== undefined && statsByBookId.get(activeSpectrumBook.id)) || {
                  totalSeconds: 0,
                  sessionCount: 0,
                  longestSeconds: 0,
                  avgSeconds: 0,
                  daysMap: new Map<string, number>(),
                  uniqueDaysCount: 0,
                  lastPickedUpKey: null,
                  sessions: []
                };

              const activeDim = getBookDimensions(activeSpectrumBook);
              const savedEntriesCount =
                activeSpectrumBook.id !== undefined
                  ? entriesByBook.get(activeSpectrumBook.id)?.length || 0
                  : 0;
              const statusKey = activeSpectrumBook.readingStatus || 'unread';
              const statusLabel =
                statusKey === 'reading'
                  ? 'Currently Reading'
                  : statusKey === 'finished'
                  ? 'Finished'
                  : statusKey === 'favorite'
                  ? 'Favorite'
                  : 'To Read';
              const userReviewText = (activeSpectrumBook.personalNotes || '').trim();
              const pubSynopsisText =
                activeSpectrumBook.review &&
                activeSpectrumBook.review.trim() !== 'No publisher synopsis recorded.'
                  ? activeSpectrumBook.review.trim()
                  : '';
              const combinedSpectrumText = userReviewText || pubSynopsisText;
              const hasRealSynopsis = Boolean(combinedSpectrumText);

              const pillBadgeStyle: CSSProperties = {
                fontSize: 11,
                fontWeight: 600,
                padding: '3px 9px',
                borderRadius: 999,
                background: isLight ? 'rgba(42, 34, 25, 0.065)' : 'rgba(255, 248, 240, 0.065)',
                border: cardBorder,
                color: secondaryText,
                whiteSpace: 'nowrap'
              };

              return (
                <div
                  style={{
                    background: cardBg,
                    border: cardBorder,
                    borderRadius: 22,
                    padding: isMobile ? 16 : 22,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 16,
                    boxShadow: isLight
                      ? '0 10px 28px rgba(70, 52, 30, 0.07)'
                      : '0 16px 36px rgba(0, 0, 0, 0.45)'
                  }}
                >
                  {/* Header Block: Stacks cleanly vertically on phones so buttons NEVER overlap cover or crush title! */}
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: isMobile ? 'column' : 'row',
                      flexWrap: isMobile ? 'nowrap' : 'wrap',
                      justifyContent: 'space-between',
                      alignItems: isMobile ? 'stretch' : 'flex-start',
                      gap: 14
                    }}
                  >
                    {/* Book Cover + Full Title, Author, Rating & Metadata Pills */}
                    <div
                      style={{
                        display: 'flex',
                        gap: 14,
                        alignItems: 'flex-start',
                        minWidth: isMobile ? 0 : 260,
                        flex: isMobile ? 'none' : '1 1 280px'
                      }}
                    >
                      {getInstantCoverSrc(activeSpectrumBook) ? (
                        <img
                          src={getInstantCoverSrc(activeSpectrumBook)}
                          alt={activeSpectrumBook.title}
                          decoding="async"
                          style={{
                            width: isMobile ? 64 : 70,
                            height: isMobile ? 96 : 104,
                            objectFit: 'cover',
                            borderRadius: 8,
                            flexShrink: 0,
                            boxShadow: '0 6px 16px rgba(0, 0, 0, 0.34)'
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            width: isMobile ? 64 : 70,
                            height: isMobile ? 96 : 104,
                            borderRadius: 8,
                            background:
                              activeSpectrumBook.extractedColor ||
                              activeSpectrumBook.color ||
                              '#4a372c',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: '#f5f0e8',
                            fontSize: 10.5,
                            fontWeight: 700,
                            textAlign: 'center',
                            padding: 6,
                            flexShrink: 0,
                            boxSizing: 'border-box',
                            boxShadow: '0 6px 16px rgba(0, 0, 0, 0.34)'
                          }}
                        >
                          {activeSpectrumBook.title.split(' ').slice(0, 3).join(' ')}
                        </div>
                      )}

                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: isMobile ? 16.5 : 18.5,
                            fontWeight: 700,
                            color: primaryText,
                            lineHeight: 1.26,
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                            wordBreak: 'break-word'
                          }}
                        >
                          {activeSpectrumBook.title}
                        </div>

                        <div
                          style={{
                            fontSize: 13,
                            color: secondaryText,
                            marginTop: 4,
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            gap: 6
                          }}
                        >
                          <span style={{ fontWeight: 500 }}>{activeSpectrumBook.author}</span>
                          {activeSpectrumBook.rating > 0 && (
                            <>
                              <span style={{ opacity: 0.45 }}>·</span>
                              <span style={{ color: isLight ? '#b07d2b' : '#d9a962', fontSize: 12 }}>
                                {'★'.repeat(activeSpectrumBook.rating)}
                              </span>
                            </>
                          )}
                        </div>

                        {/* Metadata Pills: Status, Pages/Format, Saved Pages, ISBN */}
                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            gap: 6,
                            marginTop: 8
                          }}
                        >
                          <span
                            style={{
                              ...pillBadgeStyle,
                              background:
                                statusKey === 'reading'
                                  ? 'rgba(132, 169, 140, 0.20)'
                                  : statusKey === 'finished'
                                  ? 'rgba(217, 169, 98, 0.18)'
                                  : pillBadgeStyle.background,
                              color:
                                statusKey === 'reading'
                                  ? isLight
                                    ? '#284d35'
                                    : '#cce3d1'
                                  : statusKey === 'finished'
                                  ? isLight
                                    ? '#825a1a'
                                    : '#edd09d'
                                  : secondaryText
                            }}
                          >
                            {statusLabel}
                          </span>

                          {(activeSpectrumBook.isFavorite ||
                            activeSpectrumBook.readingStatus === 'favorite') && (
                            <span
                              style={{
                                ...pillBadgeStyle,
                                background: 'rgba(247, 184, 201, 0.24)',
                                border: '1px solid rgba(247, 184, 201, 0.5)',
                                color: isLight ? '#9c2d4b' : '#f9c2d1'
                              }}
                            >
                              ♥ Favorite
                            </span>
                          )}

                          <span style={pillBadgeStyle}>
                            {activeSpectrumBook.pageCount || 300} p ·{' '}
                            {activeDim.isHardcover ? 'Hardcover' : 'Paperback'}
                          </span>

                          {savedEntriesCount > 0 && (
                            <span
                              style={{
                                ...pillBadgeStyle,
                                color: isLight ? '#284d35' : '#cce3d1',
                                background: 'rgba(132, 169, 140, 0.15)'
                              }}
                            >
                              {savedEntriesCount} saved
                            </span>
                          )}

                          {activeSpectrumBook.isbn && (
                            <span style={pillBadgeStyle}>ISBN {activeSpectrumBook.isbn}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Dedicated Action Buttons Bar (Full width on mobile so zero overlap with cover/title!) */}
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'nowrap',
                        gap: 8,
                        alignItems: 'center',
                        width: isMobile ? '100%' : 'auto'
                      }}
                    >
                      <button
                        onClick={() =>
                          activeSpectrumBook.id !== undefined &&
                          onStartBookTimer(activeSpectrumBook.id)
                        }
                        style={{
                          flex: isMobile ? 1 : 'initial',
                          height: 39,
                          padding: isMobile ? '0 10px' : '0 14px',
                          borderRadius: 11,
                          border: isFestive
                            ? '1px solid rgba(223, 180, 106, 0.52)'
                            : '1px solid rgba(132, 169, 140, 0.48)',
                          background: isFestive
                            ? isLight
                              ? '#1f3d28'
                              : 'rgba(38, 76, 48, 0.58)'
                            : isLight
                            ? '#2b4734'
                            : 'rgba(132, 169, 140, 0.22)',
                          color: '#edf5ef',
                          fontSize: 12.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                          whiteSpace: 'nowrap'
                        }}
                      >
                        <svg
                          width="15"
                          height="15"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.1"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <line x1="10" y1="2" x2="14" y2="2" />
                          <line x1="12" y1="2" x2="12" y2="5" />
                          <circle cx="12" cy="13.5" r="8" />
                          <polyline points="12 9.5 12 13.5 14.8 15.2" />
                        </svg>
                        <span>Start Timer</span>
                      </button>

                      <button
                        onClick={() => {
                          audioManager.playButtonHum();
                          setIsAddTimeOpen((v) => !v);
                        }}
                        style={{
                          flex: isMobile ? 1 : 'initial',
                          height: 39,
                          padding: isMobile ? '0 10px' : '0 13px',
                          borderRadius: 11,
                          border: cardBorder,
                          background: isLight
                            ? 'rgba(42, 34, 25, 0.07)'
                            : 'rgba(255, 248, 240, 0.08)',
                          color: primaryText,
                          fontSize: 12.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap'
                        }}
                      >
                        {isAddTimeOpen ? '✕ Cancel' : '+ Add Time'}
                      </button>

                      <button
                        onClick={() =>
                          activeSpectrumBook.id !== undefined &&
                          onOpenBookReader(activeSpectrumBook.id, 0)
                        }
                        title="Open Saved Pages"
                        style={{
                          width: 39,
                          height: 39,
                          flexShrink: 0,
                          borderRadius: 11,
                          border: '1px solid rgba(132, 169, 140, 0.4)',
                          background: 'rgba(132, 169, 140, 0.16)',
                          cursor: 'pointer',
                          fontSize: 16
                        }}
                      >
                        📖
                      </button>

                      <button
                        onClick={() =>
                          activeSpectrumBook.id !== undefined &&
                          onInspectOnShelf(activeSpectrumBook.id)
                        }
                        title="Locate on 3D Shelf"
                        style={{
                          width: 39,
                          height: 39,
                          flexShrink: 0,
                          borderRadius: 11,
                          border: cardBorder,
                          background: isLight
                            ? 'rgba(42, 34, 25, 0.06)'
                            : 'rgba(255, 248, 240, 0.07)',
                          cursor: 'pointer',
                          fontSize: 16
                        }}
                      >
                        {isFestive ? '🎄' : '🪵'}
                      </button>
                    </div>
                  </div>

                  {/* Book Synopsis / Description Preview (Expandable on tap!) */}
                  {hasRealSynopsis && (
                    <div
                      onClick={() => setIsSpectrumInfoExpanded((v) => !v)}
                      style={{
                        padding: '10px 13px',
                        borderRadius: 13,
                        background: isLight
                          ? 'rgba(42, 34, 25, 0.038)'
                          : 'rgba(255, 248, 240, 0.03)',
                        border: cardBorder,
                        cursor: 'pointer'
                      }}
                    >
                      <div
                        style={{
                          fontSize: 12.5,
                          lineHeight: 1.48,
                          color: secondaryText,
                          ...(isSpectrumInfoExpanded
                            ? {}
                            : {
                                display: '-webkit-box',
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: 'vertical',
                                overflow: 'hidden'
                              })
                        }}
                      >
                        {combinedSpectrumText}
                      </div>
                      {combinedSpectrumText.length > 135 && (
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: isLight ? '#7a5c38' : '#c9b293',
                            marginTop: 4
                          }}
                        >
                          {isSpectrumInfoExpanded ? 'Show less' : 'Read synopsis'}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Inline Manual "+ Add Time" Drawer */}
                  {isAddTimeOpen && activeSpectrumBook.id !== undefined && (
                    <div
                      style={{
                        padding: isMobile ? 12 : 14,
                        borderRadius: 15,
                        background: isLight
                          ? 'rgba(42, 34, 25, 0.05)'
                          : 'rgba(255, 248, 240, 0.045)',
                        border: cardBorder,
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10
                      }}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: secondaryText }}>
                          Quick log:
                        </span>
                        {[15, 30, 45, 60].map((preset) => (
                          <button
                            key={preset}
                            onClick={() => setManualMinutes(preset)}
                            style={{
                              padding: '5px 10px',
                              borderRadius: 8,
                              border: cardBorder,
                              background:
                                manualMinutes === preset
                                  ? 'rgba(132, 169, 140, 0.28)'
                                  : 'transparent',
                              color: primaryText,
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer'
                            }}
                          >
                            +{preset}m
                          </button>
                        ))}
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        <input
                          type="number"
                          min={1}
                          max={720}
                          value={manualMinutes}
                          onChange={(e) => setManualMinutes(Number(e.target.value) || 1)}
                          style={{
                            width: 68,
                            padding: '6px 8px',
                            borderRadius: 9,
                            border: cardBorder,
                            background: isLight ? '#fffdf9' : '#181411',
                            color: primaryText,
                            fontSize: 12.5,
                            fontWeight: 600
                          }}
                        />
                        <span style={{ fontSize: 12, color: secondaryText }}>min on</span>
                        <input
                          type="date"
                          value={manualDateKey}
                          onChange={(e) => setManualDateKey(e.target.value)}
                          style={{
                            padding: '6px 9px',
                            borderRadius: 9,
                            border: cardBorder,
                            background: isLight ? '#fffdf9' : '#181411',
                            color: primaryText,
                            fontSize: 12
                          }}
                        />
                        <button
                          onClick={() => {
                            onAddManualReadingTime(
                              activeSpectrumBook.id!,
                              manualMinutes,
                              manualDateKey
                            );
                            setIsAddTimeOpen(false);
                          }}
                          style={{
                            padding: '7px 14px',
                            borderRadius: 9,
                            border: 'none',
                            background: isLight ? '#241f1b' : '#e8dfd3',
                            color: isLight ? '#f5f0e8' : '#1b1714',
                            fontSize: 12,
                            fontWeight: 700,
                            cursor: 'pointer'
                          }}
                        >
                          Save Time
                        </button>
                      </div>
                    </div>
                  )}

                  {/* 4 Key Reading Progress Statistics Cards */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)',
                      gap: 10
                    }}
                  >
                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: 14,
                        background: isLight
                          ? 'rgba(42, 34, 25, 0.045)'
                          : 'rgba(255, 248, 240, 0.035)',
                        border: cardBorder
                      }}
                    >
                      <div style={{ fontSize: 11, color: secondaryText, fontWeight: 600 }}>
                        Total Time Read
                      </div>
                      <div style={{ fontSize: 21, fontWeight: 700, color: primaryText, marginTop: 4 }}>
                        {formatDurationHuman(activeStats.totalSeconds)}
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: 14,
                        background: isLight
                          ? 'rgba(42, 34, 25, 0.045)'
                          : 'rgba(255, 248, 240, 0.035)',
                        border: cardBorder
                      }}
                    >
                      <div style={{ fontSize: 11, color: secondaryText, fontWeight: 600 }}>
                        Days Picked Up
                      </div>
                      <div style={{ fontSize: 21, fontWeight: 700, color: primaryText, marginTop: 4 }}>
                        {activeStats.uniqueDaysCount}{' '}
                        <span style={{ fontSize: 13, fontWeight: 500, color: secondaryText }}>
                          {activeStats.uniqueDaysCount === 1 ? 'day' : 'days'}
                        </span>
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: 14,
                        background: isLight
                          ? 'rgba(42, 34, 25, 0.045)'
                          : 'rgba(255, 248, 240, 0.035)',
                        border: cardBorder
                      }}
                    >
                      <div style={{ fontSize: 11, color: secondaryText, fontWeight: 600 }}>
                        Sessions · Avg
                      </div>
                      <div style={{ fontSize: 21, fontWeight: 700, color: primaryText, marginTop: 4 }}>
                        {activeStats.sessionCount}{' '}
                        <span style={{ fontSize: 12.5, fontWeight: 500, color: secondaryText }}>
                          · {formatDurationHuman(activeStats.avgSeconds)}
                        </span>
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: 14,
                        background: isLight
                          ? 'rgba(42, 34, 25, 0.045)'
                          : 'rgba(255, 248, 240, 0.035)',
                        border: cardBorder
                      }}
                    >
                      <div style={{ fontSize: 11, color: secondaryText, fontWeight: 600 }}>
                        Last Picked Up
                      </div>
                      <div style={{ fontSize: 18, fontWeight: 700, color: primaryText, marginTop: 6 }}>
                        {activeStats.lastPickedUpKey
                          ? formatFriendlyDateKey(activeStats.lastPickedUpKey)
                          : 'Not yet'}
                      </div>
                    </div>
                  </div>

                  {/* Visual 28-Day Pickup Strip + Recent Reading Days Chips */}
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      padding: '14px 16px',
                      borderRadius: 16,
                      background: isLight
                        ? 'rgba(42, 34, 25, 0.035)'
                        : 'rgba(255, 248, 240, 0.025)',
                      border: cardBorder
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 6
                      }}
                    >
                      <span style={{ fontSize: 12, fontWeight: 700, color: primaryText }}>
                        Days Picked Up (Last 28 Days)
                      </span>
                      {activeStats.longestSeconds > 0 && (
                        <span style={{ fontSize: 11, color: secondaryText }}>
                          Longest session: {formatDurationHuman(activeStats.longestSeconds)}
                        </span>
                      )}
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: isMobile ? 'repeat(14, 1fr)' : 'repeat(28, 1fr)',
                        gap: 5
                      }}
                    >
                      {last28Days.map((day) => {
                        const sec = activeStats.daysMap.get(day.key) || 0;
                        const intensity =
                          sec <= 0 ? 0 : sec < 20 * 60 ? 0.38 : sec < 45 * 60 ? 0.68 : 0.96;

                        return (
                          <div
                            key={day.key}
                            title={`${day.label}: ${sec > 0 ? formatDurationHuman(sec) : 'No session'}`}
                            style={{
                              height: 22,
                              borderRadius: 6,
                              background:
                                intensity === 0
                                  ? isLight
                                    ? 'rgba(42, 34, 25, 0.07)'
                                    : 'rgba(255, 248, 240, 0.06)'
                                  : isFestive
                                  ? `rgba(46, 114, 64, ${Math.min(1, intensity + 0.08)})`
                                  : `rgba(126, 173, 136, ${intensity})`,
                              border:
                                day.daysAgo === 0
                                  ? '1.5px solid rgba(217, 169, 98, 0.85)'
                                  : '1px solid transparent',
                              transition: 'all 0.15s ease'
                            }}
                          />
                        );
                      })}
                    </div>

                    {activeStats.sessions.length > 0 ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, marginTop: 4 }}>
                        {activeStats.sessions.slice(0, 10).map((sess) => (
                          <div
                            key={sess.id}
                            style={{
                              padding: '5px 10px',
                              borderRadius: 999,
                              background: isLight
                                ? 'rgba(42, 34, 25, 0.06)'
                                : 'rgba(255, 248, 240, 0.06)',
                              border: cardBorder,
                              fontSize: 11.5,
                              color: primaryText,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6
                            }}
                          >
                            <span style={{ fontWeight: 600 }}>
                              {formatFriendlyDateKey(sess.dateKey)}
                            </span>
                            <span style={{ opacity: 0.45 }}>·</span>
                            <span
                              style={{
                                color: isLight ? '#2d5a3b' : '#a8cfb1',
                                fontWeight: 700
                              }}
                            >
                              {formatDurationHuman(sess.durationSeconds)}
                            </span>
                            <span style={{ fontSize: 10.5, color: secondaryText }}>
                              ({sess.mode === 'manual' ? 'added' : sess.mode})
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div style={{ fontSize: 12, color: secondaryText, marginTop: 2 }}>
                        No reading sessions logged yet — tap <strong>Start Timer</strong> or{' '}
                        <strong>+ Add Time</strong> above.
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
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
                        gap: 10,
                        boxShadow: isFestive
                          ? isLight
                            ? '0 8px 20px rgba(48, 76, 54, 0.07), inset 0 2px 0 rgba(223, 180, 106, 0.35)'
                            : '0 12px 26px rgba(0, 0, 0, 0.44), inset 0 1.5px 0 rgba(223, 180, 106, 0.28)'
                          : 'none'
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
                              border: isFestive
                                ? '1px solid rgba(223, 180, 106, 0.48)'
                                : '1px solid rgba(132, 169, 140, 0.42)',
                              background: isFestive
                                ? isLight
                                  ? '#1f3d28'
                                  : 'rgba(38, 76, 48, 0.56)'
                                : isLight
                                ? '#241f1b'
                                : 'rgba(132, 169, 140, 0.20)',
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
                top: 0,
                left: 0,
                right: 0,
                height: 'var(--app-height, 100dvh)',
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
