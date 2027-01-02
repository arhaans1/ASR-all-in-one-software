/**
 * Push to the ASR CRM phone app (docs/MOBILE-APP.md): Apple Push Notification service for iPhones, Firebase Cloud
 * Messaging's HTTP v1 API for Android phones. Both are called directly with node's own http2, crypto and fetch, so
 * there's no push provider or SDK and it costs nothing.
 *
 * Each side is off until its keys are on the server (APNS_KEY_ID, APNS_TEAM_ID, APNS_PRIVATE_KEY; FCM_SERVICE_ACCOUNT_JSON):
 * nothing is sent to those phones then, and nothing fails.
 */
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { connect, constants, type ClientHttp2Session } from "node:http2";
import type { PushMessage } from "./push";

export type NativePlatform = "ios" | "android";
/** A phone with the app, as app.push_targets lists it. `badge` is what its icon shows now. */
export type NativeTarget = { native: true; id: string; platform: NativePlatform; provider: "apns" | "fcm"; token: string; badge: number;
  /** The iPhone's PushKit token, while it works. */
  voip_token?: string | null;
  /** How this install rings for calls (device_push_tokens.call_version). */
  calls?: number;
  /** The last call this phone itself answered or declined. */
  call_done?: string | null;
};
/**
 * `voip` is what Apple said about the PushKit token, when it was used. `alerted: false` means only that one was used, so
 * there's nothing to record about the ordinary token. `rang`: the app now rings by itself, until it's told to stop.
 */
export type NativePushResult = { ok: boolean; gone: boolean; status: number; reason?: string; alerted?: boolean; rang?: boolean; voip?: { ok: boolean; gone: boolean } };

/** Android notification channels; MainActivity.java makes them with these ids, so keep the two in step. */
export const ANDROID_CHANNELS = { messages: "messages", announcements: "announcements", calls: "calls", quiet: "quiet", sales: "sales" } as const;
/** The iOS ring (bundled in the app, under Apple's 30 second limit) and Android's (the calls channel uses it). */
export const RING_SOUND = { ios: "ring.wav", android: "ring" } as const;
/** A type's own sound (notification-types.ts `sound`), from app version 1.2. Older iPhone apps play the ordinary sound, and
 *  older Android ones, without the channel, show it under Messages (the manifest's default channel). */
export const PUSH_SOUNDS = { sale: { ios: "sale.wav", android: "sale", channel: ANDROID_CHANNELS.sales } } as const;
export const NATIVE_APP_ID = "com.asrmediapro.crm";

/**
 * What an incoming call's push says (docs/MOBILE-APP.md "Calls"): over PushKit and as an FCM data message to apps that
 * ring by themselves, and beside the ordinary notification for older ones. `state` is left out while it rings; a push
 * with one says why the ringing stopped. Add fields freely; raise `v` when one changes its meaning.
 */
export type NativeCallPayload = { v: 1; callId: string; callerName: string; url: string; expiresAt: string; state?: NativeCallEnd };
export type NativeCallEnd = "answered" | "declined" | "missed" | "cancelled";

/** The first `call_version` that rings by itself: CallKit on iPhones, ConnectionService on Android. */
export const NATIVE_CALLS_VERSION = 1;

/** Whether this phone's app rings by itself. Everything else gets the ordinary call notification. */
export function ringsByItself(t: NativeTarget): boolean {
  return (t.calls ?? 0) >= NATIVE_CALLS_VERSION && (t.platform === "android" || !!t.voip_token);
}

// ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────────

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const warned = new Set<string>();
function warnOnce(what: string) {
  if (warned.has(what)) return;
  warned.add(what);
  console.error(what);
}

/** A PEM key as it comes from an env var: as is, with "\n" typed out, or the whole file in base64. */
function pemFrom(raw: string): string {
  const text = raw.trim().replace(/\\n/g, "\n");
  return text.includes("-----BEGIN") ? text : Buffer.from(text, "base64").toString("utf8");
}

export type ApnsConfig = { keyId: string; teamId: string; bundleId: string; key: KeyObject };
let apnsCache: { from: string; config: ApnsConfig | null } | null = null;

