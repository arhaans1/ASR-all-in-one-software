/**
 * Push notifications on people's devices (docs/PUSH.md): the browser or installed app asks for permission, we save its
 * push address, and the every-minute tick sends team alerts and contacts' new messages (webhooks send those at once too).
 *
 * Sending is plain Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm encryption (RFC 8291), done with
 * node:crypto, so no push provider or SDK is involved and it costs nothing. The VAPID key pair lives in the app's
 * environment (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY, base64url, as `pushVapidKeys()` makes them); without it push is
 * off and the settings page says so.
 */
import { notificationType, type PushSound } from "./notification-types";
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";
import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";
import { agencyAppBrand, appIconPath, platformAppBrand } from "./app-brand";
import { UserFacingError } from "./errors";
import { nativePushReady, nativeSender, type ApnsTransport, type NativeCallPayload, type NativePlatform, type NativeTarget } from "./push-native";

export type PushSubscriptionKeys = { endpoint: string; p256dh: string; auth: string };
/**
 * `kind` tells the service worker how to show it: "call" rings (Answer / Decline, vibration, stays on screen),
 * "missed-call" replaces the ring with a normal notification, "call-ended" replaces it quietly and closes it.
 */
export type PushKind = "call" | "missed-call" | "call-ended";
/**
 * `topic` (chat and DM messages) names the Client Hub / Team Chat topic the message is in, so a device that's showing
 * that topic in a visible, focused window can skip it (public/sw.js); every other device still shows it.
 */
/**
 * `icon` (an app path, e.g. `/api/app-icon?…`) is the agency's own icon for pushes about its screens (pushIcons), so a
 * white-label agency's people see its logo; without one the service worker shows ASR Media Pro's.
 */
export type PushMessage = { title: string; body: string; link?: string | null; tag?: string | null; kind?: PushKind | null; topic?: string | null; icon?: string | null;
  /** For phones with the app (push-native.ts): which Android channel it's in, and a call's details. Browsers ignore both. */
  category?: "message" | "announcement" | null; call?: NativeCallPayload | null;
  /** Phones with the app play this sound instead of the ordinary one. */
  sound?: PushSound | null };
/** One place a person's push goes: a browser or installed web app, or a phone with the ASR CRM app (app.push_targets). */
export type PushTarget = PushSubscriptionKeys | NativeTarget;
export type PushDevice = { id: string; label: string; /** A phone with the ASR CRM app, not a browser. */ app: boolean; createdAt: string; lastSentAt: string | null };

const b64u = (b: Buffer) => b.toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");

/** The browsers' push services. We post to the saved address, so nothing else is accepted (same rule as app.push_endpoint_ok). */
const PUSH_HOST = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com|[a-z0-9.-]+\.push\.apple\.com)$/;

export function pushEndpointOk(endpoint: string): boolean {
  if (endpoint.length > 1000) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && !u.port && !u.username && !u.password && PUSH_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

/** The app's VAPID public key for the browser's subscribe call, or null when push isn't set up. */
export function pushPublicKey(): string | null {
  const pub = process.env.VAPID_PUBLIC_KEY?.trim();
  return pub && process.env.VAPID_PRIVATE_KEY?.trim() ? pub : null;
}

/** Whether any push can be sent: to browsers (VAPID keys), or to phones with the app (APNs or FCM keys). */
export function pushEnabled(): boolean {
  return !!pushPublicKey() || nativePushReady();
}

/** A new VAPID key pair (base64url), for setting VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY once. */
export function pushVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

function vapidKey(publicKey: string, privateKey: string): KeyObject {
  const pub = fromB64u(publicKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID_PUBLIC_KEY isn't an uncompressed P-256 key");
  return createPrivateKey({ key: { kty: "EC", crv: "P-256", x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)), d: privateKey }, format: "jwk" });
}

