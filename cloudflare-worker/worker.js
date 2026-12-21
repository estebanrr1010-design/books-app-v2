// Shelf Smart Push Cloudflare Worker (RFC 8292 VAPID ES256 + RFC 8291 aes128gcm Web Push + SQLite Durable Object Exact-Millisecond Timer Alarms)
// Live URL: https://shelf-smart-push.estebanrr1010-shelf.workers.dev
// Note: VAPID_PRIVATE_JWK is stored exclusively in Cloudflare secret_text binding (never in source control).

import { DurableObject } from 'cloudflare:workers';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

const INDEX_KV_KEY = 'push:index_v1';

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS
    }
  });
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function b64UrlEncode(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64UrlDecode(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, dataBytes);
  return new Uint8Array(sig);
}

async function hkdfExtractAndExpand(salt, ikm, info, length) {
  const prk = await hmacSha256(salt, ikm);
  const infoPlusOne = concatBytes(info, new Uint8Array([1]));
  const okm = await hmacSha256(prk, infoPlusOne);
  return okm.slice(0, length);
}

async function createVapidJwt(endpointUrl, vapidSubject, privateJwk) {
  const parsed = new URL(endpointUrl);
  const audience = `${parsed.protocol}//${parsed.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const enc = new TextEncoder();

  const headerB64 = b64UrlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payloadB64 = b64UrlEncode(
    enc.encode(JSON.stringify({ aud: audience, exp, sub: vapidSubject }))
  );
  const unsignedToken = `${headerB64}.${payloadB64}`;

  const signingKey = await crypto.subtle.importKey(
    'jwk',
    privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    enc.encode(unsignedToken)
  );

  return `${unsignedToken}.${b64UrlEncode(new Uint8Array(signature))}`;
}

async function encryptWebPushPayload(subscription, payloadObj) {
  const enc = new TextEncoder();
  const uaPublicBytes = b64UrlDecode(subscription.keys.p256dh);
  const authSecretBytes = b64UrlDecode(subscription.keys.auth);

  const clientPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );
  const asKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPublicBytes = new Uint8Array(
    await crypto.subtle.exportKey('raw', asKeyPair.publicKey)
  );
  const ecdhSecretBytes = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: clientPublicKey },
      asKeyPair.privateKey,
      256
    )
  );

  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), uaPublicBytes, asPublicBytes);
  const ikm = await hkdfExtractAndExpand(authSecretBytes, ecdhSecretBytes, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdfExtractAndExpand(
    salt,
    ikm,
    enc.encode('Content-Encoding: aes128gcm\0'),
    16
  );
  const nonce = await hkdfExtractAndExpand(
    salt,
    ikm,
    enc.encode('Content-Encoding: nonce\0'),
    12
  );

  const plaintext = enc.encode(JSON.stringify(payloadObj));
  const paddedPlaintext = concatBytes(plaintext, new Uint8Array([2]));

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, paddedPlaintext)
  );

  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, 4096, false);
  const header = concatBytes(salt, rsBytes, new Uint8Array([asPublicBytes.length]), asPublicBytes);
  return concatBytes(header, ciphertext);
}

async function sendEncryptedWebPush(subscription, payloadObj, env) {
  const privateJwk = JSON.parse(env.VAPID_PRIVATE_JWK);
  const jwt = await createVapidJwt(
    subscription.endpoint,
    env.VAPID_SUBJECT || 'mailto:estebanrr1010@gmail.com',
    privateJwk
  );
  const bodyBytes = await encryptWebPushPayload(subscription, payloadObj);

  // IMPORTANT FOR iOS APNs (web.push.apple.com):
  // Urgency: 'high' maps to apns-priority: 10 so iOS immediately wakes the Lock Screen
  // and displays the push notification even when the PWA is closed or the phone is locked!
  return fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '43200',
      Urgency: 'high'
    },
    body: bodyBytes
  });
}

function getLocalClockInZone(timeZone) {
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
  } catch {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
  }
  const parts = Object.fromEntries(fmt.formatToParts(new Date()).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour || 0) % 24;
  const minute = Number(parts.minute || 0);
  return {
    localDateKey: `${parts.year}-${parts.month}-${parts.day}`,
    minutesOfDay: hour * 60 + minute
  };
}

async function getDeviceIndex(env) {
  const arr = await env.SHELF_PUSH_KV.get(INDEX_KV_KEY, 'json');
  return Array.isArray(arr) ? arr : [];
}

async function addDeviceToIndex(env, kvKey) {
  const current = await getDeviceIndex(env);
  if (!current.includes(kvKey)) {
    current.push(kvKey);
    await env.SHELF_PUSH_KV.put(INDEX_KV_KEY, JSON.stringify(current));
  }
}

async function removeDeviceFromIndex(env, kvKey) {
  const current = await getDeviceIndex(env);
  const next = current.filter((k) => k !== kvKey);
  if (next.length !== current.length) {
    await env.SHELF_PUSH_KV.put(INDEX_KV_KEY, JSON.stringify(next));
  }
}

export class ReadingTimerAlarmDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS active_timer (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          timer_id TEXT NOT NULL,
          due_at_ms INTEGER NOT NULL,
          minutes INTEGER NOT NULL,
          book_title TEXT NOT NULL,
          subscription_json TEXT NOT NULL
        )
      `);
    });
  }

  async scheduleTimer(spec) {
    this.ctx.storage.sql.exec(
      `INSERT INTO active_timer (id, timer_id, due_at_ms, minutes, book_title, subscription_json)
       VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         timer_id = excluded.timer_id,
         due_at_ms = excluded.due_at_ms,
         minutes = excluded.minutes,
         book_title = excluded.book_title,
         subscription_json = excluded.subscription_json`,
      spec.timerId,
      spec.dueAtMs,
      spec.minutes,
      spec.bookTitle,
      JSON.stringify(spec.subscription)
    );
    await this.ctx.storage.setAlarm(spec.dueAtMs);
    return { ok: true, timerId: spec.timerId, dueAtMs: spec.dueAtMs };
  }

  async cancelTimer() {
    this.ctx.storage.sql.exec('DELETE FROM active_timer WHERE id = 1');
    await this.ctx.storage.deleteAlarm();
    return { ok: true };
  }

  async alarm() {
    const rows = this.ctx.storage.sql
      .exec(
        'SELECT timer_id, minutes, book_title, subscription_json FROM active_timer WHERE id = 1'
      )
      .toArray();
    if (rows.length === 0) return;
    const row = rows[0];
    this.ctx.storage.sql.exec('DELETE FROM active_timer WHERE id = 1');

    const subscription = JSON.parse(row.subscription_json);
    const res = await sendEncryptedWebPush(
      subscription,
      {
        title: '⏱️ Reading Timer Complete',
        body: `${row.minutes}m session finished for "${row.book_title}". Tap to save or add +5m / +10m.`,
        tag: `shelf-timer-${row.timer_id}`,
        url: './'
      },
      this.env
    );
    console.log(
      JSON.stringify({
        event: 'do_timer_alarm_fired',
        timerId: row.timer_id,
        pushStatus: res.status
      })
    );
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const url = new URL(request.url);

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/api/health')) {
      return jsonResp({
        ok: true,
        service: 'shelf-smart-push',
        vapidPublicKey: env.VAPID_PUBLIC_KEY
      });
    }

    if (request.method === 'POST' && url.pathname === '/api/sync') {
      const body = await request.json().catch(() => null);
      if (
        !body ||
        typeof body.deviceId !== 'string' ||
        body.deviceId.length < 8 ||
        typeof body.deviceSecret !== 'string' ||
        !body.subscription?.endpoint ||
        !body.subscription?.keys?.p256dh ||
        !body.subscription?.keys?.auth
      ) {
        return jsonResp({ ok: false, error: 'Invalid sync payload' }, 400);
      }

      const kvKey = `sub:${body.deviceId}`;
      const existing = await env.SHELF_PUSH_KV.get(kvKey, 'json');
      if (existing && existing.deviceSecret && existing.deviceSecret !== body.deviceSecret) {
        return jsonResp({ ok: false, error: 'Device secret mismatch' }, 403);
      }

      const incomingTime =
        typeof body.reminderTime === 'string' && /^\d{2}:\d{2}$/.test(body.reminderTime)
          ? body.reminderTime
          : '20:30';
      const timeZone = typeof body.timeZone === 'string' ? body.timeZone : 'UTC';
      const { localDateKey, minutesOfDay } = getLocalClockInZone(timeZone);
      const [rh, rm] = incomingTime.split(':').map(Number);
      const targetMin = (rh || 20) * 60 + (rm || 30);

      // If the user explicitly changed their reminderTime to an upcoming time today,
      // allow today's reminder to fire at that new time even if they already read earlier today!
      const timeChanged = existing && existing.reminderTime !== incomingTime;
      let lastNotifiedDateKey = existing?.lastNotifiedDateKey || '';
      let forceRemindDateKey = existing?.forceRemindDateKey || '';

      if (timeChanged && targetMin >= minutesOfDay) {
        if (lastNotifiedDateKey === localDateKey) {
          lastNotifiedDateKey = '';
        }
        forceRemindDateKey = localDateKey;
      } else if (body.forceRemindToday === true && targetMin >= minutesOfDay) {
        lastNotifiedDateKey = '';
        forceRemindDateKey = localDateKey;
      }

      const record = {
        deviceId: body.deviceId,
        deviceSecret: body.deviceSecret,
        subscription: body.subscription,
        enabled: body.enabled !== false,
        skipIfReadToday: body.skipIfReadToday !== false,
        reminderTime: incomingTime,
        timeZone,
        lastReadDateKey: typeof body.lastReadDateKey === 'string' ? body.lastReadDateKey : '',
        currentStreak: Number(body.currentStreak) || 0,
        weeklyGoalMinutes: Number(body.weeklyGoalMinutes) || 120,
        weeklyReadMinutes: Number(body.weeklyReadMinutes) || 0,
        activeBookTitle:
          typeof body.activeBookTitle === 'string' ? body.activeBookTitle.slice(0, 90) : '',
        lastNotifiedDateKey,
        forceRemindDateKey,
        pendingTimer: existing?.pendingTimer || null,
        updatedAt: Date.now()
      };

      await env.SHELF_PUSH_KV.put(kvKey, JSON.stringify(record), {
        expirationTtl: 60 * 60 * 24 * 120
      });
      await addDeviceToIndex(env, kvKey);
      console.log(JSON.stringify({ event: 'sync_subscription', deviceId: body.deviceId }));
      return jsonResp({ ok: true });
    }

    if (request.method === 'POST' && url.pathname === '/api/unsubscribe') {
      const body = await request.json().catch(() => null);
      if (!body?.deviceId || !body?.deviceSecret) {
        return jsonResp({ ok: false, error: 'Missing credentials' }, 400);
      }
      const kvKey = `sub:${body.deviceId}`;
      const existing = await env.SHELF_PUSH_KV.get(kvKey, 'json');
      if (existing && existing.deviceSecret === body.deviceSecret) {
        await env.SHELF_PUSH_KV.delete(kvKey);
        await removeDeviceFromIndex(env, kvKey);
      }
      return jsonResp({ ok: true });
    }

    if (request.method === 'POST' && url.pathname === '/api/test-push') {
      const body = await request.json().catch(() => null);
      if (!body?.subscription?.endpoint) {
        return jsonResp({ ok: false, error: 'Missing subscription' }, 400);
      }
      const delayMs = Math.min(12000, Math.max(0, Number(body.delayMs) || 0));
      const bookPart = body.activeBookTitle ? ` Pick up "${body.activeBookTitle}" anytime.` : '';
      const payload = {
        title: '📚 Shelf Notifications Connected',
        body: `Lock-screen push delivery is working!${bookPart}`,
        // Unique tag so iOS always pops a fresh banner + sound instead of silently updating Notification Center!
        tag: `shelf-test-${Date.now()}`,
        url: './'
      };

      if (delayMs > 0) {
        ctx.waitUntil(
          (async () => {
            await sleepMs(delayMs);
            await sendEncryptedWebPush(body.subscription, payload, env);
          })()
        );
        return jsonResp({ ok: true, scheduledDelayMs: delayMs });
      }

      const pushRes = await sendEncryptedWebPush(body.subscription, payload, env);
      return jsonResp({ ok: pushRes.ok, status: pushRes.status });
    }

    // Exact-millisecond Durable Object Reading Table Timer 00:00 push alarm (fires right on time on both iOS & Android!)
    if (request.method === 'POST' && url.pathname === '/api/timer-schedule') {
      const body = await request.json().catch(() => null);
      if (
        !body ||
        typeof body.deviceId !== 'string' ||
        body.deviceId.length < 8 ||
        typeof body.deviceSecret !== 'string' ||
        typeof body.dueAtMs !== 'number'
      ) {
        return jsonResp({ ok: false, error: 'Invalid timer payload' }, 400);
      }

      const kvKey = `sub:${body.deviceId}`;
      const existing = await env.SHELF_PUSH_KV.get(kvKey, 'json');
      if (existing && existing.deviceSecret && existing.deviceSecret !== body.deviceSecret) {
        return jsonResp({ ok: false, error: 'Device secret mismatch' }, 403);
      }

      const subscription = body.subscription?.endpoint
        ? body.subscription
        : existing?.subscription;
      if (!subscription?.endpoint) {
        return jsonResp({ ok: false, error: 'No push subscription on device' }, 400);
      }

      if (!existing) {
        await env.SHELF_PUSH_KV.put(
          kvKey,
          JSON.stringify({
            deviceId: body.deviceId,
            deviceSecret: body.deviceSecret,
            subscription,
            enabled: false,
            reminderTime: '20:30',
            timeZone: 'UTC',
            updatedAt: Date.now()
          }),
          { expirationTtl: 60 * 60 * 24 * 120 }
        );
      }

      const timerId = String(body.timerId || Date.now());
      const bookTitle =
        typeof body.bookTitle === 'string' && body.bookTitle.trim()
          ? body.bookTitle.trim().slice(0, 80)
          : 'your book';
      const minutes = Math.max(1, Math.round(Number(body.minutes) || 25));

      const stub = env.TIMER_ALARM_DO.getByName(body.deviceId);
      const scheduled = await stub.scheduleTimer({
        timerId,
        dueAtMs: body.dueAtMs,
        minutes,
        bookTitle,
        subscription
      });
      return jsonResp(scheduled);
    }

    if (request.method === 'POST' && url.pathname === '/api/timer-cancel') {
      const body = await request.json().catch(() => null);
      if (!body?.deviceId || !body?.deviceSecret) {
        return jsonResp({ ok: false, error: 'Missing credentials' }, 400);
      }
      const kvKey = `sub:${body.deviceId}`;
      const existing = await env.SHELF_PUSH_KV.get(kvKey, 'json');
      if (existing && existing.deviceSecret && existing.deviceSecret !== body.deviceSecret) {
        return jsonResp({ ok: false, error: 'Device secret mismatch' }, 403);
      }
      const stub = env.TIMER_ALARM_DO.getByName(body.deviceId);
      await stub.cancelTimer();
      return jsonResp({ ok: true });
    }

    return jsonResp({ ok: false, error: 'Not found' }, 404);
  },

  async scheduled(_controller, env, ctx) {
    let keys = await getDeviceIndex(env);
    // Self-heal index once if empty while legacy sub:* keys exist
    if (keys.length === 0) {
      const listRes = await env.SHELF_PUSH_KV.list({ prefix: 'sub:' });
      keys = listRes.keys.map((k) => k.name);
      if (keys.length > 0) {
        await env.SHELF_PUSH_KV.put(INDEX_KV_KEY, JSON.stringify(keys));
      }
    }

    let delivered = 0;
    let timersDelivered = 0;
    let skipped = 0;
    const nowMs = Date.now();

    for (const kvKey of keys) {
      const rec = await env.SHELF_PUSH_KV.get(kvKey, 'json');
      if (!rec || !rec.subscription?.endpoint) {
        await removeDeviceFromIndex(env, kvKey);
        skipped++;
        continue;
      }

      // 1. Check background Reading Table countdown timer
      if (rec.pendingTimer && typeof rec.pendingTimer.dueAtMs === 'number') {
        const remMs = rec.pendingTimer.dueAtMs - nowMs;
        if (remMs <= 0) {
          const tInfo = rec.pendingTimer;
          rec.pendingTimer = null;
          await env.SHELF_PUSH_KV.put(kvKey, JSON.stringify(rec), {
            expirationTtl: 60 * 60 * 24 * 120
          });
          const tRes = await sendEncryptedWebPush(
            rec.subscription,
            {
              title: '⏱️ Reading Timer Complete',
              body: `${tInfo.minutes}m session finished for "${tInfo.bookTitle}". Tap to save or add +5m / +10m.`,
              tag: `shelf-timer-${tInfo.timerId}`,
              url: './'
            },
            env
          ).catch(() => null);
          if (tRes && (tRes.status === 404 || tRes.status === 410)) {
            await env.SHELF_PUSH_KV.delete(kvKey);
            await removeDeviceFromIndex(env, kvKey);
            continue;
          }
          if (tRes?.ok) timersDelivered++;
        } else if (remMs <= 25000) {
          const targetTimerId = rec.pendingTimer.timerId;
          ctx.waitUntil(
            (async () => {
              await sleepMs(remMs);
              const fresh = await env.SHELF_PUSH_KV.get(kvKey, 'json');
              if (!fresh?.pendingTimer || fresh.pendingTimer.timerId !== targetTimerId) return;
              const tInfo = fresh.pendingTimer;
              fresh.pendingTimer = null;
              await env.SHELF_PUSH_KV.put(kvKey, JSON.stringify(fresh), {
                expirationTtl: 60 * 60 * 24 * 120
              });
              await sendEncryptedWebPush(
                fresh.subscription,
                {
                  title: '⏱️ Reading Timer Complete',
                  body: `${tInfo.minutes}m session finished for "${tInfo.bookTitle}". Tap to save or add +5m / +10m.`,
                  tag: `shelf-timer-${tInfo.timerId}`,
                  url: './'
                },
                env
              ).catch(() => null);
            })()
          );
        }
      }

      // 2. Check Daily Reading Streak Reminder
      if (!rec.enabled) {
        skipped++;
        continue;
      }

      const { localDateKey, minutesOfDay } = getLocalClockInZone(rec.timeZone);
      if (rec.lastNotifiedDateKey === localDateKey) {
        skipped++;
        continue;
      }

      const shouldSkipBecauseRead =
        rec.skipIfReadToday !== false &&
        rec.lastReadDateKey === localDateKey &&
        rec.forceRemindDateKey !== localDateKey;

      if (shouldSkipBecauseRead) {
        skipped++;
        continue;
      }

      const [rh, rm] = (rec.reminderTime || '20:30').split(':').map(Number);
      const targetMin = (rh || 20) * 60 + (rm || 30);
      if (minutesOfDay < targetMin || minutesOfDay > targetMin + 60) {
        skipped++;
        continue;
      }

      const streakCount = Number(rec.currentStreak) || 0;
      const title =
        streakCount > 0
          ? `🔥 Keep your ${streakCount}-day reading streak alive!`
          : '📖 Time for a quiet reading session';
      const body = rec.activeBookTitle
        ? `Open "${rec.activeBookTitle}" for a few minutes tonight to log today's reading.`
        : 'Even 10 minutes with a book tonight keeps your Shelf progress moving.';

      const pushRes = await sendEncryptedWebPush(
        rec.subscription,
        { title, body, tag: `shelf-streak-${localDateKey}-${Date.now()}`, url: './' },
        env
      ).catch(() => null);

      if (pushRes && (pushRes.status === 404 || pushRes.status === 410)) {
        await env.SHELF_PUSH_KV.delete(kvKey);
        await removeDeviceFromIndex(env, kvKey);
        continue;
      }

      if (pushRes && pushRes.ok) {
        rec.lastNotifiedDateKey = localDateKey;
        rec.forceRemindDateKey = '';
        await env.SHELF_PUSH_KV.put(kvKey, JSON.stringify(rec), {
          expirationTtl: 60 * 60 * 24 * 120
        });
        delivered++;
      }
    }

    console.log(JSON.stringify({ event: 'cron_sweep_complete', delivered, timersDelivered, skipped }));
  }
};