/** The APNs key, or null when it isn't set up (or can't be read, which is logged once). */
export function apnsConfig(env: NodeJS.ProcessEnv = process.env): ApnsConfig | null {
  const keyId = env.APNS_KEY_ID?.trim();
  const teamId = env.APNS_TEAM_ID?.trim();
  const raw = env.APNS_PRIVATE_KEY?.trim();
  if (!keyId || !teamId || !raw) return null;
  const bundleId = env.APNS_BUNDLE_ID?.trim() || NATIVE_APP_ID;
  const from = JSON.stringify([keyId, teamId, bundleId, raw]);
  if (apnsCache?.from === from) return apnsCache.config;
  let config: ApnsConfig | null = null;
  try {
    config = { keyId, teamId, bundleId, key: createPrivateKey(pemFrom(raw)) };
  } catch {
    warnOnce("APNS_PRIVATE_KEY can't be read (the .p8 file's text, or it in base64): iPhone push is off");
  }
  apnsCache = { from, config };
  return config;
}

export type FcmConfig = { projectId: string; clientEmail: string; key: KeyObject };
let fcmCache: { from: string; config: FcmConfig | null } | null = null;

/** Firebase's service account, or null when it isn't set up (or can't be read, which is logged once). */
export function fcmConfig(env: NodeJS.ProcessEnv = process.env): FcmConfig | null {
  const raw = env.FCM_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return null;
  if (fcmCache?.from === raw) return fcmCache.config;
  let config: FcmConfig | null = null;
  try {
    const json = JSON.parse(raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8")) as { project_id?: string; client_email?: string; private_key?: string };
    if (!json.project_id || !json.client_email || !json.private_key) throw new Error("incomplete");
    config = { projectId: json.project_id, clientEmail: json.client_email, key: createPrivateKey(pemFrom(json.private_key)) };
  } catch {
    warnOnce("FCM_SERVICE_ACCOUNT_JSON can't be read (the service account's JSON file, or it in base64): Android push is off");
  }
  fcmCache = { from: raw, config };
  return config;
}

/** Whether push to phones with the app is set up, for one platform or for any. */
export function nativePushReady(platform?: NativePlatform): boolean {
  return (platform !== "android" && !!apnsConfig()) || (platform !== "ios" && !!fcmConfig());
}

// ── What a notification looks like ───────────────────────────────────────────────────────────────────────────────

export type NativeSendOptions = {
  ttl?: number;
  counts?: boolean;
  now?: number;
  /** Ids of the phones ringing by themselves for this call: only those iPhones are told to stop over PushKit. */
  rung?: ReadonlySet<string>;
};

const channelOf = (m: PushMessage) =>
  m.kind === "call" ? ANDROID_CHANNELS.calls : m.kind === "call-ended" ? ANDROID_CHANNELS.quiet : m.sound ? PUSH_SOUNDS[m.sound].channel : m.category === "announcement" ? ANDROID_CHANNELS.announcements : ANDROID_CHANNELS.messages;

/** Only an app path is ever opened from a tap. */
const pathOf = (link: string | null | undefined) => (link && /^\/(?![/\\])/.test(link) ? link : "/");
const badgeOf = (t: NativeTarget, o: NativeSendOptions) => Math.max(0, t.badge) + (o.counts === false ? 0 : 1);

/** The APNs request for one iPhone: its headers (without the token) and body. */
export function apnsRequest(target: NativeTarget, m: PushMessage, bundleId: string, o: NativeSendOptions = {}) {
  const call = m.kind === "call";
  const quiet = m.kind === "call-ended";
  const now = o.now ?? Date.now();
  return {
    headers: {
      "apns-topic": bundleId,
      "apns-push-type": "alert",
      "apns-priority": quiet ? "5" : "10",
      "apns-expiration": String(Math.floor(now / 1000) + (o.ttl ?? 86_400)),
      // A call's ring, its repeat and "Missed call" / "Answered" replace each other; messages each stay, grouped by chat.
      ...(m.kind && m.tag ? { "apns-collapse-id": m.tag.slice(0, 64) } : {}),
    },
    body: {
      aps: {
        alert: { title: m.title.slice(0, 200), body: m.body.slice(0, 300) },
        badge: badgeOf(target, o),
        ...(quiet ? {} : { sound: call ? RING_SOUND.ios : m.sound ? PUSH_SOUNDS[m.sound].ios : "default" }),
        ...(m.tag ? { "thread-id": m.tag } : {}),
        "interruption-level": call ? "time-sensitive" : quiet ? "passive" : "active",
      },
      url: pathOf(m.link),
      kind: m.kind ?? m.category ?? "message",
      ...(m.tag ? { tag: m.tag } : {}),
      ...(m.topic ? { topic: m.topic } : {}),
      ...(m.call ? { call: m.call } : {}),
    },
  };
}

/**
 * The PushKit request that makes an iPhone ring with CallKit, or stop. Never kept for later (`apns-expiration: 0`): a
 * ring that arrives after the call is worse than none, and iOS makes the app show every one.
 */
export function voipRequest(call: NativeCallPayload, bundleId: string) {
  return {
    headers: { "apns-topic": `${bundleId}.voip`, "apns-push-type": "voip", "apns-priority": "10", "apns-expiration": "0" },
    body: { call },
  };
}

/** The data-only FCM message for an Android app that rings by itself: its own code runs, even when it was closed. */
export function fcmCallRequest(target: NativeTarget, m: PushMessage & { call: NativeCallPayload }, o: NativeSendOptions = {}) {
  return {
    message: {
      token: target.token,
      data: {
        kind: m.kind ?? "call",
        title: m.title.slice(0, 200),
        body: m.body.slice(0, 300),
        url: pathOf(m.link),
        ...(m.tag ? { tag: m.tag } : {}),
        call: JSON.stringify(m.call),
      },
      android: { priority: "HIGH", ttl: `${o.ttl ?? 60}s` },
    },
  };
}

/** The FCM HTTP v1 message for one Android phone. Data values must all be strings. */
export function fcmRequest(target: NativeTarget, m: PushMessage, o: NativeSendOptions = {}) {
  const call = m.kind === "call";
  const quiet = m.kind === "call-ended";
  return {
    message: {
      token: target.token,
      notification: { title: m.title.slice(0, 200), body: m.body.slice(0, 300) },
      data: {
        url: pathOf(m.link),
        kind: m.kind ?? m.category ?? "message",
        ...(m.tag ? { tag: m.tag } : {}),
        ...(m.topic ? { topic: m.topic } : {}),
        ...(m.call ? { call: JSON.stringify(m.call) } : {}),
      },
      android: {
        priority: "HIGH", // they're all shown to the person, so a sleeping phone wakes up for them
        ttl: `${o.ttl ?? 86_400}s`,
        notification: {
          channel_id: channelOf(m),
          // The same tag replaces the last one: one notification per chat or call, like in the browser.
          ...(m.tag ? { tag: m.tag } : {}),
          notification_priority: call ? "PRIORITY_MAX" : quiet ? "PRIORITY_LOW" : "PRIORITY_HIGH",
          ...(quiet ? {} : call ? { sound: RING_SOUND.android } : m.sound ? { sound: PUSH_SOUNDS[m.sound].android } : { default_sound: true }),
          notification_count: badgeOf(target, o),
          visibility: "PRIVATE",
        },
      },
    },
  };
}

// ── Sending ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** One request to an APNs host; replaced in tests. */
export type ApnsTransport = (host: string, path: string, headers: Record<string, string>, body: string) => Promise<{ status: number; reason: string }>;

const APNS_HOSTS = { production: "https://api.push.apple.com", sandbox: "https://api.sandbox.push.apple.com" };
const TIMEOUT_MS = 10_000;

/** APNs speaks only HTTP/2: one connection per host, kept for a batch and closed with `close()`. */
function http2Transport(): { send: ApnsTransport; close: () => void } {
  const sessions = new Map<string, ClientHttp2Session>();
  const session = (host: string) => {
    const open = sessions.get(host);
    if (open && !open.closed && !open.destroyed) return open;
    const s = connect(host);
    s.on("error", () => s.destroy());
    s.on("goaway", () => s.close());
    sessions.set(host, s);
    return s;
  };
  return {
    send: (host, path, headers, body) =>
      new Promise((resolve, reject) => {
        const s = session(host);
        const fail = (e: Error) => reject(e);
        s.once("error", fail);
        const req = s.request({ [constants.HTTP2_HEADER_METHOD]: "POST", [constants.HTTP2_HEADER_PATH]: path, "content-type": "application/json", ...headers });
        const timer = setTimeout(() => {
          req.close(constants.NGHTTP2_CANCEL);
          reject(new Error("APNs timed out"));
        }, TIMEOUT_MS);
        const done = () => {
          clearTimeout(timer);
          s.off("error", fail);
        };
        let status = 0;
        let text = "";
        req.setEncoding("utf8");
        req.on("response", (h) => (status = Number(h[constants.HTTP2_HEADER_STATUS]) || 0));
        req.on("data", (d: string) => (text += d));
        req.on("error", (e) => {
          done();
          reject(e);
        });
        req.on("close", () => {
          done();
          if (!status) return reject(new Error("APNs closed the connection"));
          let reason = "";
          try {
            reason = (JSON.parse(text || "{}") as { reason?: string }).reason ?? "";
          } catch {}
          resolve({ status, reason });
        });
        req.end(body);
      }),
    close: () => {
      for (const s of sessions.values()) s.close();
      sessions.clear();
    },
  };
}

/** Apple takes one signing token for 20 to 60 minutes, and refuses new ones made more often. */
const APNS_JWT_MS = 45 * 60_000;
let apnsJwt: { for: ApnsConfig; at: number; token: string } | null = null;

export function apnsToken(config: ApnsConfig, now = Date.now()): string {
  if (apnsJwt && apnsJwt.for === config && now - apnsJwt.at < APNS_JWT_MS && now >= apnsJwt.at) return apnsJwt.token;
  const head = b64u(JSON.stringify({ alg: "ES256", kid: config.keyId }));
  const claims = b64u(JSON.stringify({ iss: config.teamId, iat: Math.floor(now / 1000) }));
  const token = `${head}.${claims}.${b64u(sign("sha256", Buffer.from(`${head}.${claims}`), { key: config.key, dsaEncoding: "ieee-p1363" }))}`;
  apnsJwt = { for: config, at: now, token };
  return token;
}

/** What APNs answers when this token will never work again for this app. */
const APNS_GONE = new Set(["BadDeviceToken", "Unregistered", "ExpiredToken", "DeviceTokenNotForTopic"]);

async function postApns(config: ApnsConfig, deviceToken: string, { headers, body }: { headers: Record<string, string>; body: unknown }, transport: ApnsTransport): Promise<NativePushResult> {
  const post = (host: string) => transport(host, `/3/device/${deviceToken}`, { authorization: `bearer ${apnsToken(config)}`, ...headers }, JSON.stringify(body));
  let res = await post(APNS_HOSTS.production);
  // A build run from Xcode has a sandbox token, which production calls bad.
  if (res.status === 400 && res.reason === "BadDeviceToken") res = await post(APNS_HOSTS.sandbox);
  if (res.status === 403 && res.reason === "ExpiredProviderToken") apnsJwt = null;
  const ok = res.status === 200;
  if (!ok && !APNS_GONE.has(res.reason)) console.error("APNs refused a push", res.status, res.reason);
  return { ok, gone: !ok && (res.status === 410 || APNS_GONE.has(res.reason)), status: res.status, reason: res.reason };
}

/**
 * A call goes to an iPhone that rings by itself over PushKit alone; if Apple doesn't take that push, the ordinary
 * notification goes out instead, so the call still shows. When it stops, the phones that rang are told over PushKit, and
 * a missed call is an ordinary notification too.
 */
async function sendApns(config: ApnsConfig, target: NativeTarget, m: PushMessage, o: NativeSendOptions, transport: ApnsTransport): Promise<NativePushResult> {
  const alert = () => postApns(config, target.token, apnsRequest(target, m, config.bundleId, o), transport);
  const rings = m.kind === "call";
  // It stopped ringing by itself: told again, iOS would show the call for a moment.
  if (!rings && m.call && target.call_done === m.call.callId) return m.kind === "call-ended" ? { ok: true, gone: false, status: 200, alerted: false } : alert();
  if (!m.call || !ringsByItself(target) || !(rings || o.rung?.has(target.id))) return alert();
  const r = await postApns(config, target.voip_token!, voipRequest(m.call, config.bundleId), transport).catch((error): NativePushResult => {
    console.error("call push failed", error instanceof Error ? error.message : "error");
    return { ok: false, gone: false, status: 0 };
  });
  const voip = { ok: r.ok, gone: r.gone };
  if (rings ? r.ok : m.kind === "call-ended") return { ...r, gone: false, alerted: false, rang: rings, voip };
  return { ...(await alert()), voip };
}

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
let fcmAccess: { for: FcmConfig; until: number; token: Promise<string> } | null = null;

/** Google's access token for sending (an hour; kept until 5 minutes before it ends). */
function fcmToken(config: FcmConfig, fetchImpl: typeof fetch, now = Date.now()): Promise<string> {
  if (fcmAccess && fcmAccess.for === config && now < fcmAccess.until) return fcmAccess.token;
  const iat = Math.floor(now / 1000);
  const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64u(JSON.stringify({ iss: config.clientEmail, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: GOOGLE_TOKEN_URL, iat, exp: iat + 3600 }));
  const assertion = `${head}.${claims}.${b64u(sign("sha256", Buffer.from(`${head}.${claims}`), config.key))}`;
  const token = (async () => {
    const res = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string };
    if (!res.ok || !json.access_token) throw new Error(`Google refused the Firebase service account (${res.status})`);
    return json.access_token;
  })();
  const mine = { for: config, until: now + 55 * 60_000, token };
  fcmAccess = mine;
  token.catch(() => {
    if (fcmAccess === mine) fcmAccess = null;
  });
  return token;
}

