import type { BookReadingSession } from '../db';

export const SMART_PUSH_WORKER_URL = 'https://shelf-smart-push.estebanrr1010-shelf.workers.dev';
export const VAPID_PUBLIC_KEY =
  'BL8KaTWlMriCCA6MmOQEmBkp4DU0ZLQOJuJtop2keiJIcQQpdpydeCIfq9V0LC5PpLxczDbveqIqVmPaHssWXT4';

const PREFS_STORAGE_KEY = 'books_notification_prefs_v1';
const DEVICE_ID_KEY = 'books_push_device_id_v1';
const DEVICE_SECRET_KEY = 'books_push_device_secret_v1';
const CELEBRATED_MILESTONES_KEY = 'books_celebrated_milestones_v1';

export interface NotificationPrefs {
  timerAlarmEnabled: boolean;
  liveActivityEnabled: boolean;
  streakReminderEnabled: boolean;
  skipIfReadToday: boolean;
  reminderTime: string; // "HH:MM" 24h format, e.g. "20:30"
  milestonesEnabled: boolean;
  weeklyGoalMinutes: number;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  timerAlarmEnabled: true,
  liveActivityEnabled: true,
  streakReminderEnabled: false,
  skipIfReadToday: true,
  reminderTime: '20:30',
  milestonesEnabled: true,
  weeklyGoalMinutes: 120
};

export interface ReadingStreakStats {
  currentStreak: number;
  longestStreak: number;
  hasReadToday: boolean;
  lastReadDateKey: string;
  weeklyReadMinutes: number;
  weekId: string;
}

export interface MilestoneCelebration {
  id: string;
  emoji: string;
  title: string;
  subtitle: string;
}

export const STREAK_MILESTONE_DAYS = [3, 7, 14, 30, 60, 100];

export function formatLocalDateKey(ts: number): string {
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getMondayStartKey(now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
  const day = d.getDay(); // 0 = Sun, 1 = Mon ... 6 = Sat
  const diffToMonday = day === 0 ? 6 : day - 1;
  d.setDate(d.getDate() - diffToMonday);
  return formatLocalDateKey(d.getTime());
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
  dt.setDate(dt.getDate() + deltaDays);
  return formatLocalDateKey(dt.getTime());
}

export function computeReadingStreakStats(sessions: BookReadingSession[]): ReadingStreakStats {
  const todayKey = formatLocalDateKey(Date.now());
  const yesterdayKey = shiftDateKey(todayKey, -1);
  const mondayKey = getMondayStartKey(new Date());

  const daySeconds = new Map<string, number>();
  let weeklySeconds = 0;

  for (const s of sessions) {
    if (!s.dateKey || s.durationSeconds <= 0) continue;
    daySeconds.set(s.dateKey, (daySeconds.get(s.dateKey) || 0) + s.durationSeconds);
    if (s.dateKey >= mondayKey && s.dateKey <= todayKey) {
      weeklySeconds += s.durationSeconds;
    }
  }

  const activeDays = Array.from(daySeconds.keys()).sort();
  const lastReadDateKey = activeDays.length > 0 ? activeDays[activeDays.length - 1] : '';
  const hasReadToday = daySeconds.has(todayKey);

  // Compute current active streak (anchored on today if read today, else yesterday if still alive!)
  let currentStreak = 0;
  let cursorKey = hasReadToday ? todayKey : daySeconds.has(yesterdayKey) ? yesterdayKey : '';
  while (cursorKey && daySeconds.has(cursorKey)) {
    currentStreak++;
    cursorKey = shiftDateKey(cursorKey, -1);
  }

  // Compute all-time longest streak
  let longestStreak = 0;
  let run = 0;
  let prevKey = '';
  for (const k of activeDays) {
    if (prevKey && shiftDateKey(prevKey, 1) === k) {
      run++;
    } else {
      run = 1;
    }
    if (run > longestStreak) longestStreak = run;
    prevKey = k;
  }

  return {
    currentStreak,
    longestStreak,
    hasReadToday,
    lastReadDateKey,
    weeklyReadMinutes: Math.round(weeklySeconds / 60),
    weekId: mondayKey
  };
}

export function loadNotificationPrefs(): NotificationPrefs {
  if (typeof window === 'undefined') return DEFAULT_NOTIFICATION_PREFS;
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_NOTIFICATION_PREFS;
    const parsed = JSON.parse(raw) as Partial<NotificationPrefs>;
    return {
      timerAlarmEnabled:
        typeof parsed.timerAlarmEnabled === 'boolean'
          ? parsed.timerAlarmEnabled
          : DEFAULT_NOTIFICATION_PREFS.timerAlarmEnabled,
      liveActivityEnabled:
        typeof parsed.liveActivityEnabled === 'boolean'
          ? parsed.liveActivityEnabled
          : DEFAULT_NOTIFICATION_PREFS.liveActivityEnabled,
      streakReminderEnabled:
        typeof parsed.streakReminderEnabled === 'boolean'
          ? parsed.streakReminderEnabled
          : DEFAULT_NOTIFICATION_PREFS.streakReminderEnabled,
      skipIfReadToday:
        typeof parsed.skipIfReadToday === 'boolean'
          ? parsed.skipIfReadToday
          : DEFAULT_NOTIFICATION_PREFS.skipIfReadToday,
      reminderTime:
        typeof parsed.reminderTime === 'string' && /^\d{2}:\d{2}$/.test(parsed.reminderTime)
          ? parsed.reminderTime
          : DEFAULT_NOTIFICATION_PREFS.reminderTime,
      milestonesEnabled:
        typeof parsed.milestonesEnabled === 'boolean'
          ? parsed.milestonesEnabled
          : DEFAULT_NOTIFICATION_PREFS.milestonesEnabled,
      weeklyGoalMinutes:
        typeof parsed.weeklyGoalMinutes === 'number' && parsed.weeklyGoalMinutes >= 15
          ? parsed.weeklyGoalMinutes
          : DEFAULT_NOTIFICATION_PREFS.weeklyGoalMinutes
    };
  } catch {
    return DEFAULT_NOTIFICATION_PREFS;
  }
}

