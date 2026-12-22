import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  db,
  type BookPageEntry,
  type BookReadingSession,
  type ReadingStatus,
  type SavedBook,
  type ShelfCollection
} from './db';
import { audioManager } from './audio/SoundSystem';
import {
  BOOKS_PER_SHELF,
  SHELF_HEIGHT_GAP,
  SHELF_THICKNESS,
  SHELF_WIDTH,
  BOOK_GAP,
  backfillMissingBookDimensions,
  computeAdaptiveShelfFraming,
  getBookDimensions,
  getInstantCoverSrc,
  extractRichCoverColor,
  cacheBookCoverLocally,
  prewarmBookCovers
} from './books/bookUtils';
import {
  SceneThemeController,
  CameraController,
  DarkFocusCurtain,
  NeutralLibraryLightingRig,
  ArchitecturalBookcase,
  ShelfBookend,
  GlidedPlacementPlane,
  GhostBookPreview,
  type LampMood
} from './scene/LibraryEnvironment';
import { BookMesh, type LiveBookPose } from './scene/BookMesh';
import {
  AddBookModal,
  type AddBookSavePayload,
  type EditBookSavePayload
} from './scanner/IsbnScannerModal';
import { OpenBookStudio } from './components/OpenBookStudio';
import {
  ReadingRoomView,
  type ReadingRoomFocusTarget
} from './views/ReadingRoomView';
import { ShelvesView } from './views/ShelvesView';
import {
  TrashcanDeleteDirector,
  type TrashcanDeleteRunSpec
} from './scene/TrashcanDeleteDirector';
import {
  ReadingTableDirector,
  type ChronometerMode,
  type ReadingTableSessionSpec,
  type ReadingTableStage
} from './scene/ReadingTableDirector';
import { FestiveHolidaySkin } from './scene/FestiveHolidaySkin';
import {
  persistFestiveSkinEnabled,
  readInitialFestiveSkinEnabled
} from './scene/festiveSkinUtils';
import {
  AdaptivePerformanceGovernor,
  detectHardwareQualityTier,
  getQualityProfile,
  loadGraphicsPreference,
  saveGraphicsPreference,
  setGlobalActiveQualityTier,
  type GraphicsPreference,
  type QualityTier
} from './scene/devicePerformance';
import {
  cancelBackgroundReadingTimerPush,
  computeReadingStreakStats,
  detectUnlockedMilestone,
  disableSmartPushSubscription,
  enableAndSubscribeSmartPush,
  fireLocalSystemNotification,
  loadNotificationPrefs,
  saveNotificationPrefs,
  scheduleBackgroundReadingTimerPush,
  syncSmartPushMetadata,
  triggerTestSmartPush,
  type NotificationPrefs
} from './notifications/notificationManager';
import {
  clearPersistedReadingSession,
  liveReadingActivity,
  loadPersistedReadingSession,
  savePersistedReadingSession
} from './notifications/liveReadingActivity';

function toLocalDateKey(ts: number): string {
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function formatChronometerDigits(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

const APP_BUILD_VERSION = 'v2.10.2';

function detectIsIOSDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator?.userAgent || '';
  if (/Android/i.test(ua)) return false;
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (window.navigator?.platform === 'MacIntel' && window.navigator?.maxTouchPoints > 1) ||
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window.navigator as any)?.standalone === true
  );
}

function detectIsIOSStandalone(): boolean {
  if (typeof window === 'undefined' || !detectIsIOSDevice()) return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window.navigator as any)?.standalone === true
  );
}

function computeExactViewportHeight(): number {
  if (typeof window === 'undefined') return 844;
  const innerH = window.innerHeight || document.documentElement.clientHeight || 844;
  const innerW = window.innerWidth || document.documentElement.clientWidth || 390;

  // ONLY on iOS Home Screen standalone mode: WebKit intermittently reports innerHeight 59pt short
  // (793 instead of 852 = screen.height - safe-area-inset-top) on reload/launch. Never apply this on
  // Android standalone, where window.screen.height includes Android's opaque top status & bottom nav bars!
  if (detectIsIOSStandalone() && window.screen) {
    const scrW = window.screen.width || 0;
    const scrH = window.screen.height || 0;
    const isLandscape = innerW > innerH;
    const fullLogicalH = isLandscape ? Math.min(scrW, scrH) : Math.max(scrW, scrH);
    if (fullLogicalH > innerH && fullLogicalH - innerH <= 120) {
      return fullLogicalH;
    }
  }

  const isIOS = detectIsIOSDevice();
  let visibleH = innerH;
  const clientH = document.documentElement?.clientHeight || 0;
  if (!isIOS && clientH > 200 && clientH < visibleH) {
    visibleH = clientH;
  }
  const vv = window.visualViewport;
  if (!isIOS && vv && (!vv.scale || vv.scale <= 1.05)) {
    const vvH = Math.round(vv.height);
    // Ignore soft-keyboard shrink (> 160px drop), but honor Android browser/OS bar insets (<= 160px)
    if (vvH > 200 && vvH < visibleH && innerH - vvH <= 160) {
      visibleH = vvH;
    }
  }

  return visibleH;
}

type AppTab = 'shelf' | 'shelves' | 'reading-room';

const requestGyroPermission = async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const DevOrient = DeviceOrientationEvent as any;
  if (typeof DevOrient?.requestPermission === 'function') {
    try {
      await DevOrient.requestPermission();
    } catch {
      // ignore
    }
  }
};

const DropdownBookItem = React.memo(function DropdownBookItem({
  book,
  entryCount,
  isHighlighted,
  onHover,
  onLeave,
  onClick
}: {
  book: SavedBook;
  entryCount: number;
  isHighlighted: boolean;
  onHover: () => void;
  onLeave: () => void;
  onClick: () => void;
}) {
  const [asyncColor, setAsyncColor] = useState<string | null>(null);
  const spineColor = book.extractedColor || asyncColor || book.color || '#3d3028';

  useEffect(() => {
    if (book.extractedColor || !book.coverUrl) return;
    let mounted = true;
    extractRichCoverColor(book.coverUrl, book.color || '#3d3028', book.id).then((hex) => {
      if (mounted) setAsyncColor(hex);
    });
    return () => {
      mounted = false;
    };
  }, [book.coverUrl, book.extractedColor, book.color, book.id]);

  return (
    <div
      onMouseEnter={onHover}
      onMouseLeave={onLeave}
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '9px 12px',
        borderRadius: 11,
        cursor: 'pointer',
        background: isHighlighted ? 'rgba(255, 248, 240, 0.12)' : 'rgba(255, 248, 240, 0.03)',
        border: '1px solid',
        borderColor: isHighlighted ? 'rgba(255, 248, 240, 0.18)' : 'transparent',
        transition: 'all 0.15s ease',
        marginBottom: 4
      }}
    >
      <div
        style={{
          width: 9,
          height: 30,
          borderRadius: 3,
          background: book.spineUrl
            ? `url(${book.spineUrl}) center / cover no-repeat`
            : spineColor,
          flexShrink: 0
        }}
      />
      <div style={{ overflow: 'hidden', flex: 1 }}>
        <div
          style={{
            color: '#f5f0e8',
            fontSize: 13,
            fontWeight: 600,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis'
          }}
        >
          {book.title}
        </div>
        <div
          style={{
            color: '#a39a90',
            fontSize: 11,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis'
          }}
        >
          {book.author}
          {entryCount > 0 ? ` · ${entryCount} saved` : ''}
        </div>
      </div>
      <span style={{ fontSize: 11, color: '#d9a962', fontWeight: 600 }}>★ {book.rating}</span>
    </div>
  );
});

export default function App() {
  return <MainShelfApp />;
}