type FcmError = { error?: { status?: string; message?: string; details?: { errorCode?: string }[] } };

async function sendFcm(config: FcmConfig, target: NativeTarget, m: PushMessage, o: NativeSendOptions, fetchImpl: typeof fetch): Promise<NativePushResult> {
  const token = await fcmToken(config, fetchImpl);
  const byItself = !!m.kind && !!m.call && ringsByItself(target);
  const res = await fetchImpl(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`, {
    method: "POST",
    redirect: "error",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(byItself ? fcmCallRequest(target, { ...m, call: m.call! }, o) : fcmRequest(target, m, o)),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.ok) return { ok: true, gone: false, status: res.status, rang: byItself && m.kind === "call" };
  const { error } = (await res.json().catch(() => ({}))) as FcmError;
  const code = error?.details?.find((d) => d.errorCode)?.errorCode ?? error?.status ?? "";
  if (res.status === 401) fcmAccess = null;
  // INVALID_ARGUMENT is also what a mistake of ours gives, so it's the token's fault only when Google says so.
  const gone = code === "UNREGISTERED" || code === "SENDER_ID_MISMATCH" || (code === "INVALID_ARGUMENT" && /registration token/i.test(error?.message ?? ""));
  if (!gone) console.error("FCM refused a push", res.status, code);
  return { ok: false, gone, status: res.status, reason: code };
}

export type NativeSender = {
  /** Null when this phone's side isn't set up: not sent, and nothing to record. Never throws. */
  send: (target: NativeTarget, message: PushMessage, opts?: NativeSendOptions) => Promise<NativePushResult | null>;
  close: () => void;
};

/** Sends a batch to phones; call `close()` at the end (it lets go of the connection to Apple). */
export function nativeSender(opts: { fetch?: typeof fetch; apns?: ApnsTransport } = {}): NativeSender {
  const http2 = opts.apns ? null : http2Transport();
  return {
    async send(target, message, o = {}) {
      try {
        if (target.provider === "apns") {
          const config = apnsConfig();
          return config ? await sendApns(config, target, message, o, opts.apns ?? http2!.send) : null;
        }
        const config = fcmConfig();
        return config ? await sendFcm(config, target, message, o, opts.fetch ?? fetch) : null;
      } catch (error) {
        console.error("phone push failed", target.provider, error instanceof Error ? error.message : "error");
        return { ok: false, gone: false, status: 0 };
      }
    },
    close: () => http2?.close(),
  };
}