export function saveNotificationPrefs(prefs: NotificationPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

function getOrCreateDeviceCredentials(): { deviceId: string; deviceSecret: string } {
  let deviceId: string;
  let deviceSecret: string;
  try {
    deviceId = localStorage.getItem(DEVICE_ID_KEY) || '';
    deviceSecret = localStorage.getItem(DEVICE_SECRET_KEY) || '';
    if (!deviceId || deviceId.length < 12) {
      deviceId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(DEVICE_ID_KEY, deviceId);
    }
    if (!deviceSecret || deviceSecret.length < 12) {
      deviceSecret =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `${crypto.randomUUID()}-${crypto.randomUUID()}`
          : `sec-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;
      localStorage.setItem(DEVICE_SECRET_KEY, deviceSecret);
    }
  } catch {
    deviceId = `ephem-${Date.now()}`;
    deviceSecret = `ephem-sec-${Date.now()}`;
  }
  return { deviceId, deviceSecret };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isIOSNonStandaloneBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator?.userAgent || '';
  if (/Android/i.test(ua)) return false;
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (window.navigator?.platform === 'MacIntel' && window.navigator?.maxTouchPoints > 1);
  if (!isIOS) return false;
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window.navigator as any)?.standalone === true;
  return !isStandalone;
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

async function ensureServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing) return existing;
    await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
    return await navigator.serviceWorker.ready;
  } catch {
    return null;
  }
}

export interface SmartPushSyncContext {
  prefs: NotificationPrefs;
  stats: ReadingStreakStats;
  activeBookTitle?: string;
}

export async function enableAndSubscribeSmartPush(
  ctx: SmartPushSyncContext
): Promise<{ ok: boolean; message: string }> {
  if (isIOSNonStandaloneBrowser()) {
    return {
      ok: false,
      message: 'On iPhone, open Shelf from your Home Screen icon to enable push reminders.'
    };
  }
  if (!isWebPushSupported()) {
    return {
      ok: false,
      message: 'Push notifications are not supported in this browser.'
    };
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return {
        ok: false,
        message: 'Notification permission was blocked — enable it in browser/phone settings.'
      };
    }

    const reg = await ensureServiceWorkerRegistration();
    if (!reg) {
      return { ok: false, message: 'Could not activate notification service worker.' };
    }

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }

    const { deviceId, deviceSecret } = getOrCreateDeviceCredentials();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

    const res = await fetch(`${SMART_PUSH_WORKER_URL}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId,
        deviceSecret,
        subscription: sub.toJSON(),
        enabled: true,
        skipIfReadToday: ctx.prefs.skipIfReadToday !== false,
        reminderTime: ctx.prefs.reminderTime,
        timeZone,
        lastReadDateKey: ctx.stats.lastReadDateKey,
        currentStreak: ctx.stats.currentStreak,
        weeklyGoalMinutes: ctx.prefs.weeklyGoalMinutes,
        weeklyReadMinutes: ctx.stats.weeklyReadMinutes,
        activeBookTitle: ctx.activeBookTitle || ''
      })
    });

    if (!res.ok) {
      return { ok: false, message: 'Could not sync reminder schedule with push server.' };
    }

    return {
      ok: true,
      message: `✓ Daily reminder active for ${ctx.prefs.reminderTime}`
    };
  } catch {
    return { ok: false, message: 'Failed to subscribe to push notifications.' };
  }
}