/** The VAPID Authorization header for one push service (RFC 8292): a 12-hour ES256 token for its origin. */
export function vapidAuthorization(endpoint: string, keys: { publicKey: string; privateKey: string; subject: string }, now = Date.now()): string {
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: keys.subject })));
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key: vapidKey(keys.publicKey, keys.privateKey), dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${keys.publicKey}`;
}

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

/** Encrypts a payload for one device (RFC 8291, aes128gcm, one record). `salt` and `serverKeys` are for tests. */
export function encryptPushPayload(sub: { p256dh: string; auth: string }, payload: Buffer, opts: { salt?: Buffer; serverPrivateKey?: Buffer } = {}): Buffer {
  const uaPublic = fromB64u(sub.p256dh);
  const authSecret = fromB64u(sub.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error("bad subscription keys");
  const ecdh = createECDH("prime256v1");
  if (opts.serverPrivateKey) ecdh.setPrivateKey(opts.serverPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]));
  const salt = opts.salt ?? randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

export type WebPushResult = { ok: boolean; gone: boolean; status: number };

/** Sends one notification to one device. Never throws for the service's answer; `gone` means remove the device. */
export async function sendPush(sub: PushSubscriptionKeys, message: PushMessage, opts: { fetch?: typeof fetch; ttl?: number; urgency?: "normal" | "high" } = {}): Promise<WebPushResult> {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) throw new Error("Push notifications aren't set up (VAPID keys).");
  if (!pushEndpointOk(sub.endpoint)) return { ok: false, gone: true, status: 0 };
  const subject = process.env.VAPID_SUBJECT?.trim() || (await import("./trigger-links")).appOrigin() || "https://example.com";
  const payload = Buffer.from(JSON.stringify({ title: message.title.slice(0, 200), body: message.body.slice(0, 300), link: message.link ?? null, tag: message.tag ?? null, ...(message.kind ? { kind: message.kind } : {}), ...(message.topic ? { topic: message.topic } : {}), ...(message.icon ? { icon: message.icon } : {}) }));
  const res = await (opts.fetch ?? fetch)(sub.endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: vapidAuthorization(sub.endpoint, { publicKey, privateKey, subject }),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(opts.ttl ?? 86_400),
      urgency: opts.urgency ?? "normal",
    },
    body: new Uint8Array(encryptPushPayload(sub, payload)),
    signal: AbortSignal.timeout(10_000),
  });
  return { ok: res.ok, gone: res.status === 404 || res.status === 410, status: res.status };
}

// ── Every device at once (withService) ───────────────────────────────────────────────────────────────────────────

export type PushTransports = { fetch?: typeof fetch; apns?: ApnsTransport };
export type PushJob = { subs: PushTarget[] | null; message: PushMessage; ttl?: number; urgency?: "normal" | "high" };

/**
 * Sends each job to all its devices, browsers and phones alike, and records what each one answered (app.push_sent,
 * app.native_push_sent), so the ones that are gone aren't tried again. `run` is withService. A side whose keys aren't
 * set up is skipped. Every push the app sends goes through here. `rung` gathers the phones now ringing by themselves for
 * a call; pass the same set with the push that ends it.
 */
export async function deliverPushes(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  jobs: PushJob[],
  opts: PushTransports & { deadline?: number; rung?: Set<string> } = {},
): Promise<{ sent: number; removed: number }> {
  const web = !!pushPublicKey();
  const native = nativeSender(opts);
  const webOutcomes: { endpoint: string; ok: boolean; gone: boolean }[] = [];
  const nativeOutcomes: { id: string; ok: boolean; gone: boolean; counts: boolean }[] = [];
  const voipOutcomes: { id: string; token: string; ok: boolean; gone: boolean }[] = [];
  // What each phone's badge went up by in this batch.
  const badges = new Map<string, number>();
  const gone = new Set<string>();
  try {
    for (const { subs, message, ttl, urgency } of jobs) {
      if (opts.deadline && Date.now() > opts.deadline) break;
      await Promise.all(
        (subs ?? []).map(async (s) => {
          if ("native" in s) {
            if (gone.has(s.id)) return;
            // A ring isn't something unread; the missed call after it is.
            const counts = message.kind !== "call" && message.kind !== "call-ended";
            const added = badges.get(s.id) ?? 0;
            const r = await native.send({ ...s, badge: s.badge + added }, message, { ttl, counts, rung: opts.rung });
            if (!r) return;
            if (r.rang) opts.rung?.add(s.id);
            if (r.voip) voipOutcomes.push({ id: s.id, token: s.voip_token!, ...r.voip });
            if (r.alerted === false) return;
            if (r.ok && counts) badges.set(s.id, added + 1);
            if (r.gone) gone.add(s.id);
            nativeOutcomes.push({ id: s.id, ok: r.ok, gone: r.gone, counts });
          } else if (web) {
            const r = await sendPush(s, message, { fetch: opts.fetch, ttl, urgency }).catch((error) => {
              console.error("push failed", error instanceof Error ? error.message : "error");
              return { ok: false, gone: false, status: 0 };
            });
            webOutcomes.push({ endpoint: s.endpoint, ok: r.ok, gone: r.gone });
          }
        }),
      );
    }
  } finally {
    native.close();
  }
  if (webOutcomes.length || nativeOutcomes.length || voipOutcomes.length) {
    await run(async (tx) => {
      for (const o of webOutcomes) await tx.execute(sql`select app.push_sent(${o.endpoint}, ${o.ok}, ${o.gone})`);
      for (const o of nativeOutcomes) await tx.execute(sql`select app.native_push_sent(${o.id}::uuid, ${o.ok}, ${o.gone}, ${o.counts})`);
      for (const o of voipOutcomes) await tx.execute(sql`select app.native_voip_sent(${o.id}::uuid, ${o.token}, ${o.ok}, ${o.gone})`);
    });
  }
  // A phone that got both (a missed call) counts once.
  const alerted = new Set(nativeOutcomes.map((o) => o.id));
  const all = [...webOutcomes, ...nativeOutcomes, ...voipOutcomes.filter((o) => !alerted.has(o.id)).map((o) => ({ ok: o.ok, gone: false }))];
  return { sent: all.filter((o) => o.ok).length, removed: all.filter((o) => o.gone).length };
}

// ── The signed-in person's devices (asUser) ──────────────────────────────────────────────────────────────────────

const LABEL = /^(.{1,80})$/s;

/** Saves this browser or installed app for push (app.push_subscribe). */
export async function savePushDevice(tx: UserTx, input: { endpoint: string; p256dh: string; auth: string; label?: string | null }): Promise<string> {
  if (!pushEndpointOk(input.endpoint)) throw new UserFacingError("This browser's push service isn't supported.");
  const label = (input.label ?? "").trim().replace(/\s+/g, " ");
  const [row] = await tx.execute<{ id: string }>(
    sql`select app.push_subscribe(${input.endpoint}, ${input.p256dh}, ${input.auth}, ${LABEL.test(label) ? label : "This device"}) as id`,
  );
  return row!.id;
}

export async function listPushDevices(tx: UserTx): Promise<PushDevice[]> {
  const rows = await tx.execute<{ id: string; label: string; app: boolean; created_at: string; last_sent_at: string | null }>(sql`
    select id, label, false as app, created_at, last_sent_at from public.push_subscriptions
    union all
    select id, case platform when 'ios' then 'ASR CRM app on iPhone' else 'ASR CRM app on Android' end, true, created_at, last_sent_at
    from public.device_push_tokens where disabled_at is null
    order by created_at desc`);
  return rows.map((r) => ({ id: r.id, label: r.label, app: r.app, createdAt: new Date(r.created_at).toISOString(), lastSentAt: r.last_sent_at ? new Date(r.last_sent_at).toISOString() : null }));
}

/** Removes one of the person's devices (by id), or the one with this push address (turning push off in this browser). */
export async function removePushDevice(tx: UserTx, by: { id: string } | { endpoint: string }): Promise<boolean> {
  if ("endpoint" in by) return (await tx.execute(sql`delete from public.push_subscriptions where endpoint = ${by.endpoint} returning id`)).length > 0;
  if ((await tx.execute(sql`delete from public.push_subscriptions where id = ${by.id} returning id`)).length > 0) return true;
  return (await tx.execute(sql`delete from public.device_push_tokens where id = ${by.id} returning id`)).length > 0;
}

/**
 * Saves the phone the ASR CRM app runs on (app.device_push_register), each time the app opens: it also puts the badge
 * back to 0. `deviceId` names this install, so a new token replaces its old one.
 */
export async function registerNativeDevice(
  tx: UserTx,
  input: { platform: NativePlatform; token: string; deviceId?: string | null; appVersion?: string | null; voipToken?: string | null; /** NATIVE_CALLS_VERSION the app has; 0 for one that shows ordinary notifications. */ callVersion?: number | null },
): Promise<string> {
  const [row] = await tx.execute<{ id: string }>(
    sql`select app.device_push_register(${input.platform}, ${input.token}, ${input.deviceId ?? null}, ${input.appVersion ?? null}, ${input.voipToken ?? null}, ${input.callVersion ?? 0}::int) as id`,
  );
  return row!.id;
}

/** This phone answered or declined the call itself: the push that stops the ringing leaves it out. */
export async function markNativeCallDone(tx: UserTx, deviceId: string, callId: string): Promise<void> {
  await tx.execute(sql`select app.device_call_done(${deviceId}, ${callId}::uuid)`);
}

/** Stops push to this install of the app for the signed-in person (signing out, or turning it off). */
export async function unregisterNativeDevice(tx: UserTx, deviceId: string): Promise<boolean> {
  return (await tx.execute(sql`delete from public.device_push_tokens where device_id = ${deviceId} returning id`)).length > 0;
}

/** "Send a test notification": to every device of the signed-in person; returns how many it reached. */
export async function sendTestPush(tx: UserTx, opts: PushTransports = {}): Promise<{ sent: number; devices: number }> {
  if (!pushEnabled()) throw new UserFacingError("Notifications aren't set up on this server yet.");
  const subs = await tx.execute<PushSubscriptionKeys & { id: string }>(sql`select id, endpoint, p256dh, auth from public.push_subscriptions`);
  const phones = await tx.execute<Omit<NativeTarget, "native">>(
    sql`select id, platform, push_provider as provider, token, badge_count as badge from public.device_push_tokens where disabled_at is null`,
  );
  const message: PushMessage = { title: "Notifications are on", body: "You'll get contacts' new messages and team alerts here.", link: "/account/notifications", tag: "test" };
  let sent = 0;
  if (pushPublicKey()) {
    for (const s of subs) {
      const r = await sendPush(s, message, opts).catch(() => null);
      if (r?.ok) sent++;
      if (r?.gone) await tx.execute(sql`delete from public.push_subscriptions where id = ${s.id}`);
    }
  }
  const native = nativeSender(opts);
  try {
    for (const p of phones) {
      const r = await native.send({ ...p, native: true }, message, { counts: false });
      if (r?.ok) sent++;
      if (r?.gone) await tx.execute(sql`delete from public.device_push_tokens where id = ${p.id}`);
    }
  } finally {
    native.close();
  }
  return { sent, devices: subs.length + phones.length };
}

// ── The agency's own icon (withService) ──────────────────────────────────────────────────────────────────────────

const SCOPE = /^\/(agency|s)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[/?#]|$)/i;
const scopeOf = (link: string | null | undefined) => {
  const m = link ? SCOPE.exec(link) : null;
  return m ? { key: `${m[1]}:${m[2]!.toLowerCase()}`, kind: m[1] as "agency" | "s", id: m[2]!.toLowerCase() } : null;
};
type IconBrandRow = { name: string | null; logo_url: string | null; primary_color: string | null };
export type PushIconOf = (link: string | null | undefined) => string | null;

/**
 * The notification icon for each push link (docs/PUSH.md "Look"): the agency's own app icon (the installed app's,
 * GET /api/app-icon) when the link is on its screens (`/agency/<id>/…`, or `/s/<client account>/…` of one of its
 * clients) and it has its own logo; null otherwise (the service worker then shows ASR Media Pro's). `tx` is withService
 * (app.auth_email_brand, app.sub_account_email_brands). Never throws: a lookup that fails just means no icon.
 */
export async function pushIcons(tx: UserTx, links: (string | null | undefined)[]): Promise<PushIconOf> {
  const icons = new Map<string, string | null>();
  try {
    const platform = platformAppBrand();
    const iconOf = (r: IconBrandRow) => {
      const brand = agencyAppBrand({ name: r.name ?? "", branding: { logoUrl: r.logo_url, primaryColor: r.primary_color } });
      return brand.logoPath && brand.logoPath !== platform.logoPath ? appIconPath(brand, "192") : null;
    };
    const scopes = [...new Map(links.map(scopeOf).filter((x) => !!x).map((x) => [x.key, x])).values()];
    for (const a of scopes.filter((x) => x.kind === "agency")) {
      const [r] = await tx.execute<IconBrandRow>(sql`select name, logo_url, primary_color from app.auth_email_brand(null::uuid, '', ${a.id}::uuid)`);
      icons.set(a.key, r ? iconOf(r) : null);
    }
    const subs = scopes.filter((x) => x.kind === "s").map((x) => x.id);
    if (subs.length) {
      const rows = await tx.execute<IconBrandRow & { sub_account_id: string }>(sql`select sub_account_id, name, logo_url, primary_color from app.sub_account_email_brands(${`{${subs.join(",")}}`}::uuid[])`);
      for (const r of rows) icons.set(`s:${r.sub_account_id}`, iconOf(r));
    }
  } catch (error) {
    console.error("push icons failed", error instanceof Error ? error.message : "error");
  }
  return (link) => {
    const scope = scopeOf(link);
    return (scope && icons.get(scope.key)) ?? null;
  };
}

/** pushIcons in its own withService step; no icons at all when that fails. */
export async function pushIconsVia(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, links: (string | null | undefined)[]): Promise<PushIconOf> {
  return run((tx) => pushIcons(tx, links)).catch((): PushIconOf => () => null);
}

// ── The every-minute tick (withService) ──────────────────────────────────────────────────────────────────────────

type DuePush = { kind: "alert" | "message"; user_id: string; title: string; body: string; link: string | null; tag: string | null; subs: PushTarget[] | null; /** An alert's type, and whether the person wants its own sound. */ type?: string | null; sound?: boolean | null };

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type PushTally = { notifications: number; sent: number; removed: number };

async function deliverDue(run: Run, due: DuePush[], opts: PushTransports & { deadline?: number }): Promise<PushTally> {
  const iconOf = due.length ? await pushIconsVia(run, due.map((d) => d.link)) : () => null;
  const jobs = due.map((d) => ({
    subs: d.subs,
    // A person is waiting for an answer: wake sleeping phones, like chat messages.
    ...(d.kind === "message" ? { urgency: "high" as const } : {}),
    // Alerts from the system and the agency share the phone's Announcements channel; contacts' messages are Messages.
    message: { title: d.title, body: d.body, link: d.link, tag: d.tag, icon: iconOf(d.link), category: d.kind === "alert" ? ("announcement" as const) : ("message" as const), sound: (d.sound !== false && d.type && notificationType(d.type)?.sound) || null },
  }));
  return { notifications: due.length, ...(await deliverPushes(run, jobs, opts)) };
}

/** Sends what app.push_due hands out. Does nothing when push isn't set up (the alerts then just stay in the app and email). */
export async function runPushNotifications(run: Run, opts: PushTransports & { limit?: number; deadline?: number } = {}): Promise<PushTally> {
  if (!pushEnabled()) return { notifications: 0, sent: 0, removed: 0 };
  return deliverDue(run, [...(await run((tx) => tx.execute<DuePush>(sql`select * from app.push_due(${opts.limit ?? 100}::int)`)))], opts);
}

/**
 * Contacts' new messages, pushed right after a webhook saved them (call it in after()): who gets them is decided in SQL
 * (app.conversation_alert_recipients; docs/PUSH.md "Who gets a contact's messages"). Never throws; the tick sends
 * whatever this missed, and each one goes out once.
 */
export async function sendConversationPushes(run: Run, opts: PushTransports & { limit?: number; deadline?: number } = {}): Promise<PushTally> {
  if (!pushEnabled()) return { notifications: 0, sent: 0, removed: 0 };
  try {
    return await deliverDue(run, [...(await run((tx) => tx.execute<DuePush>(sql`select * from app.conversation_push_claim(${opts.limit ?? 50}::int)`)))], opts);
  } catch (error) {
    console.error("conversation push failed", error instanceof Error ? error.message : "error");
    return { notifications: 0, sent: 0, removed: 0 };
  }
}