function MainShelfApp() {
  const rawShelves = useLiveQuery(() => db.shelves.orderBy('createdAt').toArray());
  const rawBooks = useLiveQuery(() => db.books.toArray());
  const rawEntries = useLiveQuery(() => db.entries.orderBy('createdAt').toArray());
  const rawSessions = useLiveQuery(() => db.sessions.orderBy('createdAt').toArray());

  const shelves = useMemo(() => rawShelves ?? [], [rawShelves]);
  const allBooks = useMemo(() => rawBooks ?? [], [rawBooks]);
  const allEntries = useMemo(() => rawEntries ?? [], [rawEntries]);
  const allSessions = useMemo(() => rawSessions ?? [], [rawSessions]);

  const seedingShelfRef = useRef(false);
  useEffect(() => {
    if (rawShelves !== undefined && rawShelves.length === 0 && !seedingShelfRef.current) {
      seedingShelfRef.current = true;
      db.shelves
        .add({ name: 'Main Shelf', createdAt: Date.now() })
        .finally(() => {
          seedingShelfRef.current = false;
        });
    }
  }, [rawShelves]);

  useEffect(() => {
    if (allBooks.length > 0) {
      prewarmBookCovers(allBooks);
      backfillMissingBookDimensions(allBooks);
    }
  }, [allBooks]);

  const [storedShelfId, setStoredShelfId] = useState<number>(() => {
    const saved = typeof window !== 'undefined' ? Number(localStorage.getItem('books_active_shelf_id')) : 0;
    return saved > 0 ? saved : 1;
  });

  const defaultShelfId = shelves[0]?.id ?? 1;
  const activeShelfId = useMemo(() => {
    if (shelves.length === 0) return storedShelfId || 1;
    if (shelves.some((s) => s.id === storedShelfId)) return storedShelfId;
    return shelves[0].id ?? 1;
  }, [shelves, storedShelfId]);

  const activeShelfObj = useMemo(
    () => shelves.find((s) => s.id === activeShelfId) ?? shelves[0] ?? null,
    [shelves, activeShelfId]
  );

  const [pendingDeletedIds, setPendingDeletedIds] = useState<number[]>([]);

  const books = useMemo(
    () =>
      allBooks.filter(
        (b) =>
          (b.shelfCollectionId ?? defaultShelfId) === activeShelfId &&
          (b.id === undefined || !pendingDeletedIds.includes(b.id))
      ),
    [allBooks, activeShelfId, defaultShelfId, pendingDeletedIds]
  );

  const entries = useMemo(() => {
    const activeBookIds = new Set<number>();
    for (const b of books) {
      if (b.id !== undefined) activeBookIds.add(b.id);
    }
    return allEntries.filter((e) => activeBookIds.has(e.bookId));
  }, [allEntries, books]);

  const readingSessions = useMemo(() => {
    const activeBookIds = new Set<number>();
    for (const b of books) {
      if (b.id !== undefined) activeBookIds.add(b.id);
    }
    return allSessions.filter((s) => activeBookIds.has(s.bookId));
  }, [allSessions, books]);

  const [lastSeenSavedAt, setLastSeenSavedAt] = useState<number>(() => {
    if (typeof window === 'undefined') return 0;
    return Number(localStorage.getItem('books_last_seen_saved_at') || '0');
  });

  const unseenSavedCount = useMemo(
    () => entries.filter((e) => e.createdAt > lastSeenSavedAt).length,
    [entries, lastSeenSavedAt]
  );

  const handleMarkSavedPagesSeen = useCallback(() => {
    const maxTs = allEntries.reduce((m, e) => Math.max(m, e.createdAt), Date.now());
    setLastSeenSavedAt(maxTs);
    try {
      localStorage.setItem('books_last_seen_saved_at', String(maxTs));
    } catch {
      // ignore storage quota errors
    }
  }, [allEntries]);

  const [isPageModalExpanded, setIsPageModalExpanded] = useState(false);

  const [activeTab, setActiveTab] = useState<AppTab>('shelf');
  const [roomInitialFocus, setRoomInitialFocus] = useState<ReadingRoomFocusTarget | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [lampMood, setLampMood] = useState<LampMood>('warm');
  const [graphicsPref, setGraphicsPref] = useState<GraphicsPreference>(() => loadGraphicsPreference());
  const [autoQualityTier, setAutoQualityTier] = useState<QualityTier>(() => {
    const detected = detectHardwareQualityTier();
    const initialPref = loadGraphicsPreference();
    setGlobalActiveQualityTier(initialPref === 'auto' ? detected : initialPref);
    return detected;
  });
  const effectiveQualityTier: QualityTier =
    graphicsPref === 'auto' ? autoQualityTier : graphicsPref;
  setGlobalActiveQualityTier(effectiveQualityTier);

  const handleAutoDowngradeTier = useCallback((nextTier: QualityTier) => {
    setGlobalActiveQualityTier(nextTier);
    setAutoQualityTier((prev) => {
      if (prev === 'low') return prev;
      if (prev === 'balanced' && nextTier === 'high') return prev;
      return nextTier;
    });
  }, []);
  // Book tilt next to the bookend is OFF by default and controlled from Settings!
  const [bookTiltEnabled, setBookTiltEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('books_tilt_enabled') === '1';
  });
  // Seasonal Festive Holiday Skin: automatically ON Dec 1 – Jan 7, auto-reverts OFF after Jan 7, with manual Settings switch!
  const [isFestiveSkin, setIsFestiveSkin] = useState<boolean>(() =>
    readInitialFestiveSkinEnabled()
  );
  const [relaxedRows, setRelaxedRows] = useState<Record<number, boolean>>({});
  const themeProgressRef = useRef<number>(0);
  const [isDocHidden, setIsDocHidden] = useState(false);

  const [isLoading, setIsLoading] = useState(true);
  const [loadingFadeOut, setLoadingFadeOut] = useState(false);

  useEffect(() => {
    const loaderEl = document.getElementById('initial-loader');
    if (loaderEl) loaderEl.style.display = 'none';

    // Ask browser to protect local IndexedDB shelf from automatic mobile cache eviction
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      navigator.storage.persist().catch(() => {});
    }

    const timer = setTimeout(() => {
      setLoadingFadeOut(true);
      setTimeout(() => setIsLoading(false), 500);
    }, 700);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const onVis = () => setIsDocHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [isFlipped, setIsFlipped] = useState(false);
  const [isBookOpen, setIsBookOpen] = useState(false);
  const [openPageIndex, setOpenPageIndex] = useState(0);
  const [pageTurnSignal, setPageTurnSignal] = useState(0);
  const [showDetailsSheet, setShowDetailsSheet] = useState(false);
  const [isActionMenuOpen, setIsActionMenuOpen] = useState(false);
  const [modalEditingBook, setModalEditingBook] = useState<SavedBook | null>(null);
  const [activeDeleteRun, setActiveDeleteRun] = useState<TrashcanDeleteRunSpec | null>(null);
  const deleteRunCounterRef = useRef(1);
  const isDeletingBook = activeDeleteRun !== null;

  // 3D Reading Table Timer / Stopwatch Choreography State
  const [tableSession, setTableSession] = useState<ReadingTableSessionSpec | null>(null);
  const [tableStage, setTableStage] = useState<ReadingTableStage>('idle');
  const [chronoMode, setChronoMode] = useState<ChronometerMode>('timer');
  const [timerGoalSeconds, setTimerGoalSeconds] = useState<number>(25 * 60);
  const [isPickingTimerDuration, setIsPickingTimerDuration] = useState<boolean>(false);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [isChronoRunning, setIsChronoRunning] = useState<boolean>(false);
  const [timerAlarmTriggered, setTimerAlarmTriggered] = useState<boolean>(false);
  const [isTableMinimized, setIsTableMinimized] = useState<boolean>(false);
  const [isSceneChronoMinimized, setIsSceneChronoMinimized] = useState<boolean>(false);
  const tableSessionCounterRef = useRef(1);
  const lastChronoWallMsRef = useRef<number>(0);
  const elapsedSecondsRef = useRef<number>(0);
  const isTableActive = tableStage !== 'idle' && !isTableMinimized;

  useEffect(() => {
    elapsedSecondsRef.current = elapsedSeconds;
  }, [elapsedSeconds]);

  // Notifications, Timer Alarms & Streak/Goal Milestones State
  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefs>(() => loadNotificationPrefs());
  const [pushStatusMsg, setPushStatusMsg] = useState<string>('');
  const [isPushBusy, setIsPushBusy] = useState<boolean>(false);
  const [floatingAlertBanner, setFloatingAlertBanner] = useState<{
    emoji: string;
    title: string;
    subtitle: string;
    tone: 'alarm' | 'milestone';
  } | null>(null);
  const floatingAlertTimerRef = useRef<number | null>(null);

  const showFloatingAlert = useCallback(
    (
      payload: {
        emoji: string;
        title: string;
        subtitle: string;
        tone: 'alarm' | 'milestone';
      },
      durationMs = 6800
    ) => {
      if (floatingAlertTimerRef.current !== null) {
        window.clearTimeout(floatingAlertTimerRef.current);
      }
      setFloatingAlertBanner(payload);
      floatingAlertTimerRef.current = window.setTimeout(() => {
        setFloatingAlertBanner(null);
        floatingAlertTimerRef.current = null;
      }, durationMs);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (floatingAlertTimerRef.current !== null) {
        window.clearTimeout(floatingAlertTimerRef.current);
      }
    };
  }, []);

  const streakStats = useMemo(() => computeReadingStreakStats(allSessions), [allSessions]);

  const activeReadingBookTitle = useMemo(() => {
    const readingOnActive = books.find((b) => (b.readingStatus ?? 'reading') === 'reading');
    if (readingOnActive?.title) return readingOnActive.title;
    const readingAny = allBooks.find((b) => (b.readingStatus ?? 'reading') === 'reading');
    if (readingAny?.title) return readingAny.title;
    return books[0]?.title || allBooks[0]?.title || '';
  }, [books, allBooks]);

  useEffect(() => {
    if (!notifPrefs.streakReminderEnabled) return;
    void syncSmartPushMetadata({
      prefs: notifPrefs,
      stats: streakStats,
      activeBookTitle: activeReadingBookTitle
    });
  }, [notifPrefs, streakStats, activeReadingBookTitle]);

  const handleUpdateNotifPrefs = useCallback((patch: Partial<NotificationPrefs>) => {
    setNotifPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveNotificationPrefs(next);
      return next;
    });
  }, []);

  const handleToggleStreakPush = useCallback(async () => {
    if (isPushBusy) return;
    audioManager.playButtonHum();
    if (notifPrefs.streakReminderEnabled) {
      const next = { ...notifPrefs, streakReminderEnabled: false };
      setNotifPrefs(next);
      saveNotificationPrefs(next);
      setPushStatusMsg('Daily push reminders paused.');
      await disableSmartPushSubscription();
      return;
    }

    setIsPushBusy(true);
    setPushStatusMsg('Connecting smart push reminder…');
    const res = await enableAndSubscribeSmartPush({
      prefs: { ...notifPrefs, streakReminderEnabled: true },
      stats: streakStats,
      activeBookTitle: activeReadingBookTitle
    });
    setIsPushBusy(false);
    setPushStatusMsg(res.message);

    if (res.ok) {
      const next = { ...notifPrefs, streakReminderEnabled: true };
      setNotifPrefs(next);
      saveNotificationPrefs(next);
    }
  }, [isPushBusy, notifPrefs, streakStats, activeReadingBookTitle]);

  const handleSendTestPush = useCallback(async () => {
    if (isPushBusy) return;
    audioManager.playButtonHum();
    setIsPushBusy(true);
    setPushStatusMsg('Scheduling 6s lock-screen test push…');
    const res = await triggerTestSmartPush(activeReadingBookTitle, 6000);
    setIsPushBusy(false);
    setPushStatusMsg(res.message);
  }, [isPushBusy, activeReadingBookTitle]);

  // Restore any active background Timer or Stopwatch session if the app was closed or reloaded!
  const hasRestoredReadingSessionRef = useRef(false);
  useEffect(() => {
    if (hasRestoredReadingSessionRef.current) return;
    hasRestoredReadingSessionRef.current = true;

    const restored = loadPersistedReadingSession();
    if (!restored) return;

    void db.books.get(restored.session.bookId).then((targetBook) => {
      if (!targetBook || targetBook.id === undefined) {
        clearPersistedReadingSession();
        return;
      }

      if (typeof targetBook.shelfCollectionId === 'number' && targetBook.shelfCollectionId > 0) {
        setStoredShelfId(targetBook.shelfCollectionId);
        try {
          localStorage.setItem('books_active_shelf_id', String(targetBook.shelfCollectionId));
        } catch {
          // ignore
        }
      }

      const dim = getBookDimensions(targetBook);
      const shelfWorldPos: [number, number, number] = [
        0,
        -1.25 + SHELF_THICKNESS / 2 + dim.height / 2,
        0
      ];
      const q = new THREE.Quaternion();

      tableSessionCounterRef.current += 1;
      setTableSession({
        sessionId: tableSessionCounterRef.current,
        book: targetBook,
        shelfPos: shelfWorldPos,
        shelfLeanZ: 0,
        startPos: shelfWorldPos,
        startQuat: [q.x, q.y, q.z, q.w],
        startScale: 1.0
      });

      const mode = restored.session.chronoMode;
      const goalSec = Math.max(60, restored.session.timerGoalSeconds || 25 * 60);
      setChronoMode(mode);
      setTimerGoalSeconds(goalSec);
      setIsPickingTimerDuration(false);

      if (mode === 'timer' && restored.computedElapsedSeconds >= goalSec) {
        elapsedSecondsRef.current = goalSec;
        setElapsedSeconds(goalSec);
        setIsChronoRunning(false);
        setTimerAlarmTriggered(true);
        setIsTableMinimized(false);
        setIsSceneChronoMinimized(false);
        setActiveTab('shelf');
        setTableStage('confirm-stop');
      } else {
        elapsedSecondsRef.current = restored.computedElapsedSeconds;
        setElapsedSeconds(restored.computedElapsedSeconds);
        setIsChronoRunning(restored.session.isRunning);
        setTimerAlarmTriggered(false);
        setIsTableMinimized(Boolean(restored.session.isMinimized));
        setTableStage('reading-active');
      }
    });
  }, []);

  // Persist active Timer / Stopwatch session with wall-clock timestamp (zero 200ms thrashing!)
  useEffect(() => {
    const isSessionStarted =
      tableSession?.book.id !== undefined &&
      ((tableStage === 'reading-active' && !(chronoMode === 'timer' && isPickingTimerDuration)) ||
        tableStage === 'confirm-stop');

    if (!isSessionStarted || tableSession?.book.id === undefined) {
      if (tableStage === 'idle' || tableStage === 'flying-to-shelf') {
        clearPersistedReadingSession();
      }
      return;
    }

    const runningNow = isChronoRunning && tableStage === 'reading-active';
    savePersistedReadingSession({
      bookId: tableSession.book.id,
      chronoMode,
      timerGoalSeconds,
      isRunning: runningNow,
      accumulatedSeconds: elapsedSecondsRef.current,
      lastStartedWallMs: runningNow ? Date.now() : null,
      isMinimized: isTableMinimized,
      updatedAtMs: Date.now()
    });
  }, [
    tableStage,
    tableSession?.book.id,
    chronoMode,
    timerGoalSeconds,
    isChronoRunning,
    isPickingTimerDuration,
    isTableMinimized
  ]);

  // Sync iOS Lock Screen / Dynamic Island & Android Material You + Ongoing Live Progress Card
  useEffect(() => {
    const isLiveEligible =
      tableSession !== null &&
      tableStage === 'reading-active' &&
      !(chronoMode === 'timer' && isPickingTimerDuration);

    if (!isLiveEligible) {
      liveReadingActivity.stop();
      return;
    }

    liveReadingActivity.sync({
      enabled: notifPrefs.liveActivityEnabled !== false,
      book: tableSession.book,
      mode: chronoMode,
      isRunning: isChronoRunning,
      elapsedSeconds,
      timerGoalSeconds,
      onRemoteToggleRun: (shouldRun) => {
        setIsChronoRunning(shouldRun);
      }
    });
  }, [
    tableSession,
    tableStage,
    chronoMode,
    isPickingTimerDuration,
    notifPrefs.liveActivityEnabled,
    isChronoRunning,
    elapsedSeconds,
    timerGoalSeconds
  ]);

  // Arm / cancel server-side APNs push wakeup for Reading Table countdown timers
  // so locking the iPhone or closing the app still delivers the 00:00 alarm!
  useEffect(() => {
    if (
      tableStage === 'reading-active' &&
      isChronoRunning &&
      chronoMode === 'timer' &&
      notifPrefs.timerAlarmEnabled
    ) {
      const remainSec = Math.max(1, timerGoalSeconds - elapsedSecondsRef.current);
      const dueAtMs = Date.now() + Math.round(remainSec * 1000);
      const totalMins = Math.max(1, Math.round(timerGoalSeconds / 60));
      void scheduleBackgroundReadingTimerPush(
        dueAtMs,
        totalMins,
        tableSession?.book.title || 'your book'
      );
      return;
    }
    void cancelBackgroundReadingTimerPush();
  }, [
    tableStage,
    isChronoRunning,
    chronoMode,
    timerGoalSeconds,
    notifPrefs.timerAlarmEnabled,
    tableSession?.book.title
  ]);

  useEffect(() => {
    if (tableStage !== 'reading-active' || !isChronoRunning) return;
    lastChronoWallMsRef.current = Date.now();
    const id = window.setInterval(() => {
      const nowWall = Date.now();
      const dtSec = Math.min(14400, Math.max(0, (nowWall - lastChronoWallMsRef.current) / 1000));
      lastChronoWallMsRef.current = nowWall;

      const next = elapsedSecondsRef.current + dtSec;
      if (chronoMode === 'timer' && next >= timerGoalSeconds) {
        elapsedSecondsRef.current = timerGoalSeconds;
        setElapsedSeconds(timerGoalSeconds);
        setIsChronoRunning(false);
        setTimerAlarmTriggered(true);
        setIsTableMinimized(false);
        setIsSceneChronoMinimized(false);
        setActiveTab('shelf');
        setTableStage('confirm-stop');

        if (notifPrefs.timerAlarmEnabled) {
          audioManager.playTimerCompleteChime();
          const minsLabel = Math.max(1, Math.round(timerGoalSeconds / 60));
          const bookLabel = tableSession?.book.title || 'your book';
          showFloatingAlert(
            {
              emoji: '🔔',
              title: 'Reading Timer Complete',
              subtitle: `${minsLabel}m finished on ${bookLabel} — finish below or add +5m / +10m.`,
              tone: 'alarm'
            },
            9000
          );
          void fireLocalSystemNotification(
            '⏱️ Reading Timer Complete',
            `${minsLabel}m session finished for ${bookLabel}. Tap to save or add +5m / +10m.`,
            'shelf-timer-complete'
          );
        } else {
          audioManager.playButtonHum();
        }
        return;
      }

      const prevDisplaySec =
        chronoMode === 'timer'
          ? Math.max(0, Math.ceil(timerGoalSeconds - elapsedSecondsRef.current))
          : Math.floor(elapsedSecondsRef.current);
      const nextDisplaySec =
        chronoMode === 'timer'
          ? Math.max(0, Math.ceil(timerGoalSeconds - next))
          : Math.floor(next);

      elapsedSecondsRef.current = next;
      // Only trigger full React UI & Lock Screen reconciliation when the visible whole second changes (1Hz instead of 5Hz!)
      if (nextDisplaySec !== prevDisplaySec) {
        setElapsedSeconds(next);
      }
    }, 200);
    return () => window.clearInterval(id);
  }, [
    tableStage,
    isChronoRunning,
    chronoMode,
    timerGoalSeconds,
    notifPrefs.timerAlarmEnabled,
    tableSession?.book.title,
    showFloatingAlert
  ]);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingBook, setEditingBook] = useState<SavedBook | null>(null);
  const [hoveredPlacement, setHoveredPlacement] = useState<{ row: number; slot: number } | null>(null);
  const [placementMode, setPlacementMode] = useState<'glide' | 'dpad'>('glide');
  const [isDraggingShelf, setIsDraggingShelf] = useState(false);

  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [dropdownSearch, setDropdownSearch] = useState('');
  const [highlightedBookId, setHighlightedBookId] = useState<number | null>(null);
  const [hoveredBookId, setHoveredBookId] = useState<number | null>(null);

  const [isBrowseMode, setIsBrowseMode] = useState(false);
  const [browseFloat, setBrowseFloat] = useState(0);
  const isUserInteracting = useRef(false);

  const [isIdle, setIsIdle] = useState(false);
  const lastActivityRef = useRef(0);
  const lastPointerCoords = useRef({ x: 0, y: 0 });

  // Settings & Audio States
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isGraphicsExpanded, setIsGraphicsExpanded] = useState(false);
  const [settingsPopup, setSettingsPopup] = useState<'notifications' | 'data-update' | null>(null);
  const [bgMusicEnabled, setBgMusicEnabled] = useState(true);
  const [bgMusicVolume, setBgMusicVolume] = useState(0.55);
  const [sfxEnabled, setSfxEnabled] = useState(true);
  const [sfxVolume, setSfxVolume] = useState(0.75);
  const [dataSyncStatus, setDataSyncStatus] = useState<string | null>(null);
  const [isForceUpdating, setIsForceUpdating] = useState(false);
  const backupFileInputRef = useRef<HTMLInputElement>(null);

  const handleExportShelfBackup = useCallback(async () => {
    audioManager.playButtonHum();
    setDataSyncStatus(null);
    try {
      const [shelvesDump, booksDump, entriesDump, sessionsDump] = await Promise.all([
        db.shelves.toArray(),
        db.books.toArray(),
        db.entries.toArray(),
        db.sessions.toArray()
      ]);

      const payload = {
        app: 'Shelf',
        backupFormatVersion: 1,
        appVersion: APP_BUILD_VERSION,
        exportedAt: Date.now(),
        prefs: {
          theme,
          bookTiltEnabled,
          activeShelfId
        },
        shelves: shelvesDump,
        books: booksDump,
        entries: entriesDump,
        sessions: sessionsDump
      };

      const jsonStr = JSON.stringify(payload);
      const dateStamp = toLocalDateKey(Date.now());
      const fileName = `shelf-backup-${dateStamp}.json`;
      const blob = new Blob([jsonStr], { type: 'application/json' });

      // Prefer native iOS Share Sheet ("Save to Files") when available so Home Screen PWAs export reliably
      let sharedViaNative = false;
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          const shareFile = new File([blob], fileName, { type: 'application/json' });
          if (navigator.canShare?.({ files: [shareFile] })) {
            await navigator.share({
              files: [shareFile],
              title: 'Shelf Library Backup'
            });
            sharedViaNative = true;
          }
        } catch (err) {
          // If user simply dismissed the iOS share sheet, stop cleanly without double-downloading
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
        }
      }

      if (!sharedViaNative) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      }

      setDataSyncStatus(`✓ Backed up ${booksDump.length} book${booksDump.length === 1 ? '' : 's'}`);
    } catch {
      setDataSyncStatus('Could not export backup');
    }
  }, [theme, bookTiltEnabled, activeShelfId]);

  const handleImportShelfBackup = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    audioManager.playButtonHum();
    setDataSyncStatus('Restoring backup…');
    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText);
      if (!parsed || !Array.isArray(parsed.books)) {
        setDataSyncStatus('Invalid backup file');
        return;
      }

      const nextShelves: ShelfCollection[] =
        Array.isArray(parsed.shelves) && parsed.shelves.length > 0
          ? parsed.shelves
          : [{ id: 1, name: 'Main Shelf', createdAt: Date.now() }];
      const nextBooks: SavedBook[] = parsed.books;
      const nextEntries: BookPageEntry[] = Array.isArray(parsed.entries) ? parsed.entries : [];
      const nextSessions: BookReadingSession[] = Array.isArray(parsed.sessions)
        ? parsed.sessions
        : [];

      await db.transaction('rw', db.shelves, db.books, db.entries, db.sessions, async () => {
        await Promise.all([
          db.shelves.clear(),
          db.books.clear(),
          db.entries.clear(),
          db.sessions.clear()
        ]);
        if (nextShelves.length > 0) await db.shelves.bulkPut(nextShelves);
        if (nextBooks.length > 0) await db.books.bulkPut(nextBooks);
        if (nextEntries.length > 0) await db.entries.bulkPut(nextEntries);
        if (nextSessions.length > 0) await db.sessions.bulkPut(nextSessions);
      });

      const targetShelfId =
        typeof parsed.prefs?.activeShelfId === 'number'
          ? parsed.prefs.activeShelfId
          : (nextShelves[0]?.id ?? 1);
      setStoredShelfId(targetShelfId);
      try {
        localStorage.setItem('books_active_shelf_id', String(targetShelfId));
      } catch {
        // ignore
      }

      if (typeof parsed.prefs?.bookTiltEnabled === 'boolean') {
        setBookTiltEnabled(parsed.prefs.bookTiltEnabled);
        try {
          localStorage.setItem('books_tilt_enabled', parsed.prefs.bookTiltEnabled ? '1' : '0');
        } catch {
          // ignore
        }
      }
      if (parsed.prefs?.theme === 'light' || parsed.prefs?.theme === 'dark') {
        setTheme(parsed.prefs.theme);
      }

      setSelectedId(null);
      setEditingBook(null);
      setDataSyncStatus(`✓ Restored ${nextBooks.length} book${nextBooks.length === 1 ? '' : 's'}`);
    } catch {
      setDataSyncStatus('Restore failed — invalid JSON');
    }
  }, []);

  const handleForceAppUpdate = useCallback(async () => {
    audioManager.playButtonHum();
    setIsForceUpdating(true);
    setDataSyncStatus('Fetching latest update…');
    try {
      const cleanPath = `${window.location.origin}${window.location.pathname}`;
      const baseDir = cleanPath.endsWith('/')
        ? cleanPath
        : cleanPath.replace(/\/[^/]*$/, '/');
      const explicitIndex = `${baseDir}index.html`;

      if (typeof window !== 'undefined' && 'caches' in window) {
        const keys = await window.caches.keys();
        await Promise.all(keys.map((k) => window.caches.delete(k)));
      }

      // Overwrite WebKit's HTTP disk cache directly under the EXACT canonical start_url keys (no ?v= query!)
      // so closing & reopening the Home Screen icon never reverts to an older max-age=600 cached index.html!
      const [resBase] = await Promise.all([
        fetch(baseDir, {
          cache: 'reload',
          headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' }
        }).catch(() => null),
        fetch(explicitIndex, {
          cache: 'reload',
          headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' }
        }).catch(() => null)
      ]);

      if (resBase && resBase.ok) {
        if (typeof window !== 'undefined' && 'caches' in window) {
          const shellCache = await window.caches.open('shelf-nav-shell-v9');
          await shellCache.put(baseDir, resBase.clone()).catch(() => {});
        }
        const htmlText = await resBase.text().catch(() => '');
        const assetMatches = htmlText.match(/(?:src|href)="(\.\/assets\/[^"]+)"/g) || [];
        await Promise.all(
          assetMatches.map((m) => {
            const rel = m.replace(/^(?:src|href)="\.\//, '').replace(/"$/, '');
            return fetch(`${baseDir}${rel}`, { cache: 'reload' }).catch(() => null);
          })
        );
      }

      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update().catch(() => {})));
      }

      if (window.location.search || window.location.hash) {
        window.history.replaceState(null, '', baseDir);
      }
      window.location.reload();
    } catch {
      window.location.reload();
    }
  }, []);

  const shellRef = useRef<HTMLDivElement>(null);
  const isIOSDevice = useMemo(() => detectIsIOSDevice(), []);
  const isIOSStandalone = useMemo(() => detectIsIOSStandalone(), []);
  const [windowWidth, setWindowWidth] = useState(
    typeof window !== 'undefined' ? window.innerWidth : 1200
  );
  const [windowHeight, setWindowHeight] = useState(() => computeExactViewportHeight());

  useEffect(() => {
    // Normalize any lingering ?v=... cache-buster back to the canonical manifest start_url
    // and silently refresh WebKit's underlying HTTP disk cache for the bare start_url in production!
    if (typeof window !== 'undefined') {
      const cleanPath = `${window.location.origin}${window.location.pathname}`;
      const baseDir = cleanPath.endsWith('/')
        ? cleanPath
        : cleanPath.replace(/\/[^/]*$/, '/');
      if (window.location.search.startsWith('?v=')) {
        window.history.replaceState(null, '', baseDir);
      }
      if (import.meta.env.PROD) {
        fetch(baseDir, { cache: 'reload' }).catch(() => {});
      }
    }

    const isTextEditableElement = (el: Element | null): el is HTMLElement => {
      if (!el) return false;
      const tag = el.tagName;
      if (tag === 'TEXTAREA') return true;
      if (tag === 'INPUT') {
        const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
        return (
          type !== 'range' &&
          type !== 'file' &&
          type !== 'checkbox' &&
          type !== 'radio' &&
          type !== 'button' &&
          type !== 'submit'
        );
      }
      return (el as HTMLElement).isContentEditable === true;
    };

    const scrollActiveFieldAboveKeyboard = () => {
      const activeEl = document.activeElement;
      if (!isTextEditableElement(activeEl)) return;
      try {
        activeEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      } catch {
        activeEl.scrollIntoView();
      }
    };

    // Updates live visualViewport / virtual-keyboard CSS metrics (--kb-inset, --vv-top, --vv-height)
    // WITHOUT ever shrinking --app-height or resizing the 3D WebGL <Canvas>!
    const syncKeyboardViewportOverlay = () => {
      const vv = window.visualViewport;
      const fullH =
        Number.parseInt(
          document.documentElement.style.getPropertyValue('--app-height') || '0',
          10
        ) ||
        computeExactViewportHeight() ||
        window.innerHeight ||
        800;

      const editingNow = isTextEditableElement(document.activeElement);
      if (vv) {
        const vvTop = Math.max(0, Math.round(vv.offsetTop || 0));
        const vvHeight = Math.max(180, Math.round(vv.height || fullH));
        const rawKb = Math.max(0, Math.round(fullH - (vv.height + (vv.offsetTop || 0))));
        const kbInset = rawKb > 95 || (editingNow && rawKb > 45) ? rawKb : 0;

        document.documentElement.style.setProperty('--kb-inset', `${kbInset}px`);
        document.documentElement.style.setProperty('--vv-top', `${kbInset > 0 ? vvTop : 0}px`);
        document.documentElement.style.setProperty(
          '--vv-height',
          `${kbInset > 0 ? vvHeight : fullH}px`
        );
        if (kbInset > 0 && editingNow) {
          scrollActiveFieldAboveKeyboard();
        }
      } else {
        document.documentElement.style.setProperty('--kb-inset', '0px');
        document.documentElement.style.setProperty('--vv-top', '0px');
        document.documentElement.style.setProperty('--vv-height', `${fullH}px`);
      }
    };

    const syncViewportMetrics = () => {
      if (isTextEditableElement(document.activeElement)) {
        syncKeyboardViewportOverlay();
        return;
      }

      const iosStandalone = detectIsIOSStandalone();
      const iosDevice = detectIsIOSDevice();
      const shellRect = !iosStandalone ? shellRef.current?.getBoundingClientRect() : null;
      const exactW = Math.round(
        (shellRect && shellRect.width > 100 ? shellRect.width : 0) ||
          window.innerWidth ||
          document.documentElement.clientWidth ||
          1200
      );
      const measuredH = computeExactViewportHeight();
      const exactH =
        !iosStandalone && shellRect && shellRect.height > 200
          ? Math.round(Math.min(shellRect.height, measuredH))
          : measuredH;

      setWindowWidth(exactW);
      setWindowHeight(exactH);
      document.documentElement.style.setProperty('--app-height', `${exactH}px`);

      // If an Android browser overlays a floating bottom toolbar without shrinking position:fixed inset:0,
      // lift bottom controls cleanly above that bar via --vv-bottom-offset!
      let vvBottomOverlap = 0;
      const vv = window.visualViewport;
      if (!iosDevice && vv && (!vv.scale || vv.scale <= 1.05)) {
        const containerH =
          (shellRect && shellRect.height > 200 ? shellRect.height : 0) ||
          window.innerHeight ||
          exactH;
        const visibleBottom = Math.round(vv.height + (vv.offsetTop || 0));
        const diff = Math.round(containerH - visibleBottom);
        if (diff > 0 && diff <= 150) {
          vvBottomOverlap = diff;
        }
      }
      document.documentElement.style.setProperty('--vv-bottom-offset', `${vvBottomOverlap}px`);

      if (iosStandalone) {
        document.documentElement.classList.add('ios-standalone');
        document.documentElement.style.height = `${exactH}px`;
        document.body.style.height = `${exactH}px`;
        const rootEl = document.getElementById('root');
        if (rootEl) rootEl.style.height = `${exactH}px`;
      } else {
        document.documentElement.classList.remove('ios-standalone');
        document.documentElement.style.height = '';
        document.body.style.height = '';
        const rootEl = document.getElementById('root');
        if (rootEl) rootEl.style.height = '';
      }

      if (window.scrollY !== 0 || window.scrollX !== 0) {
        window.scrollTo(0, 0);
      }
      syncKeyboardViewportOverlay();
    };

    syncViewportMetrics();
    const t1 = window.setTimeout(syncViewportMetrics, 100);
    const t2 = window.setTimeout(syncViewportMetrics, 350);

    let ro: ResizeObserver | null = null;
    if (!detectIsIOSStandalone() && typeof ResizeObserver !== 'undefined' && shellRef.current) {
      ro = new ResizeObserver(() => {
        syncViewportMetrics();
      });
      ro.observe(shellRef.current);
    }

    const onOrientation = () => {
      syncViewportMetrics();
      window.setTimeout(syncViewportMetrics, 120);
      window.setTimeout(syncViewportMetrics, 350);
    };
    const onScrollGuard = () => {
      if (isTextEditableElement(document.activeElement)) {
        syncKeyboardViewportOverlay();
        return;
      }
      if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    };

    let focusTimerA = 0;
    let focusTimerB = 0;
    const onFocusIn = (e: FocusEvent) => {
      if (isTextEditableElement(e.target as Element | null)) {
        syncKeyboardViewportOverlay();
        window.clearTimeout(focusTimerA);
        window.clearTimeout(focusTimerB);
        focusTimerA = window.setTimeout(() => {
          syncKeyboardViewportOverlay();
          scrollActiveFieldAboveKeyboard();
        }, 120);
        focusTimerB = window.setTimeout(() => {
          syncKeyboardViewportOverlay();
          scrollActiveFieldAboveKeyboard();
        }, 340);
      }
    };
    const onFocusOut = () => {
      window.clearTimeout(focusTimerA);
      window.clearTimeout(focusTimerB);
      focusTimerA = window.setTimeout(() => {
        if (!isTextEditableElement(document.activeElement)) {
          document.documentElement.style.setProperty('--kb-inset', '0px');
          document.documentElement.style.setProperty('--vv-top', '0px');
          if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
          syncViewportMetrics();
        }
      }, 90);
    };

    window.addEventListener('resize', syncViewportMetrics);
    window.visualViewport?.addEventListener('resize', syncViewportMetrics);
    window.visualViewport?.addEventListener('scroll', syncViewportMetrics);
    window.addEventListener('orientationchange', onOrientation);
    window.addEventListener('pageshow', syncViewportMetrics);
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('focusout', onFocusOut);
    window.addEventListener('scroll', onScrollGuard, { passive: true });
    return () => {
      ro?.disconnect();
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(focusTimerA);
      window.clearTimeout(focusTimerB);
      window.removeEventListener('resize', syncViewportMetrics);
      window.visualViewport?.removeEventListener('resize', syncViewportMetrics);
      window.visualViewport?.removeEventListener('scroll', syncViewportMetrics);
      window.removeEventListener('orientationchange', onOrientation);
      window.removeEventListener('pageshow', syncViewportMetrics);
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('scroll', onScrollGuard);
    };
  }, []);

  useEffect(() => {
    const bgHex = theme === 'light' ? '#e3d8c7' : '#0e0b09';
    const metaEl = document.getElementById('theme-color-meta');
    if (metaEl) metaEl.setAttribute('content', bgHex);
    document.documentElement.style.backgroundColor = bgHex;
    document.body.style.backgroundColor = bgHex;
  }, [theme]);

  const isMobile = windowWidth <= 680;
  const qualityProfile = useMemo(
    () => getQualityProfile(effectiveQualityTier, isMobile),
    [effectiveQualityTier, isMobile]
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const controlsRef = useRef<any>(null);
  const pointerPos = useRef({ x: 0, y: 0 });
  const liveBookPosesRef = useRef<Map<number, LiveBookPose>>(new Map());

  const activeBook = useMemo(
    () => books.find((b) => b.id === selectedId) ?? null,
    [books, selectedId]
  );

  const entriesCountMap = useMemo(() => {
    const map = new Map<number, number>();
    for (const e of entries) {
      map.set(e.bookId, (map.get(e.bookId) || 0) + 1);
    }
    return map;
  }, [entries]);

  const activeBookEntries = useMemo<BookPageEntry[]>(() => {
    if (selectedId === null) return [];
    return entries.filter((e) => e.bookId === selectedId);
  }, [entries, selectedId]);

  const isSelected = selectedId !== null;
  const isEditingOrAdding = isModalOpen || editingBook !== null;
  const isHoldingPlacingBook = editingBook !== null && !isModalOpen;
  const totalShelves = Math.max(3, Math.ceil((books.length || 1) / BOOKS_PER_SHELF));

  useEffect(() => {
    const startAudio = () => {
      audioManager.resume();
      audioManager.setTheme(theme);
    };
    window.addEventListener('pointerdown', startAudio, { once: true });
    window.addEventListener('keydown', startAudio, { once: true });
    return () => {
      window.removeEventListener('pointerdown', startAudio);
      window.removeEventListener('keydown', startAudio);
    };
  }, [theme]);

  const prevBrowseIndexRef = useRef(Math.round(browseFloat));
  useEffect(() => {
    const curIdx = Math.round(browseFloat);
    if (isBrowseMode && prevBrowseIndexRef.current !== curIdx) {
      audioManager.playDeepSoftWhoosh();
      prevBrowseIndexRef.current = curIdx;
    }
  }, [isBrowseMode, browseFloat]);

  useEffect(() => {
    if (lastActivityRef.current === 0) {
      lastActivityRef.current = Date.now();
    }
    const resetIdleTimer = (e?: Event) => {
      if (e && e.type === 'pointermove') {
        const pe = e as PointerEvent;
        const dx = Math.abs(pe.clientX - lastPointerCoords.current.x);
        const dy = Math.abs(pe.clientY - lastPointerCoords.current.y);
        if (dx < 3 && dy < 3) return;
        lastPointerCoords.current = { x: pe.clientX, y: pe.clientY };
      }

      lastActivityRef.current = Date.now();
      setIsIdle((prev) => (prev ? false : prev));
    };

    const events = ['pointerdown', 'pointermove', 'touchstart', 'touchmove', 'keydown', 'wheel'];
    events.forEach((ev) => window.addEventListener(ev, resetIdleTimer, { passive: true }));

    const checkInterval = setInterval(() => {
      const activeInteracting =
        activeTab !== 'shelf' ||
        isSelected ||
        isDeletingBook ||
        isTableActive ||
        isModalOpen ||
        isHoldingPlacingBook ||
        isBrowseMode ||
        isDocHidden;
      if (activeInteracting) {
        lastActivityRef.current = Date.now();
        setIsIdle((prev) => (prev ? false : prev));
      } else if (Date.now() - lastActivityRef.current > 14000) {
        setIsIdle((prev) => (prev ? prev : true));
      }
    }, 800);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, resetIdleTimer));
      clearInterval(checkInterval);
    };
  }, [
    activeTab,
    isSelected,
    isDeletingBook,
    isTableActive,
    isModalOpen,
    isHoldingPlacingBook,
    isBrowseMode,
    isDocHidden
  ]);

  const startPlacingBook = useCallback(
    (bookToPlace: SavedBook, defaultOverride?: { row: number; slot: number }) => {
      setEditingBook(bookToPlace);
      setHoveredPlacement(
        defaultOverride ?? {
          row: bookToPlace.shelfRow ?? Math.floor(totalShelves / 2),
          slot: bookToPlace.shelfIndex ?? 0
        }
      );
    },
    [totalShelves]
  );

  const handleDPadMove = (dRow: number, dSlot: number) => {
    audioManager.playButtonHum();
    setHoveredPlacement((curr) => {
      const curRow = curr?.row ?? Math.floor(totalShelves / 2);
      const curSlot = curr?.slot ?? 0;

      const newRow = THREE.MathUtils.clamp(curRow + dRow, 0, totalShelves - 1);
      const rowBooks = books.filter((b) => (b.shelfRow ?? 0) === newRow && b.id !== editingBook?.id);
      const maxSlot = rowBooks.length;

      const newSlot =
        dRow !== 0
          ? Math.min(curSlot, maxSlot)
          : THREE.MathUtils.clamp(curSlot + dSlot, 0, maxSlot);
      return { row: newRow, slot: newSlot };
    });
  };

  const sortedBooks = useMemo(() => {
    return [...books].sort((a, b) => {
      if ((a.shelfRow ?? 0) !== (b.shelfRow ?? 0)) {
        return (a.shelfRow ?? 0) - (b.shelfRow ?? 0);
      }
      return (a.shelfIndex ?? 0) - (b.shelfIndex ?? 0);
    });
  }, [books]);

  const clampedBrowseFloat =
    sortedBooks.length > 0 ? Math.min(browseFloat, sortedBooks.length - 1) : 0;
  const activeBrowseIndex = Math.round(clampedBrowseFloat);
  const browsedBook = sortedBooks[activeBrowseIndex] ?? null;

  const filteredBooks = useMemo(() => {
    if (!dropdownSearch.trim()) return books;
    const q = dropdownSearch.toLowerCase().trim();
    return books.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        b.isbn.toLowerCase().includes(q)
    );
  }, [books, dropdownSearch]);

  const shelfLayout = useMemo(() => {
    const positionsMap = new Map<
      number,
      { x: number; row: number; leanZ: number; prevId?: number; nextId?: number }
    >();
    const bookends: Array<{ row: number; rightEdgeX: number }> = [];

    for (let r = 0; r < totalShelves; r++) {
      const rowBooks = books
        .filter(
          (b) =>
            (b.shelfRow ?? 0) === r &&
            b.id !== editingBook?.id &&
            b.id !== activeDeleteRun?.book.id
        )
        .sort((a, b) => (a.shelfIndex ?? 0) - (b.shelfIndex ?? 0));

      const isHoveredRow = isEditingOrAdding && hoveredPlacement?.row === r;
      const insertIdx = isHoveredRow ? hoveredPlacement.slot : -1;
      const ghostW = editingBook ? getBookDimensions(editingBook).thickness : 0.35;

      const thicknesses = rowBooks.map((b) => getBookDimensions(b).thickness);
      let totalW =
        thicknesses.reduce((acc, t) => acc + t, 0) + Math.max(0, rowBooks.length - 1) * BOOK_GAP;
      if (isHoveredRow) {
        totalW += ghostW + (rowBooks.length > 0 ? BOOK_GAP : 0);
      }

      const isRowRelaxed =
        bookTiltEnabled && (relaxedRows[r] ?? true) && !isHoveredRow;

      let runX = -totalW / 2;
      for (let i = 0; i <= rowBooks.length; i++) {
        if (isHoveredRow && i === insertIdx) {
          runX += ghostW + BOOK_GAP;
        }
        if (i < rowBooks.length) {
          const b = rowBooks[i];
          const t = thicknesses[i];
          let leanZ = 0;
          let extraShift = 0;
          if (isRowRelaxed && rowBooks.length >= 2 && i === rowBooks.length - 1) {
            leanZ = -0.105;
            extraShift = 0.085;
          }
          const bookX = runX + t / 2 + extraShift;
          if (b.id !== undefined) {
            positionsMap.set(b.id, {
              x: bookX,
              row: r,
              leanZ,
              prevId: i > 0 ? rowBooks[i - 1].id : undefined,
              nextId: i < rowBooks.length - 1 ? rowBooks[i + 1].id : undefined
            });
          }
          runX += t + BOOK_GAP;
        }
      }

      if (rowBooks.length > 0 && !isHoveredRow) {
        bookends.push({
          row: r,
          rightEdgeX: totalW / 2
        });
      }
    }

    return { positionsMap, bookends };
  }, [
    books,
    totalShelves,
    isEditingOrAdding,
    hoveredPlacement,
    editingBook,
    activeDeleteRun,
    relaxedRows,
    bookTiltEnabled
  ]);

  const bookShelfPositions = shelfLayout.positionsMap;

  const adaptiveNeutralShelfCamZ = useMemo(() => {
    const aspect = Math.max(0.32, windowWidth / Math.max(1, windowHeight));
    return computeAdaptiveShelfFraming(
      books,
      bookShelfPositions,
      totalShelves,
      aspect,
      isFestiveSkin ? 0.64 : 0.36
    ).camZ;
  }, [books, bookShelfPositions, totalShelves, windowWidth, windowHeight, isFestiveSkin]);

  const ghostNormPos = useMemo(() => {
    if (!isHoldingPlacingBook || !hoveredPlacement) return null;
    const r = hoveredPlacement.row;
    const slot = hoveredPlacement.slot;

    const rowBooks = books
      .filter((b) => (b.shelfRow ?? 0) === r && b.id !== editingBook?.id)
      .sort((a, b) => (a.shelfIndex ?? 0) - (b.shelfIndex ?? 0));

    const thicknesses = rowBooks.map((b) => getBookDimensions(b).thickness);
    const ghostW = editingBook ? getBookDimensions(editingBook).thickness : 0.35;
    const totalW =
      thicknesses.reduce((acc, t) => acc + t, 0) +
      Math.max(0, rowBooks.length - 1) * BOOK_GAP +
      ghostW;

    let runX = -totalW / 2;
    let gx = 0;
    for (let i = 0; i <= rowBooks.length; i++) {
      if (i === slot) {
        gx = runX + ghostW / 2;
        break;
      }
      if (i < rowBooks.length) {
        runX += thicknesses[i] + BOOK_GAP;
      }
    }

    const normX = THREE.MathUtils.clamp(gx / (SHELF_WIDTH / 2), -1, 1);
    const normY = THREE.MathUtils.clamp((r - (totalShelves - 1) / 2) / (totalShelves / 2), -1, 1);
    return { x: normX, y: normY };
  }, [isHoldingPlacingBook, hoveredPlacement, books, editingBook, totalShelves]);

  const browsedTargetPos = useMemo(() => {
    if (sortedBooks.length === 0) return null;
    const i0 = Math.floor(clampedBrowseFloat);
    const i1 = Math.min(i0 + 1, sortedBooks.length - 1);
    const frac = clampedBrowseFloat - i0;

    const b0 = sortedBooks[i0];
    const b1 = sortedBooks[i1];
    if (!b0 || !b1 || b0.id === undefined || b1.id === undefined) return null;

    const pos0 = bookShelfPositions.get(b0.id) || { x: 0, row: 0 };
    const pos1 = bookShelfPositions.get(b1.id) || { x: 0, row: 0 };

    const shelfTopY0 =
      (pos0.row - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 + SHELF_THICKNESS / 2;
    const shelfTopY1 =
      (pos1.row - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 + SHELF_THICKNESS / 2;

    const dim0 = getBookDimensions(b0);
    const dim1 = getBookDimensions(b1);
    const lift0 = Math.min(
      0.44,
      Math.max(0.03, SHELF_HEIGHT_GAP - SHELF_THICKNESS - dim0.height - 0.47)
    );
    const lift1 = Math.min(
      0.44,
      Math.max(0.03, SHELF_HEIGHT_GAP - SHELF_THICKNESS - dim1.height - 0.47)
    );

    const y0 = shelfTopY0 + dim0.height / 2 + lift0;
    const y1 = shelfTopY1 + dim1.height / 2 + lift1;

    return {
      x: THREE.MathUtils.lerp(pos0.x, pos1.x, frac),
      y: THREE.MathUtils.lerp(y0, y1, frac),
      height: THREE.MathUtils.lerp(dim0.height, dim1.height, frac)
    };
  }, [sortedBooks, clampedBrowseFloat, bookShelfPositions, totalShelves]);

  const effectiveHoveredId =
    isBrowseMode && browsedBook && !isSelected ? browsedBook.id : hoveredBookId;

  const isBrowseRef = useRef(isBrowseMode);
  const isPlacingRef = useRef(isHoldingPlacingBook);
  const isDeletingRef = useRef(isDeletingBook || isTableActive);
  const lastHoverTickRef = useRef(0);
  useEffect(() => {
    isBrowseRef.current = isBrowseMode;
    isPlacingRef.current = isHoldingPlacingBook;
    isDeletingRef.current = isDeletingBook || isTableActive;
  }, [isBrowseMode, isHoldingPlacingBook, isDeletingBook, isTableActive]);

  const handleBookHover = useCallback((id: number) => {
    if (!isBrowseRef.current && !isPlacingRef.current && !isDeletingRef.current) {
      setHoveredBookId((prev) => {
        if (prev !== id) {
          const now = performance.now();
          if (now - lastHoverTickRef.current > 75) {
            lastHoverTickRef.current = now;
            audioManager.playSpineTick();
          }
        }
        return id;
      });
      document.body.style.cursor = 'pointer';
    }
  }, []);

  const handleBookUnhover = useCallback((id: number) => {
    if (!isBrowseRef.current && !isPlacingRef.current && !isDeletingRef.current) {
      setHoveredBookId((curr) => (curr === id ? null : curr));
      document.body.style.cursor = 'default';
    }
  }, []);

  const handleBookSelect = useCallback((id: number) => {
    if (isPlacingRef.current || isDeletingRef.current) return;
    setSelectedId((prev) => {
      if (prev === id) return prev;
      audioManager.playDeepSoftWhoosh();
      setIsFlipped(false);
      setIsBookOpen(false);
      setOpenPageIndex(0);
      setShowDetailsSheet(false);
      setIsActionMenuOpen(false);
      setIsDropdownOpen(false);
      setIsSettingsOpen(false);
      requestGyroPermission();
      return id;
    });
  }, []);

  const handleToggleLampMood = useCallback(() => {
    setLampMood((curr) => (curr === 'warm' ? 'bright' : curr === 'bright' ? 'candle' : 'warm'));
  }, []);

  const handleToggleRowLean = useCallback(
    (row: number) => {
      if (!bookTiltEnabled) return;
      setRelaxedRows((prev) => ({ ...prev, [row]: !(prev[row] ?? true) }));
    },
    [bookTiltEnabled]
  );

  const handleSelectShelfCollection = useCallback((shelfId: number) => {
    setStoredShelfId(shelfId);
    try {
      localStorage.setItem('books_active_shelf_id', String(shelfId));
    } catch {
      // ignore
    }
    setSelectedId(null);
    setEditingBook(null);
    setHoveredPlacement(null);
    setIsBrowseMode(false);
    setBrowseFloat(0);
    setTableStage('idle');
    setTableSession(null);
    setIsChronoRunning(false);
    setActiveTab('shelf');
  }, []);

  const handleCreateShelfCollection = useCallback(
    async (name: string) => {
      const newShelfId = await db.shelves.add({
        name,
        createdAt: Date.now()
      });
      handleSelectShelfCollection(newShelfId);
    },
    [handleSelectShelfCollection]
  );

  const handleRenameShelfCollection = useCallback(async (shelfId: number, newName: string) => {
    await db.shelves.update(shelfId, { name: newName });
  }, []);

  const handleDeleteShelfCollection = useCallback(
    async (shelfId: number) => {
      if (shelves.length <= 1) return;
      const fallback = shelves.find((s) => s.id !== shelfId)?.id ?? 1;
      const booksInShelf = await db.books.toArray();
      const targetBooks = booksInShelf.filter(
        (b) => (b.shelfCollectionId ?? defaultShelfId) === shelfId
      );
      await db.transaction('rw', db.shelves, db.books, db.entries, db.sessions, async () => {
        for (const b of targetBooks) {
          if (b.id !== undefined) {
            await db.entries.where('bookId').equals(b.id).delete();
            await db.sessions.where('bookId').equals(b.id).delete();
            await db.books.delete(b.id);
          }
        }
        await db.shelves.delete(shelfId);
      });
      if (activeShelfId === shelfId) {
        setStoredShelfId(fallback);
        try {
          localStorage.setItem('books_active_shelf_id', String(fallback));
        } catch {
          // ignore
        }
      }
    },
    [shelves, defaultShelfId, activeShelfId]
  );

  const handleChangeOpenPageIndex = useCallback((nextIdx: number) => {
    setOpenPageIndex((curr) => {
      if (nextIdx !== curr) {
        setPageTurnSignal((s) => s + (nextIdx > curr ? 1 : -1));
      }
      return nextIdx;
    });
  }, []);

  const handleTurn3DOpenPage = useCallback(
    (delta: number) => {
      if (activeBookEntries.length <= 1) return;
      const safe = Math.min(openPageIndex, activeBookEntries.length - 1);
      const next = THREE.MathUtils.clamp(safe + delta, 0, activeBookEntries.length - 1);
      if (next !== safe) {
        audioManager.playPageTurn();
        handleChangeOpenPageIndex(next);
      }
    },
    [activeBookEntries.length, openPageIndex, handleChangeOpenPageIndex]
  );

  // Default newly added books to the CENTER shelf & middle slot!
  const handleSaveNewBook = async (payload: AddBookSavePayload) => {
    audioManager.playButtonHum();
    const {
      resolvedBook,
      pageCount,
      format,
      bindingFinish,
      readingStatus,
      rating,
      personalNotes,
      spineUrl,
      spineDominantColor
    } = payload;

    const centerRow = Math.floor(totalShelves / 2);
    const centerRowBooks = books
      .filter((b) => (b.shelfRow ?? 0) === centerRow)
      .sort((a, b) => (a.shelfIndex ?? 0) - (b.shelfIndex ?? 0));
    const centerSlot = Math.floor(centerRowBooks.length / 2);

    const newId = await db.books.add({
      shelfCollectionId: activeShelfId,
      title: resolvedBook.title,
      author: resolvedBook.author,
      isbn: resolvedBook.isbn,
      coverUrl: resolvedBook.coverUrl,
      ...(spineUrl ? { spineUrl } : {}),
      ...(spineDominantColor ? { extractedColor: spineDominantColor } : {}),
      color: spineDominantColor || (theme === 'light' ? '#8a5c38' : '#4a372c'),
      rating,
      review: resolvedBook.blurb || '',
      personalNotes: personalNotes || '',
      pageCount,
      format,
      bindingFinish,
      readingStatus,
      shelfRow: centerRow,
      shelfIndex: centerSlot,
      dateAdded: Date.now(),
      ...(resolvedBook.customHeight ? { customHeight: resolvedBook.customHeight } : {}),
      ...(resolvedBook.customDepth ? { customDepth: resolvedBook.customDepth } : {}),
      ...(resolvedBook.customThickness ? { customThickness: resolvedBook.customThickness } : {})
    });

    if (resolvedBook.coverUrl) {
      cacheBookCoverLocally(resolvedBook.coverUrl, newId).catch(() => {});
    }

    const newlyAdded = await db.books.get(newId);
    setIsModalOpen(false);
    setActiveTab('shelf');

    if (newlyAdded) {
      startPlacingBook(newlyAdded, { row: centerRow, slot: centerSlot });
    }
  };

  const handleUpdateExistingBook = useCallback(async (payload: EditBookSavePayload) => {
    audioManager.playButtonHum();
    const existing = await db.books.get(payload.bookId);
    await db.books.update(payload.bookId, {
      title: payload.title,
      author: payload.author,
      isbn: payload.isbn,
      pageCount: payload.pageCount,
      format: payload.format,
      readingStatus: payload.readingStatus,
      rating: payload.rating,
      personalNotes: payload.personalNotes,
      review: payload.review,
      spineUrl: payload.spineUrl,
      ...(payload.spineDominantColor && !existing?.extractedColor
        ? { extractedColor: payload.spineDominantColor }
        : {})
    });
    setModalEditingBook(null);
  }, []);

  const handleMoveBook = async (bookToMove: SavedBook, newRow: number, newSlot: number) => {
    if (!bookToMove.id) return;
    const oldRow = bookToMove.shelfRow ?? 0;
    const targetShelfCollId = bookToMove.shelfCollectionId ?? defaultShelfId;
    const dbBooks = await db.books.toArray();
    const sameCollectionBooks = dbBooks.filter(
      (b) => (b.shelfCollectionId ?? defaultShelfId) === targetShelfCollId
    );

    const targetOtherBooks = sameCollectionBooks
      .filter((b) => b.id !== bookToMove.id && (b.shelfRow ?? 0) === newRow)
      .sort((a, b) => (a.shelfIndex ?? 0) - (b.shelfIndex ?? 0));

    targetOtherBooks.splice(newSlot, 0, bookToMove);

    const movingId = bookToMove.id;
    await db.transaction('rw', db.books, async () => {
      for (let i = 0; i < targetOtherBooks.length; i++) {
        const b = targetOtherBooks[i];
        if (b.id === movingId) {
          await db.books.update(movingId, { shelfRow: newRow, shelfIndex: i });
        } else if (b.id !== undefined && (b.shelfIndex !== i || b.shelfRow !== newRow)) {
          await db.books.update(b.id, { shelfIndex: i });
        }
      }

      if (oldRow !== newRow) {
        const oldShelfBooks = sameCollectionBooks
          .filter((b) => b.id !== bookToMove.id && (b.shelfRow ?? 0) === oldRow)
          .sort((a, b) => (a.shelfIndex ?? 0) - (b.shelfIndex ?? 0));
        for (let i = 0; i < oldShelfBooks.length; i++) {
          if (oldShelfBooks[i].shelfIndex !== i) {
            await db.books.update(oldShelfBooks[i].id!, { shelfIndex: i });
          }
        }
      }
    });

    setHoveredPlacement(null);
  };

  const handleConfirmPlacement = async (row: number, slot: number) => {
    if (editingBook) {
      audioManager.playThump();
      const bookToMove = editingBook;
      setEditingBook(null);
      await handleMoveBook(bookToMove, row, slot);
    }
  };

  const handleDeleteBook = useCallback(
    (id?: number) => {
      if (!id || activeDeleteRun) return;
      const targetBook = books.find((b) => b.id === id);
      if (!targetBook) return;

      const fallbackRow = THREE.MathUtils.clamp(targetBook.shelfRow ?? 0, 0, totalShelves - 1);
      const pos = bookShelfPositions.get(id) ?? { x: 0, row: fallbackRow, leanZ: 0 };
      const dim = getBookDimensions(targetBook);
      const shelfTopY =
        (pos.row - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 + SHELF_THICKNESS / 2;
      const shelfBookY = shelfTopY + dim.height / 2;
      const canTargetX = THREE.MathUtils.clamp(pos.x, -4.2, 4.2);

      audioManager.playButtonHum();
      setSelectedId(null);
      setIsFlipped(false);
      setIsBookOpen(false);
      setShowDetailsSheet(false);
      setIsActionMenuOpen(false);
      setIsBrowseMode(false);
      setHoveredBookId(null);
      setHighlightedBookId(null);

      deleteRunCounterRef.current += 1;
      setActiveDeleteRun({
        runId: deleteRunCounterRef.current,
        book: targetBook,
        shelfRow: pos.row,
        startPos: [pos.x, shelfBookY, 0],
        startLeanZ: pos.leanZ,
        canTargetX
      });
    },
    [activeDeleteRun, books, totalShelves, bookShelfPositions]
  );

  const handleFinishDeleteRun = useCallback(async (deletedId: number) => {
    setPendingDeletedIds((prev) => (prev.includes(deletedId) ? prev : [...prev, deletedId]));
    setActiveDeleteRun(null);
    try {
      await db.transaction('rw', db.books, db.entries, db.sessions, async () => {
        await db.books.delete(deletedId);
        await db.entries.where('bookId').equals(deletedId).delete();
        await db.sessions.where('bookId').equals(deletedId).delete();
      });
    } finally {
      setTimeout(() => {
        setPendingDeletedIds((prev) => prev.filter((id) => id !== deletedId));
      }, 350);
    }
  }, []);

  const handleLaunchReadingTable = useCallback(
    (targetBook: SavedBook, fromSpotlight: boolean) => {
      if (targetBook.id === undefined || activeDeleteRun || isTableActive) return;

      // If this exact book already has an active background session minimized, expand right back into it!
      if (isTableMinimized && tableStage !== 'idle' && tableSession?.book.id === targetBook.id) {
        audioManager.playButtonHum();
        setActiveTab('shelf');
        setSelectedId(null);
        setIsFlipped(false);
        setIsBookOpen(false);
        setShowDetailsSheet(false);
        setIsActionMenuOpen(false);
        setIsTableMinimized(false);
        return;
      }

      const fallbackRow = THREE.MathUtils.clamp(targetBook.shelfRow ?? 0, 0, totalShelves - 1);
      const pos = bookShelfPositions.get(targetBook.id) ?? {
        x: 0,
        row: fallbackRow,
        leanZ: 0
      };
      const dim = getBookDimensions(targetBook);
      const shelfTopY =
        (pos.row - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 + SHELF_THICKNESS / 2;
      const shelfBookY = shelfTopY + dim.height / 2;
      const shelfWorldPos: [number, number, number] = [pos.x, shelfBookY, 0];

      const livePose = fromSpotlight ? liveBookPosesRef.current.get(targetBook.id) : undefined;
      let startPos: [number, number, number];
      let startQuat: [number, number, number, number];
      let startScale: number;

      if (livePose) {
        startPos = [livePose.pos[0], livePose.pos[1], livePose.pos[2]];
        startQuat = [livePose.quat[0], livePose.quat[1], livePose.quat[2], livePose.quat[3]];
        startScale = livePose.scale;
      } else {
        startPos = [pos.x, shelfBookY, 0];
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, pos.leanZ));
        startQuat = [q.x, q.y, q.z, q.w];
        startScale = 1.0;
      }

      audioManager.playDeepSoftWhoosh();
      setActiveTab('shelf');
      setSelectedId(null);
      setIsFlipped(false);
      setIsBookOpen(false);
      setShowDetailsSheet(false);
      setIsActionMenuOpen(false);
      setIsBrowseMode(false);
      setHoveredBookId(null);
      setHighlightedBookId(null);
      elapsedSecondsRef.current = 0;
      setElapsedSeconds(0);
      setTimerAlarmTriggered(false);
      setIsTableMinimized(false);
      setIsSceneChronoMinimized(false);
      setIsChronoRunning(false);
      setIsPickingTimerDuration(false);

      tableSessionCounterRef.current += 1;
      setTableSession({
        sessionId: tableSessionCounterRef.current,
        book: targetBook,
        shelfPos: shelfWorldPos,
        shelfLeanZ: pos.leanZ,
        startPos,
        startQuat,
        startScale
      });
      setTableStage('flying-to-table');
    },
    [
      activeDeleteRun,
      isTableActive,
      isTableMinimized,
      tableStage,
      tableSession?.book.id,
      totalShelves,
      bookShelfPositions
    ]
  );

  const handleChooseChronoMode = useCallback(
    (mode: ChronometerMode) => {
      setChronoMode(mode);
      elapsedSecondsRef.current = 0;
      setElapsedSeconds(0);
      setTimerAlarmTriggered(false);
      setIsTableMinimized(false);
      setIsSceneChronoMinimized(false);
      if (mode === 'timer') {
        setIsPickingTimerDuration(true);
        setIsChronoRunning(false);
      } else {
        liveReadingActivity.unlockFromUserGesture(notifPrefs.liveActivityEnabled !== false);
        setIsPickingTimerDuration(false);
        setIsChronoRunning(true);
      }
      setTableStage('reading-active');
    },
    [notifPrefs.liveActivityEnabled]
  );

  const handleExtendReadingTimer = useCallback(
    (extraMinutes: number) => {
      audioManager.playButtonHum();
      liveReadingActivity.unlockFromUserGesture(notifPrefs.liveActivityEnabled !== false);
      setTimerGoalSeconds((prev) => prev + extraMinutes * 60);
      setTimerAlarmTriggered(false);
      setFloatingAlertBanner(null);
      setTableStage('reading-active');
      setIsChronoRunning(true);
    },
    [notifPrefs.liveActivityEnabled]
  );

  const recordSessionAndCheckMilestones = useCallback(
    async (newSession: BookReadingSession) => {
      const prevStats = computeReadingStreakStats(allSessions);
      await db.sessions.add(newSession);
      const nextStats = computeReadingStreakStats([...allSessions, newSession]);

      const unlocked = detectUnlockedMilestone(prevStats, nextStats, notifPrefs);
      if (unlocked) {
        audioManager.playMilestoneChime();
        showFloatingAlert(
          {
            emoji: unlocked.emoji,
            title: unlocked.title,
            subtitle: unlocked.subtitle,
            tone: 'milestone'
          },
          7800
        );
        void fireLocalSystemNotification(
          `${unlocked.emoji} ${unlocked.title}`,
          unlocked.subtitle,
          `shelf-milestone-${unlocked.id}`
        );
      }

      if (notifPrefs.streakReminderEnabled) {
        void syncSmartPushMetadata({
          prefs: notifPrefs,
          stats: nextStats,
          activeBookTitle: activeReadingBookTitle
        });
      }
    },
    [allSessions, notifPrefs, showFloatingAlert, activeReadingBookTitle]
  );

  const handleConfirmFinishReading = useCallback(async () => {
    const bookId = tableSession?.book.id;
    const loggedSec = Math.round(elapsedSecondsRef.current || elapsedSeconds);
    setIsChronoRunning(false);
    setIsPickingTimerDuration(false);
    setTimerAlarmTriggered(false);
    setIsTableMinimized(false);
    setFloatingAlertBanner(null);
    clearPersistedReadingSession();
    liveReadingActivity.stop();
    audioManager.playPageTurn();
    audioManager.playDeepSoftWhoosh();
    setTableStage('flying-to-shelf');

    if (bookId !== undefined && loggedSec >= 1) {
      await recordSessionAndCheckMilestones({
        bookId,
        durationSeconds: loggedSec,
        dateKey: toLocalDateKey(Date.now()),
        mode: chronoMode,
        createdAt: Date.now()
      });
    }
  }, [tableSession, elapsedSeconds, chronoMode, recordSessionAndCheckMilestones]);

  const handleAddManualReadingTime = useCallback(
    async (bookId: number, durationMinutes: number, dateKey: string) => {
      const cleanMins = Math.max(1, Math.min(720, Math.round(durationMinutes)));
      audioManager.playButtonHum();
      await recordSessionAndCheckMilestones({
        bookId,
        durationSeconds: cleanMins * 60,
        dateKey: dateKey || toLocalDateKey(Date.now()),
        mode: 'manual',
        createdAt: Date.now()
      });
    },
    [recordSessionAndCheckMilestones]
  );

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isHoldingPlacingBook) return;
    const w = windowWidth || window.innerWidth || 1;
    const h = windowHeight || window.innerHeight || 1;
    pointerPos.current = {
      x: (e.clientX / w) * 2 - 1,
      y: -(e.clientY / h) * 2 + 1
    };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!isHoldingPlacingBook) return;
    if (e.touches.length > 0) {
      const touch = e.touches[0];
      const w = windowWidth || window.innerWidth || 1;
      const h = windowHeight || window.innerHeight || 1;
      pointerPos.current = {
        x: (touch.clientX / w) * 2 - 1,
        y: -(touch.clientY / h) * 2 + 1
      };
    }
  };

  // Glossy transparent warm glass surfaces (adapts backdrop-filter cost on low-tier GPUs to prevent compositor stalls!)
  const isLight = theme === 'light';
  const uiBackdropFilter = qualityProfile.glassBackdropFilter;
  const isLowGlass = uiBackdropFilter === 'none';
  const uiPillBg = isLight
    ? isLowGlass
      ? 'rgba(28, 24, 21, 0.93)'
      : 'rgba(28, 24, 21, 0.86)'
    : isLowGlass
    ? 'rgba(22, 19, 17, 0.88)'
    : 'rgba(22, 19, 17, 0.66)';
  const uiPillBorder = isFestiveSkin
    ? isLight
      ? '1px solid rgba(223, 180, 106, 0.36)'
      : '1px solid rgba(223, 180, 106, 0.30)'
    : isLight
    ? '1px solid rgba(255, 248, 240, 0.18)'
    : '1px solid rgba(255, 248, 240, 0.22)';
  const uiPillShadow = isLight
    ? '0 12px 32px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 248, 240, 0.22)'
    : '0 12px 28px rgba(0, 0, 0, 0.62), inset 0 1px 0 rgba(255, 248, 240, 0.24)';

  const glossyRoundBtnStyle: React.CSSProperties = {
    width: 52,
    height: 52,
    borderRadius: '50%',
    background: uiPillBg,
    backdropFilter: uiBackdropFilter,
    WebkitBackdropFilter: uiBackdropFilter,
    border: uiPillBorder,
    boxShadow: uiPillShadow,
    color: '#ffffff',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    transition: 'all 0.22s ease',
    padding: 0
  };

  // Preserves the exact byte-for-byte iOS safe-area calculation while lifting Android controls
  // cleanly above any floating visualViewport / gesture bar!
  const mobileBottomInset = (extraPx: number) =>
    isIOSDevice
      ? `calc(env(safe-area-inset-bottom, 16px) + ${extraPx}px)`
      : `calc(env(safe-area-inset-bottom, 0px) + var(--vv-bottom-offset, 0px) + ${extraPx + 4}px)`;

  const safeOpenIdx =
    activeBookEntries.length > 0 ? Math.min(openPageIndex, activeBookEntries.length - 1) : 0;
  const openRightEntry = activeBookEntries[safeOpenIdx];
  const openLeftEntry = safeOpenIdx > 0 ? activeBookEntries[safeOpenIdx - 1] : undefined;

  // Top bar is inaccessible & hidden while a book is displayed in spotlight, being placed, being thrown away, at the reading table, or a saved page is expanded!
  const isTopBarLocked =
    isSelected ||
    isHoldingPlacingBook ||
    isPageModalExpanded ||
    isDeletingBook ||
    isTableActive;

  const displayChronoSeconds =
    chronoMode === 'timer'
      ? Math.max(0, Math.ceil(timerGoalSeconds - elapsedSeconds))
      : Math.floor(elapsedSeconds);

  const timerRemainFraction =
    chronoMode === 'timer' && timerGoalSeconds > 0
      ? THREE.MathUtils.clamp((timerGoalSeconds - elapsedSeconds) / timerGoalSeconds, 0, 1)
      : 1;

  const activeDisplaySeconds =
    chronoMode === 'timer' && isPickingTimerDuration ? timerGoalSeconds : displayChronoSeconds;
  const hasChronoHours = activeDisplaySeconds >= 3600;

  const dialSize = isMobile ? 166 : 242;
  const dialStroke = isMobile ? 3.0 : 3.2;
  const dialRadius = (dialSize - dialStroke * 2 - 4) / 2;
  const dialCircumference = 2 * Math.PI * dialRadius;

  return (
    <div
      ref={shellRef}
      className="shelf-app-shell"
      onPointerMove={handlePointerMove}
      onTouchMove={handleTouchMove}
      style={{
        position: isIOSStandalone ? 'absolute' : 'fixed',
        top: 0,
        left: 0,
        right: 0,
        ...(isIOSStandalone
          ? {
              height: `${windowHeight}px`,
              minHeight: 'var(--app-height, 100dvh)'
            }
          : {
              bottom: 0,
              height: '100%'
            }),
        width: '100%',
        margin: 0,
        padding: 0,
        background: isLight ? '#e3d8c7' : '#0e0b09',
        overflow: 'hidden',
        overscrollBehavior: 'none',
        touchAction: activeTab === 'shelf' ? 'none' : 'auto',
        transition: 'background 0.5s cubic-bezier(0.4, 0, 0.2, 1)'
      }}
    >
      <style>{`
        html, body {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          width: 100%;
          height: 100%;
          margin: 0;
          padding: 0;
          overflow: hidden;
          overscroll-behavior: none;
          background-color: ${isLight ? '#e3d8c7' : '#0e0b09'};
          -webkit-user-select: none;
          user-select: none;
        }
        #root {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          width: 100%;
          height: 100%;
          margin: 0;
          padding: 0;
          overflow: hidden;
          background-color: ${isLight ? '#e3d8c7' : '#0e0b09'};
        }
        html.ios-standalone,
        html.ios-standalone body,
        html.ios-standalone #root {
          position: relative;
          top: auto;
          left: auto;
          right: auto;
          bottom: auto;
          height: var(--app-height, 100dvh);
          min-height: var(--app-height, 100dvh);
        }
        .seamless-glass-scroll {
          scrollbar-width: thin;
          scrollbar-color: rgba(255, 248, 240, 0.16) transparent;
        }
        .seamless-glass-scroll::-webkit-scrollbar {
          width: 4px;
          height: 4px;
        }
        .seamless-glass-scroll::-webkit-scrollbar-track {
          background: transparent;
        }
        .seamless-glass-scroll::-webkit-scrollbar-thumb {
          background: rgba(255, 248, 240, 0.16);
          border-radius: 9999px;
        }
        input[type=range].browse-slider {
          -webkit-appearance: none;
          appearance: none;
          background: rgba(255, 248, 240, 0.16);
          height: 6px;
          border-radius: 999px;
          outline: none;
          touch-action: pan-x;
        }
        input[type=range].browse-slider::-webkit-slider-thumb {
          -webkit-appearance: none;
          appearance: none;
          width: 24px;
          height: 24px;
          border-radius: 50%;
          background: #ffffff;
          box-shadow: 0 2px 10px rgba(0,0,0,0.55);
          cursor: pointer;
          border: 2px solid rgba(0, 0, 0, 0.2);
        }
        @media (max-width: 680px) {
          input[type="text"],
          input[type="number"],
          input[type="search"],
          textarea,
          select {
            font-size: 16px !important;
          }
        }
      `}</style>

      {/* Initial Splash Screen */}
      {isLoading && (
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            ...(isIOSStandalone ? { height: `${windowHeight}px` } : { bottom: 0, height: '100%' }),
            width: '100%',
            background: '#0e0b09',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            opacity: loadingFadeOut ? 0 : 1,
            transition: 'opacity 0.5s ease',
            pointerEvents: loadingFadeOut ? 'none' : 'all'
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
            <svg
              width={isFestiveSkin ? 142 : 58}
              height={isFestiveSkin ? 96 : 58}
              viewBox={isFestiveSkin ? '-18 -10 84 57' : '0 0 48 48'}
              fill="none"
              stroke="#f5f0e8"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ overflow: 'visible' }}
            >
              <path d="M6 6v36" />
              <path d="M42 6v36" />
              <path d="M6 18h36" />
              <path d="M6 32h36" />
              <path d="M6 42h36" />
              <path d="M12 18V9h4v9" />
              <path d="M16 18V9h4v9" />
              <path d="M22 18l4-8h4l-4 8" />
              <path d="M28 32v-10h4v10" />
              <path d="M32 32v-10h4v10" />
              <path d="M13 32l-3-9h4l3 9" />

              {isFestiveSkin && (
                <g>
                  {/* 3 Bigger, Whisper-Thin Line-Drawn Snowflakes */}
                  <g transform="translate(-8.2 7.6) scale(1.38)" strokeWidth="0.64">
                    <path d="M0 -3.4V3.4M-2.94 -1.7L2.94 1.7M-2.94 1.7L2.94 -1.7" />
                    <path d="M-0.95 -2.35L0 -1.65L0.95 -2.35M-0.95 2.35L0 1.65L0.95 2.35" />
                    <path d="M-2.5 -0.35L-1.45 -0.84L-1.55 -1.95M2.5 0.35L1.45 0.84L1.55 1.95" />
                    <path d="M-1.55 1.95L-1.45 0.84L-2.5 0.35M1.55 -1.95L1.45 -0.84L2.5 -0.35" />
                  </g>

                  <g transform="translate(57.4 30.4) scale(1.38)" strokeWidth="0.62">
                    <path d="M0 -3.0V3.0M-2.6 -1.5L2.6 1.5M-2.6 1.5L2.6 -1.5" />
                    <path d="M-0.82 -2.05L0 -1.45L0.82 -2.05M-0.82 2.05L0 1.45L0.82 2.05" />
                    <path d="M-2.18 -0.3L-1.28 -0.74L-1.36 -1.7M2.18 0.3L1.28 0.74L1.36 1.7" />
                    <path d="M-1.36 1.7L-1.28 0.74L-2.18 0.3M1.36 -1.7L1.28 -0.74L2.18 -0.3" />
                  </g>

                  <g transform="translate(-10.8 31.2) scale(1.42)" strokeWidth="0.58">
                    <path d="M0 -2.1V2.1M-1.82 -1.05L1.82 1.05M-1.82 1.05L1.82 -1.05" />
                  </g>

                  {/* Bigger Pure Line-Drawing Christmas Hat: No Inner Line, Natural Fabric Crinkle at the Bend */}
                  <g transform="translate(40.9 8.1) rotate(24) scale(1.12)" strokeWidth="1.78">
                    <path
                      d="M -7.6 -1.6 C -6.9 -11.8 0.4 -16.8 6.8 -13.6 C 7.7 -13.1 8.3 -12.3 9.2 -12.4 C 10.4 -12.5 11.7 -11.6 13.0 -10.1 C 14.8 -8.1 16.0 -5.8 16.7 -3.4 C 14.9 -4.9 13.1 -5.4 11.5 -6.8 C 10.7 -5.3 9.6 -5.1 8.9 -6.2 C 8.2 -4.5 7.9 -3.1 7.6 -1.6 Z"
                      fill="#0e0b09"
                    />

                    <path
                      d="M -8.6 -1.2 C -10.0 -0.6 -10.0 1.3 -8.5 1.9 C -7.7 3.1 -5.6 3.2 -4.5 2.1 C -3.3 3.3 -1.1 3.3 0.0 2.1 C 1.1 3.3 3.3 3.3 4.5 2.1 C 5.6 3.2 7.7 3.1 8.5 1.9 C 10.0 1.3 10.0 -0.6 8.6 -1.2 C 7.7 -2.6 5.5 -2.8 4.4 -1.7 C 3.2 -3.0 1.1 -3.0 0.0 -1.8 C -1.1 -3.0 -3.2 -3.0 -4.4 -1.7 C -5.5 -2.8 -7.7 -2.6 -8.6 -1.2 Z"
                      fill="#0e0b09"
                    />

                    <g transform="translate(17.5 -1.3)" strokeWidth="1.70">
                      <path
                        d="M 2.35 0 C 3.65 1.32 2.98 2.98 1.18 2.04 C 0.68 3.82 -0.68 3.82 -1.18 2.04 C -2.98 2.98 -3.65 1.32 -2.35 0 C -3.65 -1.32 -2.98 -2.98 -1.18 -2.04 C -0.68 -3.82 0.68 -3.82 1.18 -2.04 C 2.98 -2.98 3.65 -1.32 2.35 0 Z"
                        fill="#0e0b09"
                      />
                    </g>
                  </g>
                </g>
              )}
            </svg>
            <div
              style={{
                color: '#e7dfd5',
                fontSize: 12,
                fontWeight: 600,
                letterSpacing: '0.28em',
                textTransform: 'uppercase'
              }}
            >
              Shelf
            </div>
          </div>
        </div>
      )}

      {/* TOP BAR (Hidden & Locked while a book is displayed in Spotlight or Placement!) */}
      <div
        onPointerEnter={() => {
          if (isTopBarLocked) return;
          setHoveredBookId(null);
          setHighlightedBookId(null);
          document.body.style.cursor = 'default';
        }}
        style={{
          position: 'absolute',
          top: 'calc(env(safe-area-inset-top, 0px) + 14px)',
          left: isMobile ? 14 : 28,
          right: isMobile ? 14 : 28,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          zIndex: 65,
          opacity: isTopBarLocked ? 0 : 1,
          transform: isTopBarLocked ? 'translateY(-12px)' : 'translateY(0)',
          pointerEvents: isTopBarLocked ? 'none' : 'auto',
          transition: 'opacity 0.24s ease, transform 0.24s ease'
        }}
      >
        {/* Left: Library Search Pill */}
        <div style={{ position: 'relative' }}>
          <button
            onClick={() => {
              audioManager.playButtonHum();
              setIsDropdownOpen(!isDropdownOpen);
              setHighlightedBookId(null);
              setDropdownSearch('');
            }}
            title="Library Collection"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              background: uiPillBg,
              backdropFilter: uiBackdropFilter,
              WebkitBackdropFilter: uiBackdropFilter,
              border: uiPillBorder,
              height: 40,
              padding: '0 13px',
              borderRadius: 999,
              cursor: 'pointer',
              color: '#f5f0e8',
              boxShadow: uiPillShadow,
              fontSize: 13.5,
              fontWeight: 600
            }}
          >
            <span style={{ fontSize: 15 }}>📚</span>
            <span>{books.length}</span>
          </button>

          {isDropdownOpen && !isTopBarLocked && (
            <div
              onMouseLeave={() => setHighlightedBookId(null)}
              style={{
                position: 'absolute',
                top: 48,
                left: 0,
                width: isMobile ? Math.min(windowWidth - 28, 320) : 340,
                maxHeight: 'min(400px, calc(var(--vv-height, 100dvh) - 86px))',
                display: 'flex',
                flexDirection: 'column',
                background: 'rgba(22, 19, 17, 0.96)',
                backdropFilter: 'blur(28px)',
                border: uiPillBorder,
                borderRadius: 20,
                padding: '12px',
                boxShadow: '0 24px 56px rgba(0, 0, 0, 0.82)',
                zIndex: 90,
                boxSizing: 'border-box'
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '7px 11px',
                  background: 'rgba(255, 248, 240, 0.06)',
                  border: '1px solid rgba(255, 248, 240, 0.14)',
                  borderRadius: 11,
                  marginBottom: 10
                }}
              >
                <span style={{ fontSize: 13, opacity: 0.65 }}>🔍</span>
                <input
                  type="text"
                  placeholder="Search books…"
                  value={dropdownSearch}
                  onChange={(e) => setDropdownSearch(e.target.value)}
                  style={{
                    width: '100%',
                    background: 'transparent',
                    border: 'none',
                    outline: 'none',
                    color: '#f5f0e8',
                    fontSize: '14px'
                  }}
                />
                {dropdownSearch && (
                  <button
                    onClick={() => setDropdownSearch('')}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#a39a90',
                      cursor: 'pointer',
                      fontSize: 14
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>

              <div
                className="seamless-glass-scroll"
                style={{ overflowY: 'auto', maxHeight: 295, paddingRight: 3 }}
              >
                {filteredBooks.length === 0 ? (
                  <div style={{ padding: '20px 10px', fontSize: 12.5, color: '#787067', textAlign: 'center' }}>
                    {books.length === 0 ? 'Empty shelf' : 'No matches'}
                  </div>
                ) : (
                  filteredBooks.map((b) => (
                    <DropdownBookItem
                      key={b.id}
                      book={b}
                      entryCount={(b.id !== undefined && entriesCountMap.get(b.id)) || 0}
                      isHighlighted={highlightedBookId === b.id}
                      onHover={() => setHighlightedBookId(b.id ?? null)}
                      onLeave={() => setHighlightedBookId(null)}
                      onClick={() => {
                        audioManager.playDeepSoftWhoosh();
                        setActiveTab('shelf');
                        setSelectedId(b.id ?? null);
                        setIsFlipped(false);
                        setIsBookOpen(false);
                        setIsDropdownOpen(false);
                        setHighlightedBookId(null);
                        setShowDetailsSheet(false);
                        setIsActionMenuOpen(false);
                      }}
                    />
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* Center: Tab Switcher (Shelf · Room · Shelves) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 3,
            padding: 4,
            background: uiPillBg,
            backdropFilter: uiBackdropFilter,
            WebkitBackdropFilter: uiBackdropFilter,
            border: uiPillBorder,
            borderRadius: 999,
            boxShadow: uiPillShadow
          }}
        >
          <button
            onClick={() => {
              audioManager.playButtonHum();
              setActiveTab('shelf');
              setIsDropdownOpen(false);
            }}
            title="3D Shelf"
            style={{
              height: 32,
              padding: isMobile ? '0 12px' : '0 15px',
              borderRadius: 999,
              border:
                activeTab === 'shelf' && isFestiveSkin
                  ? '1px solid rgba(223, 180, 106, 0.44)'
                  : '1px solid transparent',
              cursor: 'pointer',
              fontSize: 12.5,
              fontWeight: 600,
              background:
                activeTab === 'shelf'
                  ? isFestiveSkin
                    ? 'rgba(38, 76, 48, 0.62)'
                    : 'rgba(245, 240, 232, 0.16)'
                  : 'transparent',
              color: activeTab === 'shelf' ? '#f5f0e8' : '#a39a90',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              transition: 'all 0.16s ease'
            }}
          >
            <span>{isFestiveSkin ? '🎄' : '🪵'}</span>
            {!isMobile && <span>Shelf</span>}
          </button>

          <button
            onClick={() => {
              audioManager.playButtonHum();
              setRoomInitialFocus(null);
              setActiveTab('reading-room');
              setIsDropdownOpen(false);
              setIsSettingsOpen(false);
            }}
            title="Reading Room"
            style={{
              height: 32,
              padding: isMobile ? '0 12px' : '0 15px',
              borderRadius: 999,
              border:
                activeTab === 'reading-room' && isFestiveSkin
                  ? '1px solid rgba(223, 180, 106, 0.44)'
                  : '1px solid transparent',
              cursor: 'pointer',
              fontSize: 12.5,
              fontWeight: 600,
              background:
                activeTab === 'reading-room'
                  ? isFestiveSkin
                    ? 'rgba(38, 76, 48, 0.62)'
                    : 'rgba(245, 240, 232, 0.16)'
                  : 'transparent',
              color: activeTab === 'reading-room' ? '#f5f0e8' : '#a39a90',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              transition: 'all 0.16s ease'
            }}
          >
            <span>📖</span>
            {!isMobile && <span>Room</span>}
            {unseenSavedCount > 0 && (
              <span
                style={{
                  fontSize: 10.5,
                  padding: '1px 6px',
                  borderRadius: 999,
                  background: 'rgba(132, 169, 140, 0.26)',
                  color: '#cce3d1',
                  fontWeight: 700
                }}
              >
                {unseenSavedCount}
              </span>
            )}
          </button>

          <button
            onClick={() => {
              audioManager.playButtonHum();
              setActiveTab('shelves');
              setIsDropdownOpen(false);
              setIsSettingsOpen(false);
            }}
            title="Manage Shelves"
            style={{
              height: 32,
              padding: isMobile ? '0 12px' : '0 15px',
              borderRadius: 999,
              border:
                activeTab === 'shelves' && isFestiveSkin
                  ? '1px solid rgba(223, 180, 106, 0.44)'
                  : '1px solid transparent',
              cursor: 'pointer',
              fontSize: 12.5,
              fontWeight: 600,
              background:
                activeTab === 'shelves'
                  ? isFestiveSkin
                    ? 'rgba(38, 76, 48, 0.62)'
                    : 'rgba(245, 240, 232, 0.16)'
                  : 'transparent',
              color: activeTab === 'shelves' ? '#f5f0e8' : '#a39a90',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              transition: 'all 0.16s ease'
            }}
          >
            <span>🗂️</span>
            {!isMobile && <span>Shelves</span>}
          </button>
        </div>

        {/* Right: + Add Button */}
        <button
          onClick={() => {
            audioManager.playButtonHum();
            setIsModalOpen(true);
            setIsDropdownOpen(false);
          }}
          title="Add Book"
          style={{
            height: 40,
            width: isMobile ? 40 : 'auto',
            padding: isMobile ? 0 : '0 15px',
            background: uiPillBg,
            color: '#f5f0e8',
            borderRadius: 999,
            border: uiPillBorder,
            fontWeight: 600,
            fontSize: 13.5,
            cursor: 'pointer',
            backdropFilter: uiBackdropFilter,
            WebkitBackdropFilter: uiBackdropFilter,
            boxShadow: uiPillShadow,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6
          }}
        >
          <span style={{ fontSize: 19, fontWeight: 500, lineHeight: 1 }}>+</span>
          {!isMobile && <span>Add</span>}
        </button>
      </div>

      {/* IN-APP DYNAMIC-ISLAND FLOATING LIVE READING PILL (When reading timer/stopwatch runs in background!) */}
      {isTableMinimized &&
        (tableStage === 'reading-active' || tableStage === 'confirm-stop') &&
        tableSession && (
          <div
            onClick={() => {
              audioManager.playButtonHum();
              setActiveTab('shelf');
              setSelectedId(null);
              setIsTableMinimized(false);
            }}
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              ...(activeTab === 'shelf'
                ? { top: 'calc(env(safe-area-inset-top, 0px) + 62px)' }
                : { bottom: isMobile ? mobileBottomInset(14) : 22 }),
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 145,
              width: isMobile ? 'calc(100% - 28px)' : 326,
              maxWidth: 344,
              padding: '8px 11px 10px',
              borderRadius: 18,
              background: 'rgba(20, 17, 15, 0.92)',
              backdropFilter: 'blur(28px) saturate(200%)',
              WebkitBackdropFilter: 'blur(28px) saturate(200%)',
              border: '1px solid rgba(223, 180, 106, 0.36)',
              boxShadow:
                '0 16px 38px rgba(0, 0, 0, 0.68), inset 0 1px 0 rgba(255, 248, 240, 0.16)',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              cursor: 'pointer',
              overflow: 'hidden',
              color: '#faf5ec'
            }}
          >
            {/* Mini Book Cover Badge */}
            <div
              style={{
                width: 26,
                height: 36,
                borderRadius: 5,
                overflow: 'hidden',
                flexShrink: 0,
                background:
                  tableSession.book.extractedColor || tableSession.book.color || '#6e4f35',
                border: '1px solid rgba(255, 248, 240, 0.22)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              {(getInstantCoverSrc(tableSession.book) || tableSession.book.coverUrl) ? (
                <img
                  src={getInstantCoverSrc(tableSession.book) || tableSession.book.coverUrl}
                  alt=""
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                <span style={{ fontSize: 12 }}>📖</span>
              )}
            </div>

            {/* Book Title & Live Status */}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: '#faf5ec',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis'
                }}
              >
                {tableSession.book.title}
              </div>
              <div style={{ fontSize: 10.5, color: '#bfb5a8', marginTop: 1 }}>
                {chronoMode === 'timer'
                  ? isChronoRunning
                    ? 'Timer running · Tap to open'
                    : 'Timer paused · Tap to open'
                  : isChronoRunning
                  ? 'Stopwatch active · Tap to open'
                  : 'Stopwatch paused · Tap to open'}
              </div>
            </div>

            {/* Live Ticking Time Readout */}
            <div
              style={{
                fontSize: 14,
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
                color: '#f5ead8',
                letterSpacing: '0.02em',
                flexShrink: 0
              }}
            >
              {formatChronometerDigits(displayChronoSeconds)}
            </div>

            {/* Quick Pause / Resume Button */}
            <button
              onClick={(e) => {
                e.stopPropagation();
                audioManager.playButtonHum();
                if (!isChronoRunning) {
                  liveReadingActivity.unlockFromUserGesture(
                    notifPrefs.liveActivityEnabled !== false
                  );
                }
                setIsChronoRunning((r) => !r);
              }}
              title={isChronoRunning ? 'Pause' : 'Resume'}
              style={{
                width: 30,
                height: 30,
                borderRadius: '50%',
                border: '1px solid rgba(255, 248, 240, 0.24)',
                background: isChronoRunning ? 'rgba(255, 248, 240, 0.10)' : '#faf5ec',
                color: isChronoRunning ? '#faf5ec' : '#181411',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                padding: 0,
                flexShrink: 0
              }}
            >
              {isChronoRunning ? (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
                  <rect x="6" y="5" width="4" height="14" rx="1.2" />
                  <rect x="14" y="5" width="4" height="14" rx="1.2" />
                </svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5.5v13l11-6.5-11-6.5z" />
                </svg>
              )}
            </button>

            {/* Live Bottom Edge Progress Bar */}
            <div
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: 0,
                height: 3,
                background: 'rgba(255, 248, 240, 0.10)'
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${
                    chronoMode === 'timer'
                      ? Math.round(timerRemainFraction * 100)
                      : Math.min(100, Math.round(((elapsedSeconds % 3600) / 3600) * 100))
                  }%`,
                  background:
                    chronoMode === 'timer'
                      ? 'linear-gradient(90deg, #d8a25e 0%, #f5e6c8 100%)'
                      : 'linear-gradient(90deg, #84a98c 0%, #cce3d1 100%)',
                  transition: 'width 0.35s linear'
                }}
              />
            </div>
          </div>
        )}

      {/* ALWAYS-MOUNTED HIDDEN BACKUP FILE INPUT */}
      <input
        ref={backupFileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleImportShelfBackup}
        style={{ display: 'none' }}
      />

      {/* SETTINGS SUB-POPUPS: NOTIFICATIONS & UPDATE / BACKUP / RESTORE */}
      {settingsPopup && (
        <div
          onClick={() => {
            audioManager.playButtonHum();
            setSettingsPopup(null);
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 225,
            background: 'rgba(10, 8, 7, 0.62)',
            backdropFilter: 'blur(14px)',
            WebkitBackdropFilter: 'blur(14px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '18px 16px'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 336,
              background: 'rgba(22, 19, 17, 0.96)',
              backdropFilter: 'blur(32px) saturate(210%)',
              WebkitBackdropFilter: 'blur(32px) saturate(210%)',
              border: uiPillBorder,
              borderRadius: 24,
              padding: '16px 18px 18px',
              boxShadow:
                '0 26px 58px rgba(0, 0, 0, 0.84), inset 0 1px 0 rgba(255, 248, 240, 0.16)',
              color: '#f5f0e8',
              display: 'flex',
              flexDirection: 'column',
              gap: 11
            }}
          >
            {/* Popup Header with Back-to-Settings & Close */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  onClick={() => {
                    audioManager.playButtonHum();
                    setSettingsPopup(null);
                    setIsSettingsOpen(true);
                  }}
                  title="Back to Settings"
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: '50%',
                    border: '1px solid rgba(255, 248, 240, 0.16)',
                    background: 'rgba(255, 248, 240, 0.07)',
                    color: '#e5ddd3',
                    fontSize: 15,
                    lineHeight: 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    padding: 0
                  }}
                >
                  ‹
                </button>
                <span style={{ fontSize: 13.5, fontWeight: 700, color: '#faf5ec' }}>
                  {settingsPopup === 'notifications' ? 'Notifications' : 'Update & Backup'}
                </span>
              </div>

              <button
                onClick={() => {
                  audioManager.playButtonHum();
                  setSettingsPopup(null);
                }}
                title="Close"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#a39a90',
                  cursor: 'pointer',
                  fontSize: 14,
                  padding: '4px 6px'
                }}
              >
                ✕
              </button>
            </div>

            {settingsPopup === 'notifications' ? (
              <>
                {/* Daily Streak Push Card */}
                <div
                  style={{
                    background: 'rgba(255, 248, 240, 0.045)',
                    border: '1px solid rgba(255, 248, 240, 0.10)',
                    borderRadius: 14,
                    padding: '11px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 9
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600 }}>🔔 Daily Streak Push</span>
                      {streakStats.currentStreak > 0 && (
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 700,
                            padding: '1px 6px',
                            borderRadius: 999,
                            background: 'rgba(227, 168, 97, 0.18)',
                            color: '#f0c98e'
                          }}
                        >
                          🔥 {streakStats.currentStreak}d
                        </span>
                      )}
                    </div>
                    <button
                      onClick={handleToggleStreakPush}
                      disabled={isPushBusy}
                      style={{
                        padding: '3.5px 10px',
                        borderRadius: 999,
                        border: '1px solid rgba(255, 248, 240, 0.18)',
                        background: notifPrefs.streakReminderEnabled
                          ? 'rgba(132, 169, 140, 0.28)'
                          : 'transparent',
                        color: notifPrefs.streakReminderEnabled ? '#cce3d1' : '#787067',
                        fontSize: 10.5,
                        fontWeight: 600,
                        cursor: isPushBusy ? 'wait' : 'pointer'
                      }}
                    >
                      {isPushBusy ? '…' : notifPrefs.streakReminderEnabled ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8
                    }}
                  >
                    <span style={{ fontSize: 11.5, color: '#a39a90' }}>Reminder time</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="time"
                        value={notifPrefs.reminderTime}
                        onChange={(e) => {
                          if (e.target.value) {
                            handleUpdateNotifPrefs({ reminderTime: e.target.value });
                          }
                        }}
                        style={{
                          height: 27,
                          padding: '0 8px',
                          borderRadius: 8,
                          border: '1px solid rgba(255, 248, 240, 0.16)',
                          background: 'rgba(255, 248, 240, 0.07)',
                          color: '#f5f0e8',
                          fontSize: 11.5,
                          fontFamily: 'inherit',
                          colorScheme: 'dark'
                        }}
                      />
                      {notifPrefs.streakReminderEnabled && (
                        <button
                          onClick={handleSendTestPush}
                          disabled={isPushBusy}
                          title="Sends in 6s so you can close the app or lock your phone"
                          style={{
                            height: 27,
                            padding: '0 9px',
                            borderRadius: 8,
                            border: '1px solid rgba(255, 248, 240, 0.16)',
                            background: 'rgba(255, 248, 240, 0.08)',
                            color: '#e6ded3',
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: isPushBusy ? 'wait' : 'pointer'
                          }}
                        >
                          Test (6s)
                        </button>
                      )}
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8
                    }}
                  >
                    <span style={{ fontSize: 11.5, color: '#a39a90' }}>
                      Skip if already read today
                    </span>
                    <button
                      onClick={() => {
                        audioManager.playButtonHum();
                        handleUpdateNotifPrefs({
                          skipIfReadToday: !(notifPrefs.skipIfReadToday !== false)
                        });
                      }}
                      style={{
                        padding: '3px 9px',
                        borderRadius: 999,
                        border: '1px solid rgba(255, 248, 240, 0.18)',
                        background:
                          notifPrefs.skipIfReadToday !== false
                            ? 'rgba(132, 169, 140, 0.25)'
                            : 'transparent',
                        color:
                          notifPrefs.skipIfReadToday !== false ? '#cce3d1' : '#787067',
                        fontSize: 10.5,
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      {notifPrefs.skipIfReadToday !== false ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  {pushStatusMsg && (
                    <div
                      style={{
                        fontSize: 10.5,
                        color: pushStatusMsg.startsWith('✓') ? '#b6dfbf' : '#c9b49f',
                        lineHeight: 1.32
                      }}
                    >
                      {pushStatusMsg}
                    </div>
                  )}
                </div>

                {/* Lock Screen Live Activity Card (iOS & Android) */}
                <div
                  style={{
                    background: 'rgba(255, 248, 240, 0.045)',
                    border: '1px solid rgba(255, 248, 240, 0.10)',
                    borderRadius: 14,
                    padding: '10px 12px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                      📱 Lock Screen Live Activity
                    </div>
                    <div style={{ fontSize: 10.5, color: '#a39a90', marginTop: 1.5 }}>
                      Book cover &amp; live timer/stopwatch bar on Lock Screen
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      audioManager.playButtonHum();
                      const next = !(notifPrefs.liveActivityEnabled !== false);
                      handleUpdateNotifPrefs({ liveActivityEnabled: next });
                      if (!next) {
                        liveReadingActivity.stop();
                      }
                    }}
                    style={{
                      padding: '3.5px 10px',
                      borderRadius: 999,
                      border: '1px solid rgba(255, 248, 240, 0.18)',
                      background:
                        notifPrefs.liveActivityEnabled !== false
                          ? 'rgba(132, 169, 140, 0.25)'
                          : 'transparent',
                      color:
                        notifPrefs.liveActivityEnabled !== false ? '#cce3d1' : '#787067',
                      fontSize: 10.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      flexShrink: 0
                    }}
                  >
                    {notifPrefs.liveActivityEnabled !== false ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Timer 00:00 Alarm Card */}
                <div
                  style={{
                    background: 'rgba(255, 248, 240, 0.045)',
                    border: '1px solid rgba(255, 248, 240, 0.10)',
                    borderRadius: 14,
                    padding: '10px 12px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>⏱️ Timer 00:00 Alarm</div>
                    <div style={{ fontSize: 10.5, color: '#a39a90', marginTop: 1.5 }}>
                      Library chime &amp; +5m / +10m banner
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      audioManager.playButtonHum();
                      handleUpdateNotifPrefs({ timerAlarmEnabled: !notifPrefs.timerAlarmEnabled });
                    }}
                    style={{
                      padding: '3.5px 10px',
                      borderRadius: 999,
                      border: '1px solid rgba(255, 248, 240, 0.18)',
                      background: notifPrefs.timerAlarmEnabled
                        ? 'rgba(132, 169, 140, 0.25)'
                        : 'transparent',
                      color: notifPrefs.timerAlarmEnabled ? '#cce3d1' : '#787067',
                      fontSize: 10.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      flexShrink: 0
                    }}
                  >
                    {notifPrefs.timerAlarmEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Streak & Goal Alerts Card */}
                <div
                  style={{
                    background: 'rgba(255, 248, 240, 0.045)',
                    border: '1px solid rgba(255, 248, 240, 0.10)',
                    borderRadius: 14,
                    padding: '10px 12px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>🏆 Streak &amp; Goal Alerts</div>
                    <div style={{ fontSize: 10.5, color: '#a39a90', marginTop: 1.5 }}>
                      Celebrate streak days &amp; weekly goals
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      audioManager.playButtonHum();
                      handleUpdateNotifPrefs({ milestonesEnabled: !notifPrefs.milestonesEnabled });
                    }}
                    style={{
                      padding: '3.5px 10px',
                      borderRadius: 999,
                      border: '1px solid rgba(255, 248, 240, 0.18)',
                      background: notifPrefs.milestonesEnabled
                        ? 'rgba(132, 169, 140, 0.25)'
                        : 'transparent',
                      color: notifPrefs.milestonesEnabled ? '#cce3d1' : '#787067',
                      fontSize: 10.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      flexShrink: 0
                    }}
                  >
                    {notifPrefs.milestonesEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>
              </>
            ) : (
              <>
                {/* App Update Card */}
                <div
                  style={{
                    background: 'rgba(255, 248, 240, 0.045)',
                    border: '1px solid rgba(255, 248, 240, 0.10)',
                    borderRadius: 14,
                    padding: '11px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 9
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between'
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 600, color: '#e6ded3' }}>
                      Current Version
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: '#b8aea2',
                        background: 'rgba(255, 248, 240, 0.08)',
                        border: '1px solid rgba(255, 248, 240, 0.14)',
                        padding: '2px 8px',
                        borderRadius: 999
                      }}
                    >
                      {APP_BUILD_VERSION}
                    </span>
                  </div>

                  <button
                    onClick={handleForceAppUpdate}
                    disabled={isForceUpdating}
                    style={{
                      width: '100%',
                      padding: '9px 12px',
                      borderRadius: 11,
                      border: '1px solid rgba(132, 169, 140, 0.42)',
                      background: 'rgba(132, 169, 140, 0.20)',
                      color: '#dcf0e0',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: isForceUpdating ? 'default' : 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 7
                    }}
                  >
                    <span>🔄</span>
                    <span>{isForceUpdating ? 'Updating…' : 'Force Update App'}</span>
                  </button>
                </div>

                {/* Backup & Restore Card */}
                <div
                  style={{
                    background: 'rgba(255, 248, 240, 0.045)',
                    border: '1px solid rgba(255, 248, 240, 0.10)',
                    borderRadius: 14,
                    padding: '11px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#e6ded3' }}>
                    Local Library Backup
                  </div>

                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      onClick={handleExportShelfBackup}
                      style={{
                        flex: 1,
                        padding: '9px 10px',
                        borderRadius: 10,
                        border: '1px solid rgba(255, 248, 240, 0.16)',
                        background: 'rgba(255, 248, 240, 0.08)',
                        color: '#f5f0e8',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6
                      }}
                    >
                      <span>💾</span>
                      <span>Backup</span>
                    </button>

                    <button
                      onClick={() => {
                        audioManager.playButtonHum();
                        backupFileInputRef.current?.click();
                      }}
                      style={{
                        flex: 1,
                        padding: '9px 10px',
                        borderRadius: 10,
                        border: '1px solid rgba(255, 248, 240, 0.16)',
                        background: 'rgba(255, 248, 240, 0.08)',
                        color: '#f5f0e8',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6
                      }}
                    >
                      <span>📂</span>
                      <span>Restore</span>
                    </button>
                  </div>

                  {dataSyncStatus && (
                    <div
                      style={{
                        fontSize: 11,
                        color: dataSyncStatus.startsWith('✓') ? '#b6dfbf' : '#d6b49c',
                        textAlign: 'center',
                        fontWeight: 500
                      }}
                    >
                      {dataSyncStatus}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* FLOATING TIMER ALARM & STREAK/GOAL MILESTONE BANNER */}
      {floatingAlertBanner && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 'calc(env(safe-area-inset-top, 0px) + 14px)',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 240,
            width: isMobile ? 'calc(100% - 28px)' : 'auto',
            minWidth: isMobile ? 0 : 320,
            maxWidth: 420,
            padding: '10px 14px',
            borderRadius: 18,
            background:
              floatingAlertBanner.tone === 'milestone'
                ? 'rgba(26, 22, 18, 0.96)'
                : 'rgba(24, 21, 18, 0.96)',
            backdropFilter: 'blur(30px) saturate(210%)',
            WebkitBackdropFilter: 'blur(30px) saturate(210%)',
            border:
              floatingAlertBanner.tone === 'milestone'
                ? '1px solid rgba(232, 185, 106, 0.52)'
                : '1px solid rgba(152, 198, 162, 0.48)',
            boxShadow:
              '0 18px 44px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 248, 240, 0.18)',
            display: 'flex',
            alignItems: 'center',
            gap: 11,
            color: '#faf5ec'
          }}
        >
          <span
            style={{
              width: 34,
              height: 34,
              borderRadius: '50%',
              flexShrink: 0,
              background:
                floatingAlertBanner.tone === 'milestone'
                  ? 'rgba(232, 185, 106, 0.22)'
                  : 'rgba(132, 169, 140, 0.24)',
              border:
                floatingAlertBanner.tone === 'milestone'
                  ? '1px solid rgba(232, 185, 106, 0.46)'
                  : '1px solid rgba(164, 206, 173, 0.46)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 16
            }}
          >
            {floatingAlertBanner.emoji}
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: '#faf5ec' }}>
              {floatingAlertBanner.title}
            </div>
            <div
              style={{
                fontSize: 11,
                color: '#c8bfb3',
                marginTop: 1.5,
                lineHeight: 1.32
              }}
            >
              {floatingAlertBanner.subtitle}
            </div>
          </div>
          <button
            onClick={() => setFloatingAlertBanner(null)}
            title="Dismiss"
            style={{
              background: 'transparent',
              border: 'none',
              color: '#a39a90',
              fontSize: 13,
              cursor: 'pointer',
              padding: '4px 6px',
              flexShrink: 0
            }}
          >
            ✕
          </button>
        </div>
      )}

      {/* SHELVES COLLECTION TAB */}
      {activeTab === 'shelves' && (
        <ShelvesView
          shelves={shelves}
          activeShelfId={activeShelfId}
          allBooks={allBooks}
          allEntries={allEntries}
          isLight={isLight}
          isMobile={isMobile}
          isFestive={isFestiveSkin}
          onSelectShelf={handleSelectShelfCollection}
          onCreateShelf={handleCreateShelfCollection}
          onRenameShelf={handleRenameShelfCollection}
          onDeleteShelf={handleDeleteShelfCollection}
        />
      )}

      {/* READING ROOM TAB */}
      {activeTab === 'reading-room' && (
        <ReadingRoomView
          books={books}
          entries={entries}
          readingSessions={readingSessions}
          shelfName={shelves.length > 1 ? activeShelfObj?.name : undefined}
          unseenSavedCount={unseenSavedCount}
          onMarkSavedPagesSeen={handleMarkSavedPagesSeen}
          onExpandedPageChange={setIsPageModalExpanded}
          isLight={isLight}
          isMobile={isMobile}
          isFestive={isFestiveSkin}
          initialFocus={roomInitialFocus}
          onConsumeInitialFocus={() => setRoomInitialFocus(null)}
          streakStats={streakStats}
          notifPrefs={notifPrefs}
          pushStatusMsg={pushStatusMsg}
          isPushBusy={isPushBusy}
          onToggleStreakPush={handleToggleStreakPush}
          onUpdateNotifPrefs={handleUpdateNotifPrefs}
          onInspectOnShelf={(bookId) => {
            setActiveTab('shelf');
            setSelectedId(bookId);
            setIsFlipped(false);
            setIsBookOpen(false);
            setShowDetailsSheet(false);
            setIsActionMenuOpen(false);
          }}
          onOpenBookReader={(bookId, pageIdx = 0) => {
            setActiveTab('shelf');
            setSelectedId(bookId);
            setIsFlipped(false);
            setOpenPageIndex(pageIdx);
            setIsBookOpen(true);
            setShowDetailsSheet(false);
            setIsActionMenuOpen(false);
          }}
          onStartBookTimer={(bookId) => {
            const b = books.find((item) => item.id === bookId);
            if (b) handleLaunchReadingTable(b, false);
          }}
          onAddManualReadingTime={handleAddManualReadingTime}
          onAddBookClick={() => setIsModalOpen(true)}
        />
      )}

      {/* 3D SHELF OVERLAYS */}
      {activeTab === 'shelf' && (
        <>
          {/* Browse Mode Floating Book Title Pill */}
          {isBrowseMode && browsedBook && !isSelected && !isHoldingPlacingBook && (
            <div
              onClick={() => {
                audioManager.playDeepSoftWhoosh();
                setSelectedId(browsedBook.id!);
                setIsFlipped(false);
                setIsBookOpen(false);
                setShowDetailsSheet(false);
                setIsActionMenuOpen(false);
              }}
              style={{
                position: 'absolute',
                top: 'calc(env(safe-area-inset-top, 0px) + 66px)',
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 45,
                background: uiPillBg,
                backdropFilter: 'blur(30px) saturate(200%)',
                border: uiPillBorder,
                boxShadow: uiPillShadow,
                padding: '9px 18px',
                borderRadius: 999,
                cursor: 'pointer',
                maxWidth: '88vw',
                textAlign: 'center'
              }}
            >
              <div
                style={{
                  color: '#f5f0e8',
                  fontSize: 13.5,
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  maxWidth: isMobile ? 240 : 370
                }}
              >
                {browsedBook.title}
              </div>
              <div style={{ color: '#a89f94', fontSize: 11, marginTop: 1 }}>
                {browsedBook.author} · {'★'.repeat(browsedBook.rating)}
              </div>
            </div>
          )}

          {/* Minimal Placement Prompt */}
          {isHoldingPlacingBook && placementMode === 'glide' && (!isMobile || !isDraggingShelf) && (
            <div
              style={{
                position: 'absolute',
                top: 'calc(env(safe-area-inset-top, 0px) + 22px)',
                left: '50%',
                transform: 'translateX(-50%)',
                pointerEvents: 'none',
                background: uiPillBg,
                backdropFilter: 'blur(24px)',
                border: uiPillBorder,
                borderRadius: 999,
                padding: '7px 16px',
                color: '#e7dfd5',
                fontSize: 12,
                fontWeight: 500,
                boxShadow: uiPillShadow,
                zIndex: 85
              }}
            >
              {isMobile ? 'Hold & drag to position · Release to place' : 'Glide over shelves · Click to place'}
            </div>
          )}

          {/* D-Pad Controller */}
          {isHoldingPlacingBook && placementMode === 'dpad' && (
            <div
              style={{
                position: 'absolute',
                bottom: isMobile ? mobileBottomInset(84) : 96,
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 85
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, 46px)',
                  gridTemplateRows: 'repeat(3, 46px)',
                  gap: 6,
                  background: uiPillBg,
                  backdropFilter: 'blur(32px) saturate(210%)',
                  padding: 8,
                  borderRadius: 24,
                  border: uiPillBorder,
                  boxShadow: uiPillShadow
                }}
              >
                <div />
                <button
                  onClick={() => handleDPadMove(1, 0)}
                  style={{
                    background: 'rgba(255, 255, 255, 0.12)',
                    border: '1px solid rgba(255, 255, 255, 0.25)',
                    borderRadius: 14,
                    color: '#ffffff',
                    fontSize: 17,
                    cursor: 'pointer'
                  }}
                >
                  ▲
                </button>
                <div />

                <button
                  onClick={() => handleDPadMove(0, -1)}
                  style={{
                    background: 'rgba(255, 255, 255, 0.12)',
                    border: '1px solid rgba(255, 255, 255, 0.25)',
                    borderRadius: 14,
                    color: '#ffffff',
                    fontSize: 17,
                    cursor: 'pointer'
                  }}
                >
                  ◀
                </button>

                <button
                  onClick={async () => {
                    if (editingBook && hoveredPlacement) {
                      await handleConfirmPlacement(hoveredPlacement.row, hoveredPlacement.slot);
                    }
                  }}
                  title="Confirm Placement"
                  style={{
                    background: 'rgba(132, 169, 140, 0.36)',
                    border: '1.5px solid rgba(158, 199, 167, 0.75)',
                    borderRadius: '50%',
                    color: '#ffffff',
                    fontSize: 20,
                    fontWeight: 700,
                    cursor: 'pointer',
                    boxShadow: '0 0 14px rgba(132, 169, 140, 0.4), inset 0 1px 1px rgba(255, 255, 255, 0.7)'
                  }}
                >
                  ✓
                </button>

                <button
                  onClick={() => handleDPadMove(0, 1)}
                  style={{
                    background: 'rgba(255, 255, 255, 0.12)',
                    border: '1px solid rgba(255, 255, 255, 0.25)',
                    borderRadius: 14,
                    color: '#ffffff',
                    fontSize: 17,
                    cursor: 'pointer'
                  }}
                >
                  ▶
                </button>

                <div />
                <button
                  onClick={() => handleDPadMove(-1, 0)}
                  style={{
                    background: 'rgba(255, 255, 255, 0.12)',
                    border: '1px solid rgba(255, 255, 255, 0.25)',
                    borderRadius: 14,
                    color: '#ffffff',
                    fontSize: 17,
                    cursor: 'pointer'
                  }}
                >
                  ▼
                </button>
                <div />
              </div>
            </div>
          )}

          {/* RESTORED ORIGINAL CLEAR WHITE SVG PLACEMENT MODE DOCK */}
          {isHoldingPlacingBook && (
            <div
              style={{
                position: 'absolute',
                bottom: isMobile ? mobileBottomInset(16) : 26,
                left: '50%',
                transform: 'translateX(-50%)',
                display: 'flex',
                alignItems: 'center',
                gap: 16,
                zIndex: 90
              }}
            >
              <button
                onClick={() => {
                  audioManager.playButtonHum();
                  setPlacementMode('glide');
                }}
                title="Glide Mode"
                style={{
                  ...glossyRoundBtnStyle,
                  background: placementMode === 'glide' ? 'rgba(54, 48, 42, 0.95)' : uiPillBg,
                  border:
                    placementMode === 'glide'
                      ? '1.5px solid rgba(255, 255, 255, 0.85)'
                      : uiPillBorder,
                  boxShadow:
                    placementMode === 'glide'
                      ? '0 0 20px rgba(255, 255, 255, 0.35), inset 0 1px 1px rgba(255, 255, 255, 0.8)'
                      : uiPillShadow,
                  transform: placementMode === 'glide' ? 'scale(1.06)' : 'scale(1.0)'
                }}
              >
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 2v9" />
                  <path d="m9 5 3-3 3 3" />
                  <path d="M7 11.5a2.5 2.5 0 0 1 5 0V12h1a2 2 0 0 1 2 2v1a2 2 0 0 1 2 2v1a5 5 0 0 1-10 0v-6.5Z" />
                </svg>
              </button>

              <button
                onClick={() => {
                  audioManager.playButtonHum();
                  setPlacementMode('dpad');
                }}
                title="D-Pad Mode"
                style={{
                  ...glossyRoundBtnStyle,
                  background: placementMode === 'dpad' ? 'rgba(54, 48, 42, 0.95)' : uiPillBg,
                  border:
                    placementMode === 'dpad'
                      ? '1.5px solid rgba(255, 255, 255, 0.85)'
                      : uiPillBorder,
                  boxShadow:
                    placementMode === 'dpad'
                      ? '0 0 20px rgba(255, 255, 255, 0.35), inset 0 1px 1px rgba(255, 255, 255, 0.8)'
                      : uiPillShadow,
                  transform: placementMode === 'dpad' ? 'scale(1.06)' : 'scale(1.0)'
                }}
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 3l3 3.5h-2.2v3.7h-1.6V6.5H9L12 3z" />
                  <path d="M12 21l-3-3.5h2.2v-3.7h1.6v3.7H15L12 21z" />
                  <path d="M3 12l3.5-3v2.2h3.7v1.6H6.5V15L3 12z" />
                  <path d="M21 12l-3.5 3v-2.2h-3.7v-1.6h3.7V9L21 12z" />
                </svg>
              </button>

              <button
                onClick={() => {
                  audioManager.playButtonHum();
                  if (editingBook) setEditingBook(null);
                  setHoveredPlacement(null);
                }}
                title="Cancel Placement"
                style={{
                  ...glossyRoundBtnStyle,
                  background: isLight ? 'rgba(70, 24, 24, 0.88)' : 'rgba(239, 68, 68, 0.18)',
                  border: '1px solid rgba(248, 113, 113, 0.48)',
                  color: '#fca5a5',
                  fontSize: 20,
                  fontWeight: 700
                }}
              >
                ✕
              </button>
            </div>
          )}

          {/* RESTORED BULLSEYE SCROLL BUTTON & SLIDER */}
          {!isHoldingPlacingBook && !isSelected && !isDeletingBook && !isTableActive && (
            <div
              style={{
                position: 'absolute',
                bottom: isMobile ? mobileBottomInset(16) : 34,
                left: '50%',
                transform: 'translateX(-50%)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 14,
                zIndex: 45
              }}
            >
              {isBrowseMode && sortedBooks.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, maxWidth: '92vw' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '6px 14px',
                      background: uiPillBg,
                      backdropFilter: 'blur(30px) saturate(210%)',
                      border: uiPillBorder,
                      borderRadius: 999,
                      boxShadow: uiPillShadow,
                      width: isMobile ? Math.min(windowWidth - 110, 250) : 290,
                      boxSizing: 'border-box'
                    }}
                  >
                    <button
                      onClick={() => {
                        audioManager.playButtonHum();
                        setBrowseFloat((prev) => Math.max(0, Math.round(prev) - 1));
                      }}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#f5f0e8',
                        cursor: 'pointer',
                        fontSize: 20,
                        lineHeight: 1,
                        padding: '2px 4px',
                        opacity: activeBrowseIndex > 0 ? 0.95 : 0.3
                      }}
                    >
                      ‹
                    </button>

                    <input
                      type="range"
                      className="browse-slider"
                      min={0}
                      max={Math.max(0, sortedBooks.length - 1)}
                      step={0.01}
                      value={clampedBrowseFloat}
                      onChange={(e) => setBrowseFloat(parseFloat(e.target.value))}
                      style={{ flex: 1 }}
                    />

                    <button
                      onClick={() => {
                        audioManager.playButtonHum();
                        setBrowseFloat((prev) =>
                          Math.min(sortedBooks.length - 1, Math.round(prev) + 1)
                        );
                      }}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#f5f0e8',
                        cursor: 'pointer',
                        fontSize: 20,
                        lineHeight: 1,
                        padding: '2px 4px',
                        opacity: activeBrowseIndex < sortedBooks.length - 1 ? 0.95 : 0.3
                      }}
                    >
                      ›
                    </button>
                  </div>

                  <div
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: '50%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: uiPillBg,
                      backdropFilter: 'blur(30px) saturate(210%)',
                      border: uiPillBorder,
                      boxShadow: uiPillShadow,
                      color: '#f5f0e8',
                      fontSize: 11,
                      fontWeight: 600,
                      flexShrink: 0
                    }}
                  >
                    {sortedBooks.length === 0 ? '0' : `${activeBrowseIndex + 1}/${sortedBooks.length}`}
                  </div>
                </div>
              )}

              <button
                onClick={() => {
                  audioManager.playButtonHum();
                  setIsBrowseMode(!isBrowseMode);
                  if (isDropdownOpen) setIsDropdownOpen(false);
                }}
                title={isBrowseMode ? 'Exit Perspective Browse' : 'Enter Perspective Browse'}
                style={{
                  ...glossyRoundBtnStyle,
                  background: isBrowseMode ? 'rgba(54, 48, 42, 0.95)' : uiPillBg,
                  border: isBrowseMode ? '1.5px solid rgba(255, 255, 255, 0.85)' : uiPillBorder,
                  boxShadow: isBrowseMode
                    ? '0 0 20px rgba(255, 255, 255, 0.4), inset 0 2px 6px rgba(0, 0, 0, 0.4)'
                    : uiPillShadow,
                  transform: isBrowseMode ? 'scale(0.95)' : 'scale(1.0)'
                }}
              >
                <div
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: '50%',
                    border: isBrowseMode ? '2px solid #ffffff' : '1.5px solid rgba(255, 255, 255, 0.5)',
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                    transition: 'all 0.2s ease'
                  }}
                >
                  <div
                    style={{
                      width: 12,
                      height: 12,
                      borderRadius: '50%',
                      background: isBrowseMode ? '#ffffff' : 'rgba(255, 255, 255, 0.68)',
                      boxShadow: isBrowseMode ? '0 0 8px #ffffff' : 'none',
                      transition: 'all 0.2s ease'
                    }}
                  />
                </div>
              </button>
            </div>
          )}

          {/* SYMMETRICAL SPOTLIGHT CONTROLS:
              Far Bottom-Left: Flip Cover Arrow (symmetrical to ⋯ on Far Bottom-Right!)
              Centered Trio: Glossy Timer Icon · Info ('i') · Exit ('✕')
              Far Bottom-Right: Side Popup Action Menu Button ('⋯') */}
          {activeBook && !isBookOpen && !isDeletingBook && !isTableActive && !isEditingOrAdding && (
            <>
              {/* Far Bottom-Left: Flip Book Cover Arrow */}
              <button
                onClick={() => {
                  audioManager.playDeepSoftWhoosh();
                  setIsFlipped(!isFlipped);
                }}
                title="Flip Cover"
                style={{
                  ...glossyRoundBtnStyle,
                  width: 52,
                  height: 52,
                  position: 'absolute',
                  bottom: isMobile ? mobileBottomInset(17) : 33,
                  left: isMobile ? 16 : 34,
                  background: isFlipped ? 'rgba(54, 48, 42, 0.95)' : uiPillBg,
                  border: isFlipped
                    ? '1.5px solid rgba(255, 255, 255, 0.85)'
                    : uiPillBorder,
                  zIndex: 82
                }}
              >
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 12a9 9 0 1 1-2.636-6.364M21 3v6h-6" />
                </svg>
              </button>

              {/* Centered 3 Glossy Round Buttons: [ Timer · i · ✕ ] */}
              <div
                style={{
                  position: 'absolute',
                  bottom: isMobile ? mobileBottomInset(16) : 32,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: isMobile ? 16 : 22,
                  zIndex: 80
                }}
              >
                {/* 1. Glossy Reading Timer / Stopwatch Button */}
                <button
                  onClick={() => handleLaunchReadingTable(activeBook, true)}
                  title="Read at Table (Timer / Stopwatch)"
                  style={{
                    ...glossyRoundBtnStyle,
                    width: 54,
                    height: 54
                  }}
                >
                  <svg
                    width="23"
                    height="23"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.05"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="10" y1="2" x2="14" y2="2" />
                    <line x1="12" y1="2" x2="12" y2="5" />
                    <line x1="18.4" y1="6.6" x2="20" y2="5" />
                    <circle cx="12" cy="13.5" r="8" />
                    <polyline points="12 9.5 12 13.5 14.8 15.2" />
                  </svg>
                </button>

                {/* 2. Center Info ('i') Button */}
                <button
                  onClick={() => {
                    audioManager.playButtonHum();
                    setIsActionMenuOpen(false);
                    setShowDetailsSheet(!showDetailsSheet);
                  }}
                  title="Book Info"
                  style={{
                    ...glossyRoundBtnStyle,
                    width: 54,
                    height: 54,
                    background: showDetailsSheet ? 'rgba(54, 48, 42, 0.95)' : uiPillBg,
                    border: showDetailsSheet
                      ? '1.5px solid rgba(255, 255, 255, 0.85)'
                      : uiPillBorder,
                    boxShadow: showDetailsSheet
                      ? '0 0 20px rgba(255, 255, 255, 0.35), inset 0 1px 1px rgba(255, 255, 255, 0.8)'
                      : uiPillShadow,
                    fontSize: 21,
                    fontStyle: 'italic',
                    fontWeight: 700
                  }}
                >
                  i
                </button>

                {/* 3. Exit Spotlight */}
                <button
                  onClick={() => {
                    audioManager.playThump();
                    setSelectedId(null);
                    setIsFlipped(false);
                    setIsBookOpen(false);
                    setShowDetailsSheet(false);
                    setIsActionMenuOpen(false);
                  }}
                  title="Return to Shelf"
                  style={{
                    ...glossyRoundBtnStyle,
                    width: 54,
                    height: 54,
                    background: isLight ? 'rgba(70, 24, 24, 0.88)' : 'rgba(239, 68, 68, 0.18)',
                    border: '1px solid rgba(248, 113, 113, 0.45)',
                    color: '#fca5a5',
                    fontSize: 20,
                    fontWeight: 700
                  }}
                >
                  ✕
                </button>
              </div>

              {/* Side Popup Action Button (Open/Add Page, Progress, Edit Book, Change Position, Delete Book) */}
              <button
                onClick={() => {
                  audioManager.playButtonHum();
                  setIsActionMenuOpen(!isActionMenuOpen);
                }}
                title="Book Actions"
                style={{
                  ...glossyRoundBtnStyle,
                  width: 52,
                  height: 52,
                  position: 'absolute',
                  bottom: isMobile ? mobileBottomInset(17) : 33,
                  right: isMobile ? 16 : 34,
                  background: isActionMenuOpen ? 'rgba(54, 48, 42, 0.95)' : uiPillBg,
                  border: isActionMenuOpen
                    ? '1.5px solid rgba(255, 255, 255, 0.85)'
                    : uiPillBorder,
                  zIndex: 82
                }}
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                  <circle cx="5" cy="12" r="2" />
                  <circle cx="12" cy="12" r="2" />
                  <circle cx="19" cy="12" r="2" />
                </svg>
              </button>

              {/* Side Action Popup Menu */}
              {isActionMenuOpen && (
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  style={{
                    position: 'absolute',
                    bottom: isMobile ? mobileBottomInset(78) : 96,
                    right: isMobile ? 16 : 34,
                    width: 228,
                    background: 'rgba(22, 19, 17, 0.96)',
                    backdropFilter: 'blur(32px) saturate(210%)',
                    WebkitBackdropFilter: 'blur(32px) saturate(210%)',
                    border: uiPillBorder,
                    borderRadius: 20,
                    padding: 8,
                    boxShadow: '0 24px 52px rgba(0, 0, 0, 0.82), inset 0 1px 0 rgba(255, 248, 240, 0.16)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                    zIndex: 86
                  }}
                >
                  <button
                    onClick={() => {
                      audioManager.playPageTurn();
                      setIsActionMenuOpen(false);
                      setShowDetailsSheet(false);
                      setIsBookOpen(true);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 11,
                      padding: '8px 11px',
                      borderRadius: 13,
                      border: 'none',
                      background: 'rgba(132, 169, 140, 0.16)',
                      color: '#e6f2e8',
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: 'pointer',
                      textAlign: 'left'
                    }}
                  >
                    <span
                      style={{
                        width: 29,
                        height: 29,
                        borderRadius: '50%',
                        flexShrink: 0,
                        background: 'rgba(132, 169, 140, 0.24)',
                        border: '1px solid rgba(176, 214, 184, 0.44)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 14,
                        lineHeight: 1
                      }}
                    >
                      📖
                    </span>
                    <span>Open / Add Page</span>
                  </button>

                  <button
                    onClick={() => {
                      audioManager.playButtonHum();
                      const targetId = activeBook.id;
                      setSelectedId(null);
                      setIsFlipped(false);
                      setIsBookOpen(false);
                      setShowDetailsSheet(false);
                      setIsActionMenuOpen(false);
                      setRoomInitialFocus({
                        subView: 'spectrum',
                        bookId: targetId,
                        nonce: Date.now()
                      });
                      setActiveTab('reading-room');
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 11,
                      padding: '8px 11px',
                      borderRadius: 13,
                      border: 'none',
                      background: 'rgba(217, 169, 98, 0.12)',
                      color: '#f5ead8',
                      fontSize: 13,
                      fontWeight: 500,
                      cursor: 'pointer',
                      textAlign: 'left'
                    }}
                  >
                    <span
                      style={{
                        width: 29,
                        height: 29,
                        borderRadius: '50%',
                        flexShrink: 0,
                        background: 'rgba(217, 169, 98, 0.20)',
                        border: '1px solid rgba(228, 190, 128, 0.42)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 13.5,
                        lineHeight: 1
                      }}
                    >
                      📊
                    </span>
                    <span>Progress</span>
                  </button>

                  <button
                    onClick={() => {
                      audioManager.playButtonHum();
                      setIsActionMenuOpen(false);
                      setModalEditingBook(activeBook);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 11,
                      padding: '8px 11px',
                      borderRadius: 13,
                      border: 'none',
                      background: 'rgba(255, 248, 240, 0.05)',
                      color: '#f5f0e8',
                      fontSize: 13,
                      fontWeight: 500,
                      cursor: 'pointer',
                      textAlign: 'left'
                    }}
                  >
                    <span
                      style={{
                        width: 29,
                        height: 29,
                        borderRadius: '50%',
                        flexShrink: 0,
                        background: 'rgba(255, 248, 240, 0.09)',
                        border: '1px solid rgba(255, 248, 240, 0.24)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 13.5,
                        lineHeight: 1
                      }}
                    >
                      ✏️
                    </span>
                    <span>Edit Book</span>
                  </button>

                  <button
                    onClick={() => {
                      audioManager.playButtonHum();
                      const bToEdit = activeBook;
                      setSelectedId(null);
                      setIsFlipped(false);
                      setIsBookOpen(false);
                      setShowDetailsSheet(false);
                      setIsActionMenuOpen(false);
                      startPlacingBook(bToEdit);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 11,
                      padding: '8px 11px',
                      borderRadius: 13,
                      border: 'none',
                      background: 'rgba(255, 248, 240, 0.05)',
                      color: '#f5f0e8',
                      fontSize: 13,
                      fontWeight: 500,
                      cursor: 'pointer',
                      textAlign: 'left'
                    }}
                  >
                    <span
                      style={{
                        width: 29,
                        height: 29,
                        borderRadius: '50%',
                        flexShrink: 0,
                        background: 'rgba(255, 248, 240, 0.09)',
                        border: '1px solid rgba(255, 248, 240, 0.24)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 13.5,
                        lineHeight: 1
                      }}
                    >
                      📍
                    </span>
                    <span>Change Position</span>
                  </button>

                  <button
                    onClick={() => handleDeleteBook(activeBook.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 11,
                      padding: '8px 11px',
                      borderRadius: 13,
                      border: 'none',
                      background: 'rgba(220, 60, 55, 0.14)',
                      color: '#f5b5b0',
                      fontSize: 13,
                      fontWeight: 500,
                      cursor: 'pointer',
                      textAlign: 'left'
                    }}
                  >
                    <span
                      style={{
                        width: 29,
                        height: 29,
                        borderRadius: '50%',
                        flexShrink: 0,
                        background: 'rgba(220, 60, 55, 0.22)',
                        border: '1px solid rgba(248, 128, 122, 0.42)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 13.5,
                        lineHeight: 1
                      }}
                    >
                      🗑️
                    </span>
                    <span>Delete Book</span>
                  </button>
                </div>
              )}
            </>
          )}

          {/* OPEN BOOK READER & PHOTO OCR SHEET */}
          {activeBook && isBookOpen && !isDeletingBook && !isEditingOrAdding && (
            <OpenBookStudio
              book={activeBook}
              entries={activeBookEntries}
              currentPageIndex={openPageIndex}
              onChangePageIndex={handleChangeOpenPageIndex}
              isLight={isLight}
              isMobile={isMobile}
              uiPillBorder={uiPillBorder}
              onCloseBook={() => setIsBookOpen(false)}
            />
          )}

          {/* BOOK INFO POPUP: Title, Author, Pages, ISBN, Rating, Current Reading Status, Description/Review & Top-Right Light-Pink Favorite Heart Circle */}
          {activeBook && !isBookOpen && showDetailsSheet && !isDeletingBook && !isEditingOrAdding && (() => {
            const isBookFav = Boolean(
              activeBook.isFavorite || activeBook.readingStatus === 'favorite'
            );
            const rawStatus =
              activeBook.readingStatus === 'favorite'
                ? 'reading'
                : activeBook.readingStatus || 'unread';
            const statusText =
              rawStatus === 'reading'
                ? 'Reading'
                : rawStatus === 'finished'
                ? 'Finished'
                : 'To Read';
            const cleanUserReview = (activeBook.personalNotes || '').trim();
            const cleanDescription =
              activeBook.review &&
              activeBook.review.trim() !== 'No publisher synopsis recorded.'
                ? activeBook.review.trim()
                : '';

            return (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  position: 'absolute',
                  left: isMobile ? 12 : 'auto',
                  right: isMobile ? 12 : 28,
                  top: isMobile ? 'auto' : '50%',
                  bottom: isMobile ? mobileBottomInset(82) : 'auto',
                  transform: isMobile ? 'none' : 'translateY(-50%)',
                  width: isMobile ? 'calc(100% - 24px)' : 342,
                  maxHeight: isMobile ? '33vh' : '70vh',
                  boxSizing: 'border-box',
                  display: 'flex',
                  flexDirection: 'column',
                  background: 'rgba(22, 19, 17, 0.92)',
                  backdropFilter: 'blur(32px)',
                  border: uiPillBorder,
                  borderRadius: 22,
                  padding: isMobile ? '14px 16px' : '18px 20px',
                  color: '#f5f0e8',
                  boxShadow: '0 24px 56px rgba(0, 0, 0, 0.78)',
                  zIndex: 75
                }}
              >
                {/* Header: Book Title & Author + Top-Right Light-Pink Favorite Heart Circle */}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 10,
                    marginBottom: 8
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 16,
                        fontWeight: 700,
                        color: '#f5f0e8',
                        lineHeight: 1.26
                      }}
                    >
                      {activeBook.title}
                    </div>
                    <div style={{ fontSize: 12.5, color: '#b5aba0', marginTop: 2 }}>
                      {activeBook.author}
                    </div>
                  </div>

                  {/* Top-Right Little Heart Circle -> Turns Light Pink when Favorite! */}
                  <button
                    onClick={() => {
                      if (activeBook.id !== undefined) {
                        audioManager.playButtonHum();
                        const nextFav = !isBookFav;
                        const cleanSt: ReadingStatus =
                          activeBook.readingStatus === 'favorite'
                            ? 'reading'
                            : activeBook.readingStatus || 'unread';
                        db.books.update(activeBook.id, {
                          isFavorite: nextFav,
                          readingStatus: cleanSt
                        });
                      }
                    }}
                    title={isBookFav ? 'Remove from Favorites' : 'Mark as Favorite'}
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: '50%',
                      flexShrink: 0,
                      border: isBookFav
                        ? '1px solid #ffe0e9'
                        : '1px solid rgba(255, 248, 240, 0.22)',
                      background: isBookFav ? '#f7b8c9' : 'rgba(255, 248, 240, 0.08)',
                      color: isBookFav ? '#701830' : '#cfc6bc',
                      boxShadow: isBookFav
                        ? '0 0 14px rgba(247, 184, 201, 0.48)'
                        : 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      padding: 0,
                      transition: 'all 0.2s ease'
                    }}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill={isBookFav ? 'currentColor' : 'none'}
                      stroke="currentColor"
                      strokeWidth="2.1"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                    </svg>
                  </button>
                </div>

                {/* Rating Stars + Current Reading Setting + Pages + ISBN Info Pills */}
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 7,
                    marginBottom: 10,
                    paddingBottom: 9,
                    borderBottom: '1px solid rgba(255, 248, 240, 0.10)'
                  }}
                >
                  <div style={{ display: 'flex', gap: 3, cursor: 'pointer', fontSize: 14.5, marginRight: 2 }}>
                    {[1, 2, 3, 4, 5].map((s) => (
                      <span
                        key={s}
                        onClick={() => {
                          if (activeBook.id) {
                            audioManager.playButtonHum();
                            db.books.update(activeBook.id, { rating: s });
                          }
                        }}
                        style={{ color: s <= activeBook.rating ? '#d9a962' : '#4a433d' }}
                      >
                        ★
                      </span>
                    ))}
                  </div>

                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      padding: '2.5px 9px',
                      borderRadius: 999,
                      background:
                        rawStatus === 'reading'
                          ? 'rgba(132, 169, 140, 0.22)'
                          : rawStatus === 'finished'
                          ? 'rgba(217, 169, 98, 0.18)'
                          : 'rgba(255, 248, 240, 0.08)',
                      border: '1px solid rgba(255, 248, 240, 0.14)',
                      color:
                        rawStatus === 'reading'
                          ? '#d0e6d5'
                          : rawStatus === 'finished'
                          ? '#eed2a2'
                          : '#cfc6bc'
                    }}
                  >
                    {statusText}
                  </span>

                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 500,
                      padding: '2.5px 8px',
                      borderRadius: 999,
                      background: 'rgba(255, 248, 240, 0.06)',
                      border: '1px solid rgba(255, 248, 240, 0.10)',
                      color: '#bfb6ab'
                    }}
                  >
                    {activeBook.pageCount || 300} p
                  </span>

                  {activeBook.isbn && (
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 500,
                        padding: '2.5px 8px',
                        borderRadius: 999,
                        background: 'rgba(255, 248, 240, 0.06)',
                        border: '1px solid rgba(255, 248, 240, 0.10)',
                        color: '#9e958a'
                      }}
                    >
                      ISBN {activeBook.isbn}
                    </span>
                  )}
                </div>

                {/* Scrollable Review & Description */}
                <div
                  className="seamless-glass-scroll"
                  style={{
                    overflowY: 'auto',
                    flex: 1,
                    paddingRight: 4,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8
                  }}
                >
                  {cleanUserReview && (
                    <div>
                      {cleanDescription && (
                        <div
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            letterSpacing: '0.04em',
                            textTransform: 'uppercase',
                            color: '#b8ae9f',
                            marginBottom: 3
                          }}
                        >
                          Review
                        </div>
                      )}
                      <p style={{ margin: 0, color: '#ece5dc', lineHeight: 1.5, fontSize: 12.5 }}>
                        {cleanUserReview}
                      </p>
                    </div>
                  )}

                  {cleanDescription && (
                    <div>
                      {cleanUserReview && (
                        <div
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            letterSpacing: '0.04em',
                            textTransform: 'uppercase',
                            color: '#9e9488',
                            marginBottom: 3,
                            marginTop: 2
                          }}
                        >
                          Description
                        </div>
                      )}
                      <p style={{ margin: 0, color: '#cfc7bd', lineHeight: 1.5, fontSize: 12.5 }}>
                        {cleanDescription}
                      </p>
                    </div>
                  )}

                  {!cleanUserReview && !cleanDescription && (
                    <p
                      style={{
                        margin: 0,
                        color: '#8c8379',
                        lineHeight: 1.5,
                        fontSize: 12,
                        fontStyle: 'italic'
                      }}
                    >
                      No review or description yet.
                    </p>
                  )}
                </div>
              </div>
            );
          })()}
        </>
      )}

      {/* 3D READING TABLE OVERLAYS: Minimalist Choice Return Button & Circular Floating Timer / Chronometer */}
      {activeTab === 'shelf' && tableStage === 'choosing-mode' && tableSession && (
        <button
          onClick={() => {
            audioManager.playPageTurn();
            audioManager.playDeepSoftWhoosh();
            setTableStage('flying-to-shelf');
          }}
          title="Return Book to Shelf"
          style={{
            ...glossyRoundBtnStyle,
            position: 'absolute',
            bottom: isMobile ? mobileBottomInset(18) : 32,
            left: '50%',
            transform: 'translateX(-50%)',
            width: 46,
            height: 46,
            fontSize: 17,
            color: '#e8dfd5',
            background: isLight ? 'rgba(28, 24, 21, 0.72)' : 'rgba(20, 17, 15, 0.62)',
            border: '1px solid rgba(255, 248, 240, 0.20)',
            zIndex: 95
          }}
        >
          ✕
        </button>
      )}

      {activeTab === 'shelf' &&
        !isTableMinimized &&
        (tableStage === 'reading-active' || tableStage === 'confirm-stop') &&
        tableSession && (
          <>
            {/* MINIMIZE TO BACKGROUND BUTTON (Keep timer/stopwatch running while browsing Shelf & Reading Room!) */}
            {!(chronoMode === 'timer' && isPickingTimerDuration) && (
              <button
                onClick={() => {
                  audioManager.playButtonHum();
                  setIsTableMinimized(true);
                }}
                title="Keep running in background"
                style={{
                  ...glossyRoundBtnStyle,
                  position: 'absolute',
                  top: 'calc(env(safe-area-inset-top, 0px) + 14px)',
                  left: isMobile ? 16 : 28,
                  width: 40,
                  height: 40,
                  zIndex: 98
                }}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
            )}

            {/* TINY TOP-OF-SCENE PASSING TIME BUBBLE (When timer/stopwatch is minimized inside the cozy fireplace scene!) */}
            {isSceneChronoMinimized &&
              tableStage === 'reading-active' &&
              !(chronoMode === 'timer' && isPickingTimerDuration) && (
                <button
                  onClick={() => {
                    audioManager.playButtonHum();
                    setIsSceneChronoMinimized(false);
                  }}
                  title="Expand timer"
                  aria-label="Expand timer"
                  style={{
                    position: 'absolute',
                    top: 'calc(env(safe-area-inset-top, 0px) + 14px)',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    height: 30,
                    padding: '0 12px',
                    borderRadius: 999,
                    background: isLight
                      ? 'rgba(26, 21, 18, 0.76)'
                      : 'rgba(18, 14, 12, 0.72)',
                    backdropFilter: 'blur(22px) saturate(185%)',
                    WebkitBackdropFilter: 'blur(22px) saturate(185%)',
                    border: '1px solid rgba(255, 238, 212, 0.28)',
                    boxShadow:
                      '0 10px 26px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 248, 240, 0.16)',
                    color: '#faf5ec',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 7,
                    cursor: 'pointer',
                    zIndex: 99,
                    userSelect: 'none'
                  }}
                >
                  {chronoMode === 'timer' ? (
                    <svg width="13" height="13" viewBox="0 0 16 16" style={{ flexShrink: 0 }}>
                      <circle
                        cx="8"
                        cy="8"
                        r="5.8"
                        fill="none"
                        stroke="rgba(255, 248, 240, 0.22)"
                        strokeWidth="1.8"
                      />
                      <circle
                        cx="8"
                        cy="8"
                        r="5.8"
                        fill="none"
                        stroke="#f6cf92"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeDasharray={2 * Math.PI * 5.8}
                        strokeDashoffset={2 * Math.PI * 5.8 * (1 - timerRemainFraction)}
                        transform="rotate(-90 8 8)"
                      />
                    </svg>
                  ) : (
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: isChronoRunning ? '#f6bd72' : 'rgba(255, 248, 240, 0.38)',
                        boxShadow: isChronoRunning ? '0 0 8px rgba(246, 189, 114, 0.75)' : 'none',
                        flexShrink: 0
                      }}
                    />
                  )}
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      letterSpacing: '0.02em',
                      lineHeight: 1,
                      fontVariantNumeric: 'tabular-nums',
                      color: '#faf5ec'
                    }}
                  >
                    {formatChronometerDigits(displayChronoSeconds)}
                  </span>
                </button>
              )}

            {/* TOP FLOATING CIRCULAR TIMER / CHRONOMETER (Hidden cleanly when minimized to the tiny top bubble!) */}
            {!(
              isSceneChronoMinimized &&
              tableStage === 'reading-active' &&
              !(chronoMode === 'timer' && isPickingTimerDuration)
            ) && (
            <div
              style={{
                position: 'absolute',
                top: isMobile ? 'calc(env(safe-area-inset-top, 0px) + 42px)' : '8.5%',
                left: '50%',
                transform: 'translateX(-50%)',
                width: dialSize,
                height: dialSize,
                borderRadius: '50%',
                background: isLight ? 'rgba(26, 22, 19, 0.70)' : 'rgba(18, 15, 13, 0.56)',
                backdropFilter: 'blur(26px) saturate(180%)',
                WebkitBackdropFilter: 'blur(26px) saturate(180%)',
                boxShadow: isLight
                  ? '0 22px 48px rgba(34, 25, 16, 0.26), inset 0 1px 0 rgba(255, 248, 240, 0.16)'
                  : '0 24px 54px rgba(0, 0, 0, 0.52), inset 0 1px 0 rgba(255, 248, 240, 0.14)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 95,
                userSelect: 'none'
              }}
            >
              <svg
                width={dialSize}
                height={dialSize}
                viewBox={`0 0 ${dialSize} ${dialSize}`}
                style={{
                  position: 'absolute',
                  inset: 0,
                  pointerEvents: 'none'
                }}
              >
                <circle
                  cx={dialSize / 2}
                  cy={dialSize / 2}
                  r={dialRadius}
                  fill="none"
                  stroke={
                    chronoMode === 'timer'
                      ? 'rgba(255, 248, 240, 0.13)'
                      : 'rgba(255, 248, 240, 0.26)'
                  }
                  strokeWidth={chronoMode === 'timer' ? dialStroke : 1.75}
                />

                {chronoMode === 'timer' && (
                  <circle
                    cx={dialSize / 2}
                    cy={dialSize / 2}
                    r={dialRadius}
                    fill="none"
                    stroke="#f7f1e6"
                    strokeWidth={dialStroke}
                    strokeLinecap="round"
                    strokeDasharray={dialCircumference}
                    strokeDashoffset={
                      dialCircumference * (1 - (isPickingTimerDuration ? 1 : timerRemainFraction))
                    }
                    transform={`rotate(-90 ${dialSize / 2} ${dialSize / 2})`}
                  />
                )}
              </svg>

              {isMobile ? (
                /* PHONE VIEW: In-scene minimize button directly above the clean time readout inside the circle */
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    marginTop:
                      tableStage === 'reading-active' &&
                      !(chronoMode === 'timer' && isPickingTimerDuration)
                        ? -8
                        : 0
                  }}
                >
                  {tableStage === 'reading-active' &&
                    !(chronoMode === 'timer' && isPickingTimerDuration) && (
                      <button
                        onClick={() => {
                          audioManager.playButtonHum();
                          setIsSceneChronoMinimized(true);
                        }}
                        title="Minimize timer in scene"
                        aria-label="Minimize timer in scene"
                        style={{
                          height: 22,
                          padding: '0 9px',
                          borderRadius: 999,
                          border: '1px solid rgba(255, 248, 240, 0.22)',
                          background: 'rgba(255, 248, 240, 0.09)',
                          color: '#e8dfd3',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer'
                        }}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.3"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="17 14 12 9 7 14" />
                        </svg>
                      </button>
                    )}

                  <div
                    style={{
                      fontSize: hasChronoHours ? 28 : 35,
                      fontWeight: 500,
                      letterSpacing: '0.01em',
                      lineHeight: 1,
                      color: '#faf5ec',
                      fontVariantNumeric: 'tabular-nums',
                      textAlign: 'center',
                      padding: '0 10px'
                    }}
                  >
                    {formatChronometerDigits(activeDisplaySeconds)}
                  </div>
                </div>
              ) : tableStage === 'reading-active' ? (
                chronoMode === 'timer' && isPickingTimerDuration ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 11,
                      padding: '4px 14px'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <button
                        onClick={() => {
                          audioManager.playButtonHum();
                          setTimerGoalSeconds((cur) => {
                            const curMin = Math.round(cur / 60);
                            const step = curMin <= 10 ? 1 : 5;
                            return Math.max(60, (curMin - step) * 60);
                          });
                        }}
                        title="Decrease Time"
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: '50%',
                          border: '1px solid rgba(255, 248, 240, 0.24)',
                          background: 'rgba(255, 248, 240, 0.08)',
                          color: '#faf5ec',
                          fontSize: 16,
                          fontWeight: 500,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          padding: 0,
                          flexShrink: 0
                        }}
                      >
                        −
                      </button>

                      <div
                        style={{
                          fontSize: hasChronoHours ? 25 : 34,
                          fontWeight: 500,
                          letterSpacing: '0.01em',
                          lineHeight: 1,
                          color: '#faf5ec',
                          fontVariantNumeric: 'tabular-nums',
                          minWidth: hasChronoHours ? 104 : 92,
                          textAlign: 'center'
                        }}
                      >
                        {formatChronometerDigits(timerGoalSeconds)}
                      </div>

                      <button
                        onClick={() => {
                          audioManager.playButtonHum();
                          setTimerGoalSeconds((cur) => {
                            const curMin = Math.round(cur / 60);
                            const step = curMin < 10 ? 1 : 5;
                            return Math.min(180 * 60, (curMin + step) * 60);
                          });
                        }}
                        title="Increase Time"
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: '50%',
                          border: '1px solid rgba(255, 248, 240, 0.24)',
                          background: 'rgba(255, 248, 240, 0.08)',
                          color: '#faf5ec',
                          fontSize: 16,
                          fontWeight: 500,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          padding: 0,
                          flexShrink: 0
                        }}
                      >
                        +
                      </button>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {[10, 25, 45, 60].map((mins) => {
                        const isChosen = Math.round(timerGoalSeconds / 60) === mins;
                        return (
                          <button
                            key={mins}
                            onClick={() => {
                              audioManager.playButtonHum();
                              setTimerGoalSeconds(mins * 60);
                            }}
                            style={{
                              height: 25,
                              padding: '0 8px',
                              borderRadius: 999,
                              border: isChosen
                                ? '1px solid rgba(255, 248, 240, 0.72)'
                                : '1px solid rgba(255, 248, 240, 0.16)',
                              background: isChosen ? '#faf5ec' : 'rgba(255, 248, 240, 0.06)',
                              color: isChosen ? '#181411' : '#cfc6ba',
                              fontSize: 11,
                              fontWeight: 600,
                              cursor: 'pointer'
                            }}
                          >
                            {mins}m
                          </button>
                        );
                      })}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 2 }}>
                      <button
                        onClick={() => {
                          audioManager.playPageTurn();
                          audioManager.playDeepSoftWhoosh();
                          setIsPickingTimerDuration(false);
                          setTableStage('flying-to-shelf');
                        }}
                        title="Return Book to Shelf"
                        style={{
                          width: 36,
                          height: 36,
                          borderRadius: '50%',
                          border: '1px solid rgba(255, 248, 240, 0.22)',
                          background: 'rgba(255, 248, 240, 0.08)',
                          color: '#e5ddd3',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          padding: 0
                        }}
                      >
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                        >
                          <line x1="18" y1="6" x2="6" y2="18" />
                          <line x1="6" y1="6" x2="18" y2="18" />
                        </svg>
                      </button>

                      <button
                        onClick={() => {
                          audioManager.playButtonHum();
                          liveReadingActivity.unlockFromUserGesture(
                            notifPrefs.liveActivityEnabled !== false
                          );
                          elapsedSecondsRef.current = 0;
                          setElapsedSeconds(0);
                          setTimerAlarmTriggered(false);
                          setIsPickingTimerDuration(false);
                          setIsChronoRunning(true);
                        }}
                        title="Start Timer"
                        style={{
                          width: 40,
                          height: 40,
                          borderRadius: '50%',
                          border: '1px solid rgba(255, 248, 240, 0.5)',
                          background: '#faf5ec',
                          color: '#181411',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          padding: 0
                        }}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                          <path d="M8 5.5v13l11-6.5-11-6.5z" />
                        </svg>
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <button
                      onClick={() => {
                        audioManager.playButtonHum();
                        setIsSceneChronoMinimized(true);
                      }}
                      title="Minimize timer in scene"
                      aria-label="Minimize timer in scene"
                      style={{
                        height: 23,
                        padding: '0 10px',
                        borderRadius: 999,
                        border: '1px solid rgba(255, 248, 240, 0.22)',
                        background: 'rgba(255, 248, 240, 0.09)',
                        color: '#e8dfd3',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        marginBottom: 7
                      }}
                    >
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="17 14 12 9 7 14" />
                      </svg>
                    </button>

                    <div
                      style={{
                        fontSize: hasChronoHours ? 32 : 42,
                        fontWeight: 500,
                        letterSpacing: '0.01em',
                        lineHeight: 1,
                        color: '#faf5ec',
                        fontVariantNumeric: 'tabular-nums',
                        marginBottom: 13
                      }}
                    >
                      {formatChronometerDigits(displayChronoSeconds)}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      <button
                        onClick={() => {
                          audioManager.playButtonHum();
                          if (!isChronoRunning) {
                            liveReadingActivity.unlockFromUserGesture(
                              notifPrefs.liveActivityEnabled !== false
                            );
                          }
                          setIsChronoRunning((r) => !r);
                        }}
                        title={isChronoRunning ? 'Pause' : 'Resume'}
                        style={{
                          width: 38,
                          height: 38,
                          borderRadius: '50%',
                          border: '1px solid rgba(255, 248, 240, 0.24)',
                          background: isChronoRunning
                            ? 'rgba(255, 248, 240, 0.09)'
                            : 'rgba(255, 248, 240, 0.22)',
                          color: '#faf5ec',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          padding: 0,
                          transition: 'all 0.18s ease'
                        }}
                      >
                        {isChronoRunning ? (
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                            <rect x="6" y="5" width="4" height="14" rx="1.2" />
                            <rect x="14" y="5" width="4" height="14" rx="1.2" />
                          </svg>
                        ) : (
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M7 5.5v13l11-6.5-11-6.5z" />
                          </svg>
                        )}
                      </button>

                      {chronoMode === 'timer' && !isChronoRunning && (
                        <button
                          onClick={() => {
                            audioManager.playButtonHum();
                            setIsPickingTimerDuration(true);
                          }}
                          title="Change Reading Duration"
                          style={{
                            width: 38,
                            height: 38,
                            borderRadius: '50%',
                            border: '1px solid rgba(255, 248, 240, 0.24)',
                            background: 'rgba(255, 248, 240, 0.09)',
                            color: '#faf5ec',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                            padding: 0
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
                            <circle cx="12" cy="12" r="9" />
                            <polyline points="12 7 12 12 15 14" />
                          </svg>
                        </button>
                      )}

                      <button
                        onClick={() => {
                          audioManager.playButtonHum();
                          setIsChronoRunning(false);
                          setTimerAlarmTriggered(false);
                          setTableStage('confirm-stop');
                        }}
                        title="Stop"
                        style={{
                          width: 38,
                          height: 38,
                          borderRadius: '50%',
                          border: '1px solid rgba(255, 248, 240, 0.24)',
                          background: 'rgba(255, 248, 240, 0.09)',
                          color: '#faf5ec',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          padding: 0,
                          transition: 'all 0.18s ease'
                        }}
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                          <rect x="5" y="5" width="14" height="14" rx="2.4" />
                        </svg>
                      </button>
                    </div>
                  </>
                )
              ) : (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    padding: '0 18px',
                    textAlign: 'center',
                    gap: 11
                  }}
                >
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: '#faf5ec',
                      lineHeight: 1.3
                    }}
                  >
                    {timerAlarmTriggered && chronoMode === 'timer'
                      ? '🔔 Time is up!'
                      : 'Stopped reading?'}
                  </div>

                  {timerAlarmTriggered && chronoMode === 'timer' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <button
                        onClick={() => handleExtendReadingTimer(5)}
                        style={{
                          padding: '5px 10px',
                          borderRadius: 999,
                          border: '1px solid rgba(255, 248, 240, 0.26)',
                          background: 'rgba(255, 248, 240, 0.11)',
                          color: '#faf5ec',
                          fontSize: 11.5,
                          fontWeight: 600,
                          cursor: 'pointer'
                        }}
                      >
                        +5m
                      </button>
                      <button
                        onClick={() => handleExtendReadingTimer(10)}
                        style={{
                          padding: '5px 10px',
                          borderRadius: 999,
                          border: '1px solid rgba(255, 248, 240, 0.26)',
                          background: 'rgba(255, 248, 240, 0.11)',
                          color: '#faf5ec',
                          fontSize: 11.5,
                          fontWeight: 600,
                          cursor: 'pointer'
                        }}
                      >
                        +10m
                      </button>
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    {!(timerAlarmTriggered && chronoMode === 'timer') && (
                      <button
                        onClick={() => {
                          audioManager.playButtonHum();
                          setTableStage('reading-active');
                          setIsChronoRunning(true);
                        }}
                        title="Keep Reading"
                        style={{
                          width: 40,
                          height: 40,
                          borderRadius: '50%',
                          border: '1px solid rgba(255, 248, 240, 0.24)',
                          background: 'rgba(255, 248, 240, 0.08)',
                          color: '#e5ddd3',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          padding: 0
                        }}
                      >
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <line x1="18" y1="6" x2="6" y2="18" />
                          <line x1="6" y1="6" x2="18" y2="18" />
                        </svg>
                      </button>
                    )}

                    <button
                      onClick={handleConfirmFinishReading}
                      title="Save & Return Book"
                      style={{
                        height: 38,
                        padding:
                          timerAlarmTriggered && chronoMode === 'timer' ? '0 15px' : 0,
                        width:
                          timerAlarmTriggered && chronoMode === 'timer' ? 'auto' : 40,
                        borderRadius: 999,
                        border: '1px solid rgba(255, 248, 240, 0.45)',
                        background: '#faf5ec',
                        color: '#181411',
                        fontSize: 12,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                        cursor: 'pointer'
                      }}
                    >
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      {timerAlarmTriggered && chronoMode === 'timer' && <span>Finish</span>}
                    </button>
                  </div>
                </div>
              )}
            </div>
            )}

            {/* PHONE ERGONOMIC BOTTOM CONTROLS (Interactive buttons positioned cleanly below the open book!) */}
            {isMobile &&
              !(
                isSceneChronoMinimized &&
                tableStage === 'reading-active' &&
                !(chronoMode === 'timer' && isPickingTimerDuration)
              ) && (
              <div
                style={{
                  position: 'absolute',
                  bottom: mobileBottomInset(18),
                  left: '50%',
                  transform: 'translateX(-50%)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 12,
                  zIndex: 96,
                  width: 'calc(100% - 28px)',
                  maxWidth: 360,
                  userSelect: 'none'
                }}
              >
                {tableStage === 'reading-active' ? (
                  chronoMode === 'timer' && isPickingTimerDuration ? (
                    <>
                      {/* Duration Preset & Step Pill Bar Below Book */}
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '6px 8px',
                          borderRadius: 999,
                          background: uiPillBg,
                          backdropFilter: 'blur(28px) saturate(190%)',
                          WebkitBackdropFilter: 'blur(28px) saturate(190%)',
                          border: uiPillBorder,
                          boxShadow: uiPillShadow,
                          width: '100%',
                          boxSizing: 'border-box'
                        }}
                      >
                        <button
                          onClick={() => {
                            audioManager.playButtonHum();
                            setTimerGoalSeconds((cur) => {
                              const curMin = Math.round(cur / 60);
                              const step = curMin <= 10 ? 1 : 5;
                              return Math.max(60, (curMin - step) * 60);
                            });
                          }}
                          title="Decrease Time"
                          style={{
                            width: 36,
                            height: 36,
                            borderRadius: '50%',
                            border: '1px solid rgba(255, 248, 240, 0.22)',
                            background: 'rgba(255, 248, 240, 0.09)',
                            color: '#faf5ec',
                            fontSize: 19,
                            fontWeight: 500,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                            padding: 0,
                            flexShrink: 0
                          }}
                        >
                          −
                        </button>

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 5,
                            flex: 1
                          }}
                        >
                          {[10, 25, 45, 60].map((mins) => {
                            const isChosen = Math.round(timerGoalSeconds / 60) === mins;
                            return (
                              <button
                                key={mins}
                                onClick={() => {
                                  audioManager.playButtonHum();
                                  setTimerGoalSeconds(mins * 60);
                                }}
                                style={{
                                  height: 32,
                                  padding: '0 10px',
                                  borderRadius: 999,
                                  border: isChosen
                                    ? '1px solid rgba(255, 248, 240, 0.78)'
                                    : '1px solid rgba(255, 248, 240, 0.16)',
                                  background: isChosen ? '#faf5ec' : 'rgba(255, 248, 240, 0.06)',
                                  color: isChosen ? '#181411' : '#dcd3c7',
                                  fontSize: 12,
                                  fontWeight: 600,
                                  cursor: 'pointer'
                                }}
                              >
                                {mins}m
                              </button>
                            );
                          })}
                        </div>

                        <button
                          onClick={() => {
                            audioManager.playButtonHum();
                            setTimerGoalSeconds((cur) => {
                              const curMin = Math.round(cur / 60);
                              const step = curMin < 10 ? 1 : 5;
                              return Math.min(180 * 60, (curMin + step) * 60);
                            });
                          }}
                          title="Increase Time"
                          style={{
                            width: 36,
                            height: 36,
                            borderRadius: '50%',
                            border: '1px solid rgba(255, 248, 240, 0.22)',
                            background: 'rgba(255, 248, 240, 0.09)',
                            color: '#faf5ec',
                            fontSize: 19,
                            fontWeight: 500,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                            padding: 0,
                            flexShrink: 0
                          }}
                        >
                          +
                        </button>
                      </div>

                      {/* Primary Cancel & Play Buttons Below Book */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
                        <button
                          onClick={() => {
                            audioManager.playPageTurn();
                            audioManager.playDeepSoftWhoosh();
                            setIsPickingTimerDuration(false);
                            setTableStage('flying-to-shelf');
                          }}
                          title="Return Book to Shelf"
                          style={{
                            ...glossyRoundBtnStyle,
                            width: 50,
                            height: 50
                          }}
                        >
                          <svg
                            width="17"
                            height="17"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                          >
                            <line x1="18" y1="6" x2="6" y2="18" />
                            <line x1="6" y1="6" x2="18" y2="18" />
                          </svg>
                        </button>

                        <button
                          onClick={() => {
                            audioManager.playButtonHum();
                            liveReadingActivity.unlockFromUserGesture(
                              notifPrefs.liveActivityEnabled !== false
                            );
                            elapsedSecondsRef.current = 0;
                            setElapsedSeconds(0);
                            setTimerAlarmTriggered(false);
                            setIsPickingTimerDuration(false);
                            setIsChronoRunning(true);
                          }}
                          title="Start Timer"
                          style={{
                            ...glossyRoundBtnStyle,
                            width: 54,
                            height: 54,
                            background: '#faf5ec',
                            color: '#181411',
                            border: '1px solid rgba(255, 248, 240, 0.72)'
                          }}
                        >
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M8 5.5v13l11-6.5-11-6.5z" />
                          </svg>
                        </button>
                      </div>
                    </>
                  ) : (
                    /* Active / Paused Timer or Stopwatch Controls Below Book */
                    <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
                      <button
                        onClick={() => {
                          audioManager.playButtonHum();
                          if (!isChronoRunning) {
                            liveReadingActivity.unlockFromUserGesture(
                              notifPrefs.liveActivityEnabled !== false
                            );
                          }
                          setIsChronoRunning((r) => !r);
                        }}
                        title={isChronoRunning ? 'Pause' : 'Resume'}
                        style={{
                          ...glossyRoundBtnStyle,
                          width: 52,
                          height: 52,
                          background: isChronoRunning ? uiPillBg : '#faf5ec',
                          color: isChronoRunning ? '#faf5ec' : '#181411'
                        }}
                      >
                        {isChronoRunning ? (
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor">
                            <rect x="6" y="5" width="4" height="14" rx="1.2" />
                            <rect x="14" y="5" width="4" height="14" rx="1.2" />
                          </svg>
                        ) : (
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M8 5.5v13l11-6.5-11-6.5z" />
                          </svg>
                        )}
                      </button>

                      {chronoMode === 'timer' && !isChronoRunning && (
                        <button
                          onClick={() => {
                            audioManager.playButtonHum();
                            setIsPickingTimerDuration(true);
                          }}
                          title="Change Reading Duration"
                          style={{
                            ...glossyRoundBtnStyle,
                            width: 52,
                            height: 52
                          }}
                        >
                          <svg
                            width="19"
                            height="19"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.1"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <circle cx="12" cy="12" r="9" />
                            <polyline points="12 7 12 12 15 14" />
                          </svg>
                        </button>
                      )}

                      <button
                        onClick={() => {
                          audioManager.playButtonHum();
                          setIsChronoRunning(false);
                          setTimerAlarmTriggered(false);
                          setTableStage('confirm-stop');
                        }}
                        title="Stop Reading"
                        style={{
                          ...glossyRoundBtnStyle,
                          width: 52,
                          height: 52
                        }}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                          <rect x="5" y="5" width="14" height="14" rx="2.4" />
                        </svg>
                      </button>
                    </div>
                  )
                ) : (
                  /* Stop Confirmation / Timer 00:00 Alarm Prompt Below Book */
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '8px 10px 8px 16px',
                      borderRadius: 999,
                      background: uiPillBg,
                      backdropFilter: 'blur(30px) saturate(200%)',
                      WebkitBackdropFilter: 'blur(30px) saturate(200%)',
                      border: uiPillBorder,
                      boxShadow: uiPillShadow
                    }}
                  >
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: '#faf5ec',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {timerAlarmTriggered && chronoMode === 'timer'
                        ? '🔔 Time is up!'
                        : 'Stopped reading?'}
                    </span>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {timerAlarmTriggered && chronoMode === 'timer' ? (
                        <>
                          <button
                            onClick={() => handleExtendReadingTimer(5)}
                            title="Add 5 minutes"
                            style={{
                              height: 38,
                              padding: '0 11px',
                              borderRadius: 999,
                              border: '1px solid rgba(255, 248, 240, 0.24)',
                              background: 'rgba(255, 248, 240, 0.10)',
                              color: '#faf5ec',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer'
                            }}
                          >
                            +5m
                          </button>
                          <button
                            onClick={() => handleExtendReadingTimer(10)}
                            title="Add 10 minutes"
                            style={{
                              height: 38,
                              padding: '0 11px',
                              borderRadius: 999,
                              border: '1px solid rgba(255, 248, 240, 0.24)',
                              background: 'rgba(255, 248, 240, 0.10)',
                              color: '#faf5ec',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer'
                            }}
                          >
                            +10m
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => {
                            audioManager.playButtonHum();
                            setTableStage('reading-active');
                            setIsChronoRunning(true);
                          }}
                          title="Keep Reading"
                          style={{
                            width: 42,
                            height: 42,
                            borderRadius: '50%',
                            border: '1px solid rgba(255, 248, 240, 0.22)',
                            background: 'rgba(255, 248, 240, 0.09)',
                            color: '#e5ddd3',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                            padding: 0
                          }}
                        >
                          <svg
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                          >
                            <line x1="18" y1="6" x2="6" y2="18" />
                            <line x1="6" y1="6" x2="18" y2="18" />
                          </svg>
                        </button>
                      )}

                      <button
                        onClick={handleConfirmFinishReading}
                        title="Save & Return Book"
                        style={{
                          height: 40,
                          width:
                            timerAlarmTriggered && chronoMode === 'timer' ? 'auto' : 42,
                          padding:
                            timerAlarmTriggered && chronoMode === 'timer' ? '0 14px' : 0,
                          borderRadius: 999,
                          border: '1px solid rgba(255, 248, 240, 0.65)',
                          background: '#faf5ec',
                          color: '#181411',
                          fontSize: 12.5,
                          fontWeight: 700,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 5,
                          cursor: 'pointer'
                        }}
                      >
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                        {timerAlarmTriggered && chronoMode === 'timer' && <span>Finish</span>}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}

      {/* RESTORED GLOSSY TRANSPARENT MAIN-PAGE BOTTOM LEFT (MOON/SUN) & BOTTOM RIGHT (GEAR) BUTTONS */}
      {!isHoldingPlacingBook &&
        !isSelected &&
        !isPageModalExpanded &&
        !isDeletingBook &&
        !isTableActive && (
        <>
          <button
            onClick={() => {
              audioManager.playButtonHum();
              setTheme((prev) => {
                const nextTheme = prev === 'dark' ? 'light' : 'dark';
                audioManager.setTheme(nextTheme);
                return nextTheme;
              });
            }}
            title={isLight ? 'Switch to Dark Mode' : 'Switch to Light Mode'}
            style={{
              ...glossyRoundBtnStyle,
              position: 'absolute',
              bottom: isMobile ? mobileBottomInset(16) : 34,
              left: isMobile ? 16 : 32,
              zIndex: 55
            }}
          >
            {isLight ? (
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#ffffff"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" />
                <line x1="12" y1="21" x2="12" y2="23" />
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                <line x1="1" y1="12" x2="3" y2="12" />
                <line x1="21" y1="12" x2="23" y2="12" />
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
              </svg>
            ) : (
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#ffffff"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>

          {isSettingsOpen && (
            <div
              className="seamless-glass-scroll"
              onPointerDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                bottom: isMobile ? mobileBottomInset(76) : 94,
                right: isMobile ? 16 : 32,
                width: isMobile ? 'calc(100% - 32px)' : 296,
                maxWidth: 304,
                maxHeight: isMobile ? 'calc(var(--app-height, 100dvh) - 160px)' : '78vh',
                overflowY: 'auto',
                background: 'rgba(22, 19, 17, 0.95)',
                backdropFilter: 'blur(32px) saturate(210%)',
                border: uiPillBorder,
                borderRadius: 22,
                padding: '15px 17px',
                boxShadow: uiPillShadow,
                zIndex: 65,
                color: '#f5f0e8',
                display: 'flex',
                flexDirection: 'column',
                gap: 10
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>Settings</span>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 600,
                      color: '#a39a90',
                      background: 'rgba(255, 248, 240, 0.07)',
                      border: '1px solid rgba(255, 248, 240, 0.12)',
                      padding: '1px 6px',
                      borderRadius: 999
                    }}
                  >
                    {APP_BUILD_VERSION}
                  </span>
                </div>
                <button
                  onClick={() => {
                    setIsSettingsOpen(false);
                    setIsGraphicsExpanded(false);
                  }}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#a39a90',
                    cursor: 'pointer',
                    fontSize: 14
                  }}
                >
                  ✕
                </button>
              </div>

              <div
                style={{
                  background: isFestiveSkin
                    ? 'rgba(164, 58, 48, 0.12)'
                    : 'rgba(255, 248, 240, 0.04)',
                  border: isFestiveSkin
                    ? '1px solid rgba(223, 180, 106, 0.28)'
                    : '1px solid rgba(255, 248, 240, 0.10)',
                  borderRadius: 12,
                  padding: '9px 11px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 600 }}>🎄 Festive Skin</span>
                <button
                  onClick={() => {
                    audioManager.playButtonHum();
                    const next = !isFestiveSkin;
                    setIsFestiveSkin(next);
                    persistFestiveSkinEnabled(next);
                  }}
                  style={{
                    padding: '3px 9px',
                    borderRadius: 999,
                    border: '1px solid rgba(255, 248, 240, 0.18)',
                    background: isFestiveSkin ? 'rgba(132, 169, 140, 0.28)' : 'transparent',
                    color: isFestiveSkin ? '#cce3d1' : '#787067',
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  {isFestiveSkin ? 'ON' : 'OFF'}
                </button>
              </div>

              <div
                style={{
                  background: 'rgba(255, 248, 240, 0.04)',
                  border: '1px solid rgba(255, 248, 240, 0.10)',
                  borderRadius: 12,
                  padding: '9px 11px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}
              >
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>Book Tilt</div>
                  <div style={{ fontSize: 10.5, color: '#a39a90' }}>
                    Lean end book against holder
                  </div>
                </div>
                <button
                  onClick={() => {
                    audioManager.playButtonHum();
                    const next = !bookTiltEnabled;
                    setBookTiltEnabled(next);
                    if (next) {
                      setRelaxedRows({});
                    }
                    try {
                      localStorage.setItem('books_tilt_enabled', next ? '1' : '0');
                    } catch {
                      // ignore
                    }
                  }}
                  style={{
                    padding: '3px 9px',
                    borderRadius: 999,
                    border: '1px solid rgba(255, 248, 240, 0.18)',
                    background: bookTiltEnabled ? 'rgba(132, 169, 140, 0.25)' : 'transparent',
                    color: bookTiltEnabled ? '#cce3d1' : '#787067',
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  {bookTiltEnabled ? 'ON' : 'OFF'}
                </button>
              </div>

              {/* Expandable Adaptive Device Graphics Button */}
              <div
                style={{
                  background: 'rgba(255, 248, 240, 0.04)',
                  border: '1px solid rgba(255, 248, 240, 0.10)',
                  borderRadius: 12,
                  overflow: 'hidden'
                }}
              >
                <button
                  onClick={() => {
                    audioManager.playButtonHum();
                    setIsGraphicsExpanded((prev) => !prev);
                  }}
                  style={{
                    width: '100%',
                    background: 'transparent',
                    border: 'none',
                    padding: '10px 12px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    color: '#f5f0e8',
                    cursor: 'pointer',
                    textAlign: 'left'
                  }}
                >
                  <span style={{ fontSize: 12, fontWeight: 600 }}>⚡ Graphics</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        padding: '1px 7px',
                        borderRadius: 999,
                        background: 'rgba(255, 248, 240, 0.08)',
                        border: '1px solid rgba(255, 248, 240, 0.12)',
                        color: '#cfc6ba'
                      }}
                    >
                      {graphicsPref === 'auto'
                        ? `Auto (${effectiveQualityTier === 'high' ? 'High' : effectiveQualityTier === 'balanced' ? 'Med' : 'Fast'})`
                        : effectiveQualityTier === 'high'
                        ? 'High'
                        : effectiveQualityTier === 'balanced'
                        ? 'Med'
                        : 'Fast'}
                    </span>
                    <span
                      style={{
                        fontSize: 14,
                        color: '#a39a90',
                        lineHeight: 1,
                        display: 'inline-block',
                        transform: isGraphicsExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
                        transition: 'transform 0.18s ease'
                      }}
                    >
                      ›
                    </span>
                  </div>
                </button>

                {isGraphicsExpanded && (
                  <div
                    style={{
                      padding: '0 11px 10px',
                      display: 'grid',
                      gridTemplateColumns: 'repeat(4, 1fr)',
                      gap: 5
                    }}
                  >
                    {(
                      [
                        { id: 'auto', label: 'Auto' },
                        { id: 'low', label: 'Fast' },
                        { id: 'balanced', label: 'Med' },
                        { id: 'high', label: 'High' }
                      ] as Array<{ id: GraphicsPreference; label: string }>
                    ).map((opt) => {
                      const active = graphicsPref === opt.id;
                      return (
                        <button
                          key={opt.id}
                          onClick={() => {
                            audioManager.playButtonHum();
                            setGraphicsPref(opt.id);
                            saveGraphicsPreference(opt.id);
                            if (opt.id === 'auto') {
                              const detected = detectHardwareQualityTier();
                              setAutoQualityTier(detected);
                              setGlobalActiveQualityTier(detected);
                            } else {
                              setGlobalActiveQualityTier(opt.id);
                            }
                          }}
                          style={{
                            padding: '5px 0',
                            borderRadius: 8,
                            border: active
                              ? '1px solid rgba(132, 169, 140, 0.52)'
                              : '1px solid rgba(255, 248, 240, 0.14)',
                            background: active ? 'rgba(132, 169, 140, 0.25)' : 'transparent',
                            color: active ? '#dcf0e0' : '#a39a90',
                            fontSize: 10.5,
                            fontWeight: 600,
                            cursor: 'pointer'
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div
                style={{
                  background: 'rgba(255, 248, 240, 0.04)',
                  border: '1px solid rgba(255, 248, 240, 0.10)',
                  borderRadius: 12,
                  padding: '9px 11px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>Ambience</span>
                  <button
                    onClick={() => {
                      audioManager.playButtonHum();
                      const next = !bgMusicEnabled;
                      setBgMusicEnabled(next);
                      audioManager.setBgEnabled(next);
                    }}
                    style={{
                      padding: '3px 9px',
                      borderRadius: 999,
                      border: '1px solid rgba(255, 248, 240, 0.18)',
                      background: bgMusicEnabled ? 'rgba(132, 169, 140, 0.25)' : 'transparent',
                      color: bgMusicEnabled ? '#cce3d1' : '#787067',
                      fontSize: 10.5,
                      fontWeight: 600,
                      cursor: 'pointer'
                    }}
                  >
                    {bgMusicEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>
                <input
                  type="range"
                  className="browse-slider"
                  min="0"
                  max="1"
                  step="0.01"
                  disabled={!bgMusicEnabled}
                  value={bgMusicVolume}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    setBgMusicVolume(val);
                    audioManager.setBgVolume(val);
                  }}
                />
              </div>

              <div
                style={{
                  background: 'rgba(255, 248, 240, 0.04)',
                  border: '1px solid rgba(255, 248, 240, 0.10)',
                  borderRadius: 12,
                  padding: '9px 11px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>Effects</span>
                  <button
                    onClick={() => {
                      audioManager.playButtonHum();
                      const next = !sfxEnabled;
                      setSfxEnabled(next);
                      audioManager.setSfxEnabled(next);
                    }}
                    style={{
                      padding: '3px 9px',
                      borderRadius: 999,
                      border: '1px solid rgba(255, 248, 240, 0.18)',
                      background: sfxEnabled ? 'rgba(132, 169, 140, 0.25)' : 'transparent',
                      color: sfxEnabled ? '#cce3d1' : '#787067',
                      fontSize: 10.5,
                      fontWeight: 600,
                      cursor: 'pointer'
                    }}
                  >
                    {sfxEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>
                <input
                  type="range"
                  className="browse-slider"
                  min="0"
                  max="1"
                  step="0.01"
                  disabled={!sfxEnabled}
                  value={sfxVolume}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    setSfxVolume(val);
                    audioManager.setSfxVolume(val);
                  }}
                />
              </div>

              {/* Single Button -> Notifications Popup */}
              <button
                onClick={() => {
                  audioManager.playButtonHum();
                  setIsSettingsOpen(false);
                  setSettingsPopup('notifications');
                }}
                style={{
                  width: '100%',
                  background: 'rgba(255, 248, 240, 0.04)',
                  border: '1px solid rgba(255, 248, 240, 0.10)',
                  borderRadius: 12,
                  padding: '10px 12px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  color: '#f5f0e8',
                  cursor: 'pointer',
                  textAlign: 'left'
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 600 }}>🔔 Notifications</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {notifPrefs.streakReminderEnabled && (
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        padding: '1px 7px',
                        borderRadius: 999,
                        background: 'rgba(132, 169, 140, 0.24)',
                        color: '#cce3d1'
                      }}
                    >
                      Push ON
                    </span>
                  )}
                  <span style={{ fontSize: 15, color: '#a39a90', lineHeight: 1 }}>›</span>
                </div>
              </button>

              {/* Single Button -> Update / Backup / Restore Popup */}
              <button
                onClick={() => {
                  audioManager.playButtonHum();
                  setIsSettingsOpen(false);
                  setSettingsPopup('data-update');
                }}
                style={{
                  width: '100%',
                  background: 'rgba(255, 248, 240, 0.04)',
                  border: '1px solid rgba(255, 248, 240, 0.10)',
                  borderRadius: 12,
                  padding: '10px 12px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  color: '#f5f0e8',
                  cursor: 'pointer',
                  textAlign: 'left'
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 600 }}>🔄 Update &amp; Backup</span>
                <span style={{ fontSize: 15, color: '#a39a90', lineHeight: 1 }}>›</span>
              </button>
            </div>
          )}

          <button
            onClick={() => {
              audioManager.playButtonHum();
              setSettingsPopup(null);
              if (isSettingsOpen) setIsGraphicsExpanded(false);
              setIsSettingsOpen(!isSettingsOpen);
            }}
            title="Settings"
            style={{
              ...glossyRoundBtnStyle,
              position: 'absolute',
              bottom: isMobile ? mobileBottomInset(16) : 34,
              right: isMobile ? 16 : 32,
              background: isSettingsOpen ? 'rgba(54, 48, 42, 0.95)' : uiPillBg,
              border: isSettingsOpen ? '1.5px solid rgba(255, 255, 255, 0.85)' : uiPillBorder,
              boxShadow: isSettingsOpen
                ? '0 0 20px rgba(255, 255, 255, 0.35), inset 0 1px 1px rgba(255, 255, 255, 0.8)'
                : uiPillShadow,
              transform: isSettingsOpen ? 'scale(1.05)' : 'scale(1.0)',
              zIndex: 55
            }}
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#ffffff"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </>
      )}

      {/* 3D SCENE */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          ...(isIOSStandalone ? { height: `${windowHeight}px` } : { bottom: 0, height: '100%' }),
          width: '100%',
          zIndex: 1,
          visibility: activeTab === 'shelf' ? 'visible' : 'hidden',
          pointerEvents: activeTab === 'shelf' ? 'auto' : 'none'
        }}
      >
        <Canvas
          frameloop={activeTab === 'shelf' && !isDocHidden ? 'always' : 'never'}
          dpr={qualityProfile.initialDpr}
          camera={{ position: [0, 0.15, 9.94], fov: 45 }}
          shadows={qualityProfile.shadowsEnabled}
          gl={{
            powerPreference: 'high-performance',
            antialias: qualityProfile.antialias,
            stencil: false,
            depth: true,
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.18
          }}
          onPointerLeave={() => {
            setHoveredBookId(null);
            document.body.style.cursor = 'default';
          }}
          onPointerDown={(e) => {
            if (isActionMenuOpen) {
              setIsActionMenuOpen(false);
              return;
            }
            if (e.target === e.currentTarget && selectedId !== null && !isBookOpen) {
              audioManager.playThump();
              setSelectedId(null);
              setIsFlipped(false);
              setShowDetailsSheet(false);
            }
            if (isDropdownOpen) setIsDropdownOpen(false);
            if (isSettingsOpen) setIsSettingsOpen(false);
          }}
        >
          <AdaptivePerformanceGovernor
            preference={graphicsPref}
            profile={qualityProfile}
            isMobile={isMobile}
            isHeavyTransition={
              isSelected ||
              isDeletingBook ||
              isTableActive ||
              isBrowseMode ||
              isHoldingPlacingBook
            }
            onAutoDowngradeTier={handleAutoDowngradeTier}
          />

          <SceneThemeController
            theme={theme}
            themeProgressRef={themeProgressRef}
            shadowsEnabled={qualityProfile.shadowsEnabled}
            shadowActivityKey={`${books.length}:${totalShelves}:${isHoldingPlacingBook ? `${hoveredPlacement?.row ?? 0}-${hoveredPlacement?.slot ?? 0}` : '0'}:${bookTiltEnabled ? 't' : 'f'}:${isFestiveSkin ? 'xmas' : 'std'}:${lampMood}:${theme}`}
          />

          <CameraController
            isSelected={isSelected}
            isDeleting={isDeletingBook || isTableActive}
            isPickingPosition={isHoldingPlacingBook}
            isBrowseMode={isBrowseMode}
            isIdle={isIdle}
            books={books}
            bookShelfPositions={bookShelfPositions}
            totalShelves={totalShelves}
            browsedTargetPos={browsedTargetPos}
            isUserInteracting={isUserInteracting}
            isMobile={isMobile}
            isFestive={isFestiveSkin}
            controlsRef={controlsRef}
          />

          <NeutralLibraryLightingRig
            totalShelves={totalShelves}
            isSelected={isSelected}
            isMobile={isMobile}
            lampMood={lampMood}
            quality={qualityProfile}
            onToggleLampMood={handleToggleLampMood}
            themeProgressRef={themeProgressRef}
          />

          <DarkFocusCurtain
            active={isSelected}
            fastDismiss={isDeletingBook || isTableActive}
            softDim={true}
            quality={qualityProfile}
            themeProgressRef={themeProgressRef}
          />
          <group userData={{ isMainShelfGroup: true }}>
          <ArchitecturalBookcase
            shelfCount={totalShelves}
            quality={qualityProfile}
            themeProgressRef={themeProgressRef}
          />

          {isFestiveSkin && (
            <FestiveHolidaySkin
              totalShelves={totalShelves}
              quality={qualityProfile}
              themeProgressRef={themeProgressRef}
            />
          )}

          {!isHoldingPlacingBook &&
            shelfLayout.bookends.map((be) => (
              <ShelfBookend
                key={`bookend-${be.row}`}
                x={be.rightEdgeX}
                shelfRow={be.row}
                totalShelves={totalShelves}
                isRelaxedLean={bookTiltEnabled && (relaxedRows[be.row] ?? true)}
                isFestive={isFestiveSkin}
                interactive={!isSelected && !isTableActive}
                quality={qualityProfile}
                onToggleLean={handleToggleRowLean}
              />
            ))}

          {isHoldingPlacingBook && placementMode === 'glide' && editingBook && (
            <GlidedPlacementPlane
              totalShelves={totalShelves}
              books={books}
              editingBook={editingBook}
              isMobile={isMobile}
              hoveredPlacement={hoveredPlacement}
              onHoverSlot={setHoveredPlacement}
              onConfirmPlacement={handleConfirmPlacement}
              onStartDrag={() => setIsDraggingShelf(true)}
              onEndDrag={() => setIsDraggingShelf(false)}
            />
          )}

          {isHoldingPlacingBook && (
            <GhostBookPreview
              totalShelves={totalShelves}
              books={books}
              editingBook={editingBook}
              hoveredPlacement={hoveredPlacement}
            />
          )}

          {books
            .filter(
              (b) =>
                b.id !== activeDeleteRun?.book.id &&
                !(isTableActive && b.id === tableSession?.book.id)
            )
            .map((book) => {
              const pos = bookShelfPositions.get(book.id!) || { x: 0, row: 0, leanZ: 0 };
              const isThisSelected = selectedId === book.id;
              const isNeighbor =
                effectiveHoveredId !== null &&
                effectiveHoveredId !== undefined &&
                (pos.prevId === effectiveHoveredId || pos.nextId === effectiveHoveredId);

              return (
                <BookMesh
                  key={book.id}
                  book={book}
                  shelfX={pos.x}
                  shelfRow={pos.row}
                  leanAngleZ={pos.leanZ}
                  totalShelves={totalShelves}
                  isSelected={isThisSelected}
                  isFlipped={isThisSelected && isFlipped}
                  isBookOpen={isThisSelected && isBookOpen}
                  showDetailsSheet={isThisSelected && showDetailsSheet}
                  activeLeftEntry={isThisSelected ? openLeftEntry : undefined}
                  activeRightEntry={isThisSelected ? openRightEntry : undefined}
                  entryCount={(book.id !== undefined && entriesCountMap.get(book.id)) || 0}
                  pageTurnSignal={pageTurnSignal}
                  isDeleting={false}
                  isHighlighted={highlightedBookId === book.id}
                  isPlacing={editingBook?.id === book.id}
                  isHovered={effectiveHoveredId === book.id && !isDeletingBook && !isTableActive}
                  isNeighborHovered={isNeighbor && !isDeletingBook && !isTableActive}
                  isEditingOrAdding={isEditingOrAdding || isDeletingBook || isTableActive}
                  isBrowseMode={isBrowseMode}
                  isMobile={isMobile}
                  hasSelection={selectedId !== null}
                  keepShelfVisibleOnSelect={true}
                  shadowsEnabled={qualityProfile.shadowsEnabled}
                  livePosesRef={liveBookPosesRef}
                  placementMode={placementMode}
                  ghostNormPos={ghostNormPos}
                  pointerPos={pointerPos}
                  onHover={handleBookHover}
                  onUnhover={handleBookUnhover}
                  onSelect={handleBookSelect}
                  onTurnOpenPage={handleTurn3DOpenPage}
                />
              );
            })}
          </group>

          <TrashcanDeleteDirector
            activeRun={activeDeleteRun}
            totalShelves={totalShelves}
            isMobile={isMobile}
            neutralCamZ={adaptiveNeutralShelfCamZ}
            controlsRef={controlsRef}
            onRunFinished={handleFinishDeleteRun}
          />

          <ReadingTableDirector
            session={tableSession}
            stage={isTableMinimized ? 'idle' : tableStage}
            totalShelves={totalShelves}
            neutralCamZ={adaptiveNeutralShelfCamZ}
            isFestive={isFestiveSkin}
            quality={qualityProfile}
            themeProgressRef={themeProgressRef}
            controlsRef={controlsRef}
            onFlightToTableComplete={() => setTableStage('choosing-mode')}
            onSelectMode={handleChooseChronoMode}
            onFlightToShelfComplete={() => {
              setTableStage('idle');
              setTableSession(null);
            }}
          />

          {!isTableActive && (
            <OrbitControls
              ref={controlsRef}
              enabled={!selectedId && !isDeletingBook && !isHoldingPlacingBook && !isIdle}
              maxPolarAngle={Math.PI / 2 - 0.03}
              minDistance={3.5}
              maxDistance={48}
              onStart={() => {
                isUserInteracting.current = true;
              }}
              onEnd={() => {
                isUserInteracting.current = false;
              }}
            />
          )}
        </Canvas>
      </div>

      {/* ADD OR EDIT BOOK MODAL */}
      <AddBookModal
        isOpen={isModalOpen || modalEditingBook !== null}
        isLight={isLight}
        isMobile={isMobile}
        uiPillBorder={uiPillBorder}
        bookToEdit={modalEditingBook}
        onClose={() => {
          setIsModalOpen(false);
          setModalEditingBook(null);
        }}
        onSaveBook={handleSaveNewBook}
        onUpdateBook={handleUpdateExistingBook}
      />
    </div>
  );
}