export async function syncSmartPushMetadata(ctx: SmartPushSyncContext): Promise<void> {
  if (!ctx.prefs.streakReminderEnabled || !isWebPushSupported()) return;
  try {
    if (Notification.permission !== 'granted') return;
    const reg = await ensureServiceWorkerRegistration();
    if (!reg) return;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager
        .subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
        })
        .catch(() => null);
    }
    if (!sub) return;

    const { deviceId, deviceSecret } = getOrCreateDeviceCredentials();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

    await fetch(`${SMART_PUSH_WORKER_URL}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId,
        deviceSecret,
        subscription: sub.toJSON(),
        enabled: true,
        skipIfReadToday: ctx.prefs.skipIfReadToday !== false,
        reminderTime: ctx.prefs.reminderTime,
        timeZone,
        lastReadDateKey: ctx.stats.lastReadDateKey,
        currentStreak: ctx.stats.currentStreak,
        weeklyGoalMinutes: ctx.prefs.weeklyGoalMinutes,
        weeklyReadMinutes: ctx.stats.weeklyReadMinutes,
        activeBookTitle: ctx.activeBookTitle || ''
      })
    });
  } catch {
    // non-blocking background sync
  }
}

export async function disableSmartPushSubscription(): Promise<void> {
  try {
    const { deviceId, deviceSecret } = getOrCreateDeviceCredentials();
    await fetch(`${SMART_PUSH_WORKER_URL}/api/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId, deviceSecret })
    });
  } catch {
    // ignore network failure on disable
  }
}

export async function triggerTestSmartPush(
  activeBookTitle?: string,
  delayMs = 6000
): Promise<{ ok: boolean; message: string }> {
  if (!isWebPushSupported() || Notification.permission !== 'granted') {
    return { ok: false, message: 'Enable Daily Streak Push first.' };
  }
  try {
    const reg = await ensureServiceWorkerRegistration();
    if (!reg) {
      return { ok: false, message: 'Could not access Service Worker.' };
    }
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager
        .subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
        })
        .catch(() => null);
    }
    if (!sub) {
      return { ok: false, message: 'No active push subscription — toggle OFF and ON again.' };
    }

    const res = await fetch(`${SMART_PUSH_WORKER_URL}/api/test-push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: sub.toJSON(),
        activeBookTitle: activeBookTitle || '',
        delayMs
      })
    });
    const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    if (res.ok && data?.ok) {
      return {
        ok: true,
        message:
          delayMs > 0
            ? `✓ Arriving in ${Math.round(delayMs / 1000)}s — close app or lock your iPhone now!`
            : '✓ Test push sent! Check your notifications.'
      };
    }
    return { ok: false, message: 'Push server could not deliver test notification.' };
  } catch {
    return { ok: false, message: 'Network error while sending test push.' };
  }
}

export async function scheduleBackgroundReadingTimerPush(
  dueAtMs: number,
  minutes: number,
  bookTitle: string
): Promise<void> {
  if (!isWebPushSupported()) return;
  try {
    if (Notification.permission !== 'granted') return;
    const reg = await ensureServiceWorkerRegistration();
    if (!reg) return;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager
        .subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
        })
        .catch(() => null);
    }
    if (!sub) return;

    const { deviceId, deviceSecret } = getOrCreateDeviceCredentials();
    await fetch(`${SMART_PUSH_WORKER_URL}/api/timer-schedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId,
        deviceSecret,
        subscription: sub.toJSON(),
        timerId: `${deviceId}-${dueAtMs}`,
        dueAtMs,
        minutes,
        bookTitle
      })
    });
  } catch {
    // non-blocking background timer sync
  }
}

