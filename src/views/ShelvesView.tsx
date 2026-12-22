import { useState, useMemo } from 'react';
import type { BookPageEntry, SavedBook, ShelfCollection } from '../db';
import { getBookDimensions } from '../books/bookUtils';
import { audioManager } from '../audio/SoundSystem';
import {
  FestiveTabBackdrop,
  MiniBronzeTreeBookend,
  MiniShelfGarlandTrim
} from '../components/FestiveTabBackdrop';

const QUICK_SHELF_PRESETS = ['Favorites', 'To Read', 'Classics', 'Sci-Fi & Fantasy', 'Archive'];
const FESTIVE_SHELF_PRESETS = ['Holiday Reads', 'Favorites', 'To Read', 'Classics', 'Sci-Fi & Fantasy'];

export function ShelvesView({
  shelves,
  activeShelfId,
  allBooks,
  allEntries,
  isLight,
  isMobile,
  isFestive = false,
  onSelectShelf,
  onCreateShelf,
  onRenameShelf,
  onDeleteShelf
}: {
  shelves: ShelfCollection[];
  activeShelfId: number;
  allBooks: SavedBook[];
  allEntries: BookPageEntry[];
  isLight: boolean;
  isMobile: boolean;
  isFestive?: boolean;
  onSelectShelf: (shelfId: number) => void;
  onCreateShelf: (name: string) => Promise<void>;
  onRenameShelf: (shelfId: number, newName: string) => Promise<void>;
  onDeleteShelf: (shelfId: number) => Promise<void>;
}) {
  const [isCreating, setIsCreating] = useState(false);
  const [newShelfName, setNewShelfName] = useState('');
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const entriesPerBook = useMemo(() => {
    const map = new Map<number, number>();
    for (const e of allEntries) {
      map.set(e.bookId, (map.get(e.bookId) || 0) + 1);
    }
    return map;
  }, [allEntries]);

  const booksByShelf = useMemo(() => {
    const map = new Map<number, SavedBook[]>();
    for (const s of shelves) {
      if (s.id !== undefined) map.set(s.id, []);
    }
    const fallbackId = shelves[0]?.id ?? 1;
    for (const b of allBooks) {
      const sid = b.shelfCollectionId ?? fallbackId;
      const list = map.get(sid) || [];
      list.push(b);
      map.set(sid, list);
    }
    return map;
  }, [shelves, allBooks]);

  const pageBg = isFestive
    ? isLight
      ? 'radial-gradient(circle at 50% 0%, #e7ece5 0%, #e4dac9 55%, #d8cab6 100%)'
      : 'radial-gradient(circle at 50% 0%, #17231b 0%, #13100e 58%, #0d0b09 100%)'
    : isLight
    ? 'radial-gradient(circle at 50% 0%, #ede4d5 0%, #e3d7c5 65%, #d8cab6 100%)'
    : 'radial-gradient(circle at 50% 0%, #1b1614 0%, #120f0d 60%, #0d0b09 100%)';
  const cardBg = isLight ? 'rgba(248, 242, 232, 0.90)' : 'rgba(28, 23, 20, 0.86)';
  const cardBorder = isFestive
    ? isLight
      ? '1px solid rgba(58, 98, 68, 0.22)'
      : '1px solid rgba(223, 180, 106, 0.18)'
    : isLight
    ? '1px solid rgba(112, 88, 60, 0.18)'
    : '1px solid rgba(255, 248, 240, 0.11)';
  const primaryText = isLight ? '#221c16' : '#f5f0e8';
  const secondaryText = isLight ? '#6e5f4e' : '#a39a90';

  const handleSubmitCreate = async () => {
    const trimmed = newShelfName.trim();
    if (!trimmed) return;
    audioManager.playButtonHum();
    await onCreateShelf(trimmed);
    setNewShelfName('');
    setIsCreating(false);
  };

  return (
    <div
      className="seamless-glass-scroll"
      style={{
        position: 'absolute',
        inset: 0,
        background: pageBg,
        overflowY: 'auto',
        overflowX: 'hidden',
        paddingTop: isMobile ? 'calc(env(safe-area-inset-top, 0px) + 68px)' : 84,
        paddingBottom: isMobile
          ? 'calc(env(safe-area-inset-bottom, 16px) + var(--kb-inset, 0px) + 86px)'
          : 60,
        paddingLeft: isMobile ? 14 : 36,
        paddingRight: isMobile ? 14 : 36,
        zIndex: 25,
        boxSizing: 'border-box',
        touchAction: 'pan-y'
      }}
    >
      {isFestive && <FestiveTabBackdrop isLight={isLight} />}
      <div style={{ maxWidth: 1080, margin: '0 auto', position: 'relative', zIndex: 2 }}>
        {/* Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            marginBottom: 18
          }}
        >
          <div>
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
              <span>Shelves</span>
              {isFestive && <span style={{ fontSize: isMobile ? 17 : 20 }}>🎄</span>}
            </h1>
            <div style={{ fontSize: 12.5, color: secondaryText, marginTop: 2 }}>
              {shelves.length} {shelves.length === 1 ? 'shelf' : 'shelves'} · {allBooks.length}{' '}
              {allBooks.length === 1 ? 'book' : 'books'} total
            </div>
          </div>

          <button
            onClick={() => {
              audioManager.playButtonHum();
              setIsCreating((v) => !v);
            }}
            style={{
              padding: '9px 16px',
              borderRadius: 12,
              border: isFestive
                ? '1px solid rgba(223, 180, 106, 0.52)'
                : '1px solid rgba(132, 169, 140, 0.45)',
              background: isFestive
                ? isLight
                  ? '#1f3b28'
                  : 'rgba(38, 76, 48, 0.62)'
                : isLight
                ? '#26201b'
                : 'rgba(132, 169, 140, 0.22)',
              color: '#eaf4ec',
              fontWeight: 600,
              fontSize: 13,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 6
            }}
          >
            <span style={{ fontSize: 16, lineHeight: 1 }}>+</span>
            <span>New Shelf</span>
          </button>
        </div>

        {/* Inline New Shelf Creator */}
        {isCreating && (
          <div
            style={{
              background: cardBg,
              border: cardBorder,
              borderRadius: 20,
              padding: isMobile ? 14 : 18,
              marginBottom: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              boxShadow: isLight
                ? '0 10px 24px rgba(70, 52, 30, 0.08)'
                : '0 16px 36px rgba(0, 0, 0, 0.48)'
            }}
          >
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                autoFocus
                placeholder="Shelf name (e.g. Summer Batch, Sci-Fi)…"
                value={newShelfName}
                onChange={(e) => setNewShelfName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newShelfName.trim()) {
                    handleSubmitCreate();
                  }
                }}
                style={{
                  flex: 1,
                  padding: '10px 13px',
                  borderRadius: 12,
                  border: cardBorder,
                  background: isLight ? '#faf5ec' : 'rgba(255, 248, 240, 0.06)',
                  color: primaryText,
                  fontSize: 14,
                  outline: 'none'
                }}
              />
              <button
                disabled={!newShelfName.trim()}
                onClick={handleSubmitCreate}
                style={{
                  padding: '0 16px',
                  borderRadius: 12,
                  border: '1px solid rgba(132, 169, 140, 0.5)',
                  background: newShelfName.trim()
                    ? isLight
                      ? '#26201b'
                      : 'rgba(132, 169, 140, 0.28)'
                    : 'rgba(128,120,112,0.15)',
                  color: newShelfName.trim() ? '#eaf4ec' : secondaryText,
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: newShelfName.trim() ? 'pointer' : 'not-allowed'
                }}
              >
                Create
              </button>
              <button
                onClick={() => {
                  setIsCreating(false);
                  setNewShelfName('');
                }}
                style={{
                  width: 38,
                  borderRadius: 12,
                  border: cardBorder,
                  background: 'transparent',
                  color: secondaryText,
                  cursor: 'pointer',
                  fontSize: 14
                }}
              >
                ✕
              </button>
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(isFestive ? FESTIVE_SHELF_PRESETS : QUICK_SHELF_PRESETS).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setNewShelfName(preset)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 999,
                    border: cardBorder,
                    background: isLight ? 'rgba(42,34,25,0.06)' : 'rgba(255,248,240,0.06)',
                    color: secondaryText,
                    fontSize: 11.5,
                    fontWeight: 500,
                    cursor: 'pointer'
                  }}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Shelves Grid */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fill, minmax(310px, 1fr))',
            gap: isMobile ? 14 : 18
          }}
        >
          {shelves.map((shelf) => {
            const sid = shelf.id!;
            const isCurrent = sid === activeShelfId;
            const shelfBooks = booksByShelf.get(sid) || [];
            const savedCount = shelfBooks.reduce(
              (acc, b) => acc + ((b.id !== undefined && entriesPerBook.get(b.id)) || 0),
              0
            );
            const isRenaming = renamingId === sid;
            const isConfirmingDelete = confirmDeleteId === sid;

            return (
              <div
                key={sid}
                onClick={() => {
                  if (isRenaming || isConfirmingDelete) return;
                  audioManager.playDeepSoftWhoosh();
                  onSelectShelf(sid);
                }}
                style={{
                  background: cardBg,
                  border: isCurrent
                    ? isFestive
                      ? '1.5px solid rgba(223, 180, 106, 0.65)'
                      : '1.5px solid rgba(132, 169, 140, 0.65)'
                    : cardBorder,
                  borderRadius: 20,
                  padding: isMobile ? 14 : 18,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  cursor: isRenaming ? 'default' : 'pointer',
                  boxShadow: isCurrent
                    ? isLight
                      ? '0 12px 28px rgba(62, 104, 74, 0.14)'
                      : '0 14px 34px rgba(0, 0, 0, 0.56)'
                    : isLight
                    ? '0 8px 20px rgba(70, 52, 30, 0.06)'
                    : '0 10px 26px rgba(0, 0, 0, 0.42)',
                  transition: 'transform 0.16s ease, border-color 0.16s ease'
                }}
              >
                {/* Top Row: Name + Active Pill + Edit/Delete */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  {isRenaming ? (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      style={{ display: 'flex', gap: 6, flex: 1 }}
                    >
                      <input
                        type="text"
                        autoFocus
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={async (e) => {
                          if (e.key === 'Enter' && renameDraft.trim()) {
                            await onRenameShelf(sid, renameDraft.trim());
                            setRenamingId(null);
                          } else if (e.key === 'Escape') {
                            setRenamingId(null);
                          }
                        }}
                        style={{
                          flex: 1,
                          padding: '5px 9px',
                          borderRadius: 9,
                          border: cardBorder,
                          background: isLight ? '#fffaf2' : 'rgba(255,248,240,0.08)',
                          color: primaryText,
                          fontSize: 13.5,
                          outline: 'none'
                        }}
                      />
                      <button
                        onClick={async () => {
                          if (renameDraft.trim()) {
                            await onRenameShelf(sid, renameDraft.trim());
                          }
                          setRenamingId(null);
                        }}
                        style={{
                          padding: '5px 10px',
                          borderRadius: 9,
                          border: 'none',
                          background: 'rgba(132, 169, 140, 0.30)',
                          color: isLight ? '#1f3a27' : '#e6f2e8',
                          fontWeight: 600,
                          fontSize: 12,
                          cursor: 'pointer'
                        }}
                      >
                        ✓
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, overflow: 'hidden' }}>
                      <span
                        style={{
                          fontSize: 16,
                          fontWeight: 700,
                          color: primaryText,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis'
                        }}
                      >
                        {shelf.name}
                      </span>
                      {isCurrent && (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: 999,
                            background: isFestive
                              ? isLight
                                ? 'rgba(42, 92, 56, 0.18)'
                                : 'rgba(46, 88, 56, 0.46)'
                              : isLight
                              ? 'rgba(76, 130, 92, 0.18)'
                              : 'rgba(132, 169, 140, 0.24)',
                            border: isFestive ? '1px solid rgba(223, 180, 106, 0.36)' : 'none',
                            color: isLight ? '#234c30' : '#d6ecd9',
                            flexShrink: 0
                          }}
                        >
                          {isFestive ? '🎄 Active' : 'Active'}
                        </span>
                      )}
                    </div>
                  )}

                  {!isRenaming && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      style={{ display: 'flex', gap: 5, flexShrink: 0 }}
                    >
                      <button
                        onClick={() => {
                          audioManager.playButtonHum();
                          setConfirmDeleteId(null);
                          setRenamingId(sid);
                          setRenameDraft(shelf.name);
                        }}
                        title="Rename Shelf"
                        style={{
                          width: 30,
                          height: 30,
                          borderRadius: 8,
                          border: cardBorder,
                          background: isLight ? 'rgba(0,0,0,0.04)' : 'rgba(255,248,240,0.06)',
                          cursor: 'pointer',
                          fontSize: 12.5
                        }}
                      >
                        ✏️
                      </button>
                      {shelves.length > 1 && (
                        <button
                          onClick={async () => {
                            audioManager.playButtonHum();
                            if (isConfirmingDelete) {
                              await onDeleteShelf(sid);
                              setConfirmDeleteId(null);
                            } else {
                              setConfirmDeleteId(sid);
                            }
                          }}
                          title={isConfirmingDelete ? 'Tap again to confirm delete' : 'Delete Shelf'}
                          style={{
                            height: 30,
                            padding: isConfirmingDelete ? '0 9px' : '0',
                            width: isConfirmingDelete ? 'auto' : 30,
                            borderRadius: 8,
                            border: isConfirmingDelete
                              ? '1px solid rgba(225, 85, 75, 0.55)'
                              : cardBorder,
                            background: isConfirmingDelete
                              ? 'rgba(220, 65, 55, 0.22)'
                              : isLight
                              ? 'rgba(0,0,0,0.04)'
                              : 'rgba(255,248,240,0.06)',
                            color: isConfirmingDelete ? '#f5b5b0' : primaryText,
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer'
                          }}
                        >
                          {isConfirmingDelete ? 'Delete?' : '🗑️'}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Mini Wooden Bookcase Spine Strip Preview */}
                <div
                  style={{
                    position: 'relative',
                    background: isLight
                      ? 'linear-gradient(180deg, rgba(162, 130, 96, 0.22) 0%, rgba(145, 113, 80, 0.34) 100%)'
                      : 'linear-gradient(180deg, rgba(64, 45, 32, 0.48) 0%, rgba(46, 32, 22, 0.72) 100%)',
                    borderRadius: 13,
                    padding: '14px 12px 0',
                    border: isLight
                      ? '1px solid rgba(140, 108, 74, 0.25)'
                      : '1px solid rgba(140, 105, 75, 0.22)'
                  }}
                >
                  {isFestive && <MiniShelfGarlandTrim isLight={isLight} />}
                  <div
                    style={{
                      height: 76,
                      display: 'flex',
                      alignItems: 'flex-end',
                      justifyContent: 'center',
                      gap: 2.5,
                      overflow: 'hidden'
                    }}
                  >
                    {shelfBooks.length === 0 ? (
                      <span
                        style={{
                          alignSelf: 'center',
                          fontSize: 12,
                          color: secondaryText,
                          opacity: 0.75
                        }}
                      >
                        Empty shelf — tap to open & add books
                      </span>
                    ) : (
                      <>
                        {shelfBooks.slice(0, 16).map((b) => {
                          const dim = getBookDimensions(b);
                          const w = Math.max(10, Math.min(22, Math.round(dim.thickness * 34)));
                          const h = Math.max(48, Math.min(72, Math.round(dim.height * 30)));
                          const c = b.extractedColor || b.color || '#5c4332';
                          return (
                            <div
                              key={b.id}
                              style={{
                                width: w,
                                height: h,
                                borderRadius: '2px 2px 1px 1px',
                                background: b.spineUrl
                                  ? `url(${b.spineUrl}) center / 100% 100% no-repeat`
                                  : `linear-gradient(90deg, rgba(0,0,0,0.28) 0%, rgba(255,255,255,0.12) 25%, transparent 60%, rgba(0,0,0,0.32) 100%), ${c}`,
                                boxShadow: '0 2px 4px rgba(0,0,0,0.35)',
                                flexShrink: 0
                              }}
                            />
                          );
                        })}
                        {isFestive && <MiniBronzeTreeBookend height={46} />}
                      </>
                    )}
                  </div>
                  {/* Wooden Plank Ledge (+ Subtle Resting Snowdrifts when Festive) */}
                  <div
                    style={{
                      position: 'relative',
                      height: 9,
                      margin: '0 -12px',
                      borderRadius: '0 0 12px 12px',
                      background: isLight
                        ? 'linear-gradient(180deg, #b8946e 0%, #9c7a56 100%)'
                        : 'linear-gradient(180deg, #6e5039 0%, #513927 100%)'
                    }}
                  >
                    {isFestive && (
                      <>
                        <span
                          aria-hidden="true"
                          style={{
                            position: 'absolute',
                            left: 8,
                            top: -2.5,
                            width: 38,
                            height: 4,
                            borderRadius: '6px 6px 2px 2px',
                            background: isLight ? '#ffffff' : 'rgba(238, 234, 226, 0.88)'
                          }}
                        />
                        <span
                          aria-hidden="true"
                          style={{
                            position: 'absolute',
                            right: 10,
                            top: -2.5,
                            width: 32,
                            height: 4,
                            borderRadius: '6px 6px 2px 2px',
                            background: isLight ? '#ffffff' : 'rgba(238, 234, 226, 0.88)'
                          }}
                        />
                      </>
                    )}
                  </div>
                </div>

                {/* Footer Meta */}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12,
                    color: secondaryText
                  }}
                >
                  <span>
                    {shelfBooks.length} {shelfBooks.length === 1 ? 'book' : 'books'}
                    {savedCount > 0 ? ` · ${savedCount} saved` : ''}
                  </span>
                  <span style={{ fontWeight: 600, color: primaryText }}>
                    {isCurrent ? 'Open 3D Shelf →' : 'Switch Shelf →'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