export async function cancelBackgroundReadingTimerPush(): Promise<void> {
  if (!isWebPushSupported()) return;
  try {
    const { deviceId, deviceSecret } = getOrCreateDeviceCredentials();
    await fetch(`${SMART_PUSH_WORKER_URL}/api/timer-cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId, deviceSecret })
    });
  } catch {
    // non-blocking cancel
  }
}

export async function fireLocalSystemNotification(
  title: string,
  body: string,
  tag = 'shelf-local-alert'
): Promise<void> {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const reg = await ensureServiceWorkerRegistration();
    if (reg && 'showNotification' in reg) {
      await reg.showNotification(title, {
        body,
        icon: './icon-192.png',
        badge: './icon-192.png',
        tag,
        data: { url: './' }
      });
      return;
    }
    new Notification(title, { body, icon: './icon-192.png', tag });
  } catch {
    // ignore if platform blocks foreground Notification constructor
  }
}

export function detectUnlockedMilestone(
  prevStats: ReadingStreakStats,
  nextStats: ReadingStreakStats,
  prefs: NotificationPrefs
): MilestoneCelebration | null {
  if (!prefs.milestonesEnabled) return null;

  let celebrated: Record<string, boolean> = {};
  try {
    const raw = localStorage.getItem(CELEBRATED_MILESTONES_KEY);
    if (raw) celebrated = JSON.parse(raw);
  } catch {
    celebrated = {};
  }

  const markCelebrated = (id: string) => {
    celebrated[id] = true;
    try {
      localStorage.setItem(CELEBRATED_MILESTONES_KEY, JSON.stringify(celebrated));
    } catch {
      // ignore
    }
  };

  // 1. Check Streak Day Milestones (3, 7, 14, 30, 60, 100 days)
  for (const milestoneDays of STREAK_MILESTONE_DAYS) {
    if (prevStats.currentStreak < milestoneDays && nextStats.currentStreak >= milestoneDays) {
      const id = `streak-${milestoneDays}-${nextStats.lastReadDateKey}`;
      if (!celebrated[id]) {
        markCelebrated(id);
        return {
          id,
          emoji: '🔥',
          title: `${milestoneDays}-Day Reading Streak!`,
          subtitle: `You've picked up a book ${milestoneDays} days in a row — keep it going!`
        };
      }
    }
  }

  // 2. Check Weekly Reading Goal Milestone
  if (
    prefs.weeklyGoalMinutes > 0 &&
    prevStats.weeklyReadMinutes < prefs.weeklyGoalMinutes &&
    nextStats.weeklyReadMinutes >= prefs.weeklyGoalMinutes
  ) {
    const id = `weekgoal-${nextStats.weekId}-${prefs.weeklyGoalMinutes}`;
    if (!celebrated[id]) {
      markCelebrated(id);
      const goalHrs = prefs.weeklyGoalMinutes >= 60
        ? prefs.weeklyGoalMinutes % 60 === 0
          ? `${prefs.weeklyGoalMinutes / 60}h`
          : `${Math.floor(prefs.weeklyGoalMinutes / 60)}h ${prefs.weeklyGoalMinutes % 60}m`
        : `${prefs.weeklyGoalMinutes}m`;
      return {
        id,
        emoji: '🏆',
        title: 'Weekly Reading Goal Reached!',
        subtitle: `${nextStats.weeklyReadMinutes}m logged this week (goal: ${goalHrs}).`
      };
    }
  }

  return null;
}
