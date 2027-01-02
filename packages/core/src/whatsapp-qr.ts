/**
 * WhatsApp (QR, unofficial): the client links their own WhatsApp by scanning a QR code, like
 * WhatsApp Web. The always-on worker (apps/wa-worker) holds the session; the app talks to it over
 * HTTP with a shared secret. Env: WHATSAPP_WORKER_URL, WHATSAPP_WORKER_SECRET.
 *
 * Not affiliated with WhatsApp: numbers used this way can be restricted by WhatsApp, especially
 * for bulk or unsolicited messages. The official Cloud API channel stays available.
 */
import { messages, messagingChannels, profiles, teamNotifications, type UserTx } from "@asr/db";
import { and, asc, desc, eq, inArray, isNotNull, isNull, notInArray, sql, type SQL } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import { encryptSecret } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";
import { NOTIFICATION_TYPES } from "./notification-types";
import { isCountryCode, normalizeStoredPhone, type CountryCode } from "./phone";
import { descNullsLast } from "./sql-order";

type Fetch = typeof fetch;
export type QrStatus = "connecting" | "qr" | "connected" | "disconnected";
export type WorkerSession = { status: QrStatus; qr: string | null; phone: string | null; error: string | null };

export function workerConfig(env: Record<string, string | undefined> = process.env) {
  const url = env.WHATSAPP_WORKER_URL?.replace(/\/+$/, "");
  const secret = env.WHATSAPP_WORKER_SECRET;
  return url && secret && secret.length >= 24 ? { url, secret } : null;
}

export const whatsappQrConfigured = () => workerConfig() !== null;

async function worker<T>(method: string, path: string, body: unknown, f: Fetch, env?: Record<string, string | undefined>, timeoutMs = 20_000): Promise<T> {
  const cfg = workerConfig(env);
  if (!cfg) throw new UserFacingError("WhatsApp (QR) isn't set up yet: the WhatsApp worker's address and secret aren't configured.");
  let res: Response;
  try {
    res = await f(`${cfg.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${cfg.secret}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new UserFacingError("Couldn't reach the WhatsApp worker. Check that it's running.");
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new UserFacingError(json.error ?? `WhatsApp worker error ${res.status}`);
  return json;
}

export const workerClient = (f: Fetch = fetch, env?: Record<string, string | undefined>) => ({
  start: (channelId: string) => worker<WorkerSession>("POST", `/sessions/${channelId}/start`, {}, f, env),
  status: (channelId: string) => worker<WorkerSession>("GET", `/sessions/${channelId}`, null, f, env),
  logout: (channelId: string) => worker<{ ok: true }>("POST", `/sessions/${channelId}/logout`, {}, f, env),
  /** to: a phone with country code, or a group id (group messages wait their turn on the worker, so a longer timeout). */
  send: (channelId: string, to: string, text: string) => worker<{ id: string }>("POST", `/sessions/${channelId}/send`, { to, text }, f, env, 60_000),
  /** Files by short-lived signed link; the worker downloads and sends each one (text = first file's caption). */
  sendFiles: async (channelId: string, to: string, text: string, files: { url: string; filename: string; contentType: string }[]) => {
    try {
      return await worker<{ id: string }>("POST", `/sessions/${channelId}/send-files`, { to, text, files }, f, env, 90_000);
    } catch (error) {
      // A worker from before file sending answers "Not found".
      if (error instanceof UserFacingError && error.message === "Not found") throw new UserFacingError("The WhatsApp worker needs an update before it can send files (deploy/wa-worker/update.sh).");
      throw error;
    }
  },
  /** The groups the linked number is in (name and member count). */
  groups: async (channelId: string) => {
    try {
      return await worker<{ groups: WorkerGroup[] }>("GET", `/sessions/${channelId}/groups`, null, f, env, 45_000);
    } catch (error) {
      // A worker from before groups answers "Not found".
      if (error instanceof UserFacingError && error.message === "Not found") throw new UserFacingError("The WhatsApp worker needs an update before it can list groups (deploy/wa-worker/update.sh).");
      throw error;
    }
  },
});

export type WorkerGroup = { jid: string; name: string; size: number };

/** Downloads an incoming QR file through the worker (it alone can open the sealed media reference). */
export async function workerMedia(channelId: string, media: { kind: string; raw: string }, maxBytes: number, f: Fetch = fetch, env?: Record<string, string | undefined>): Promise<Buffer | { tooBig: true } | { gone: true }> {
  const cfg = workerConfig(env);
  if (!cfg) throw new Error("WhatsApp worker not configured");
  const res = await f(`${cfg.url}/sessions/${channelId}/media`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.secret}`, "content-type": "application/json" },
    body: JSON.stringify({ kind: media.kind, raw: media.raw, maxBytes }),
    signal: AbortSignal.timeout(45_000),
  });
  if (res.status === 413) return { tooBig: true };
  // 404: an older worker without this route; 410: WhatsApp no longer has the file.
  if (res.status === 404 || res.status === 410) return { gone: true };
  if (!res.ok) throw new Error(`WhatsApp worker returned ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  return data.length > maxBytes ? { tooBig: true } : data;
}

// ── Numbers (several per account: docs/CONVERSATIONS.md "WhatsApp (QR) numbers") ─────────────

/** Linked numbers per account (the worker on a 1 GB server; more need a bigger one: apps/wa-worker/README.md). */
export const QR_NUMBER_LIMIT = 5;

export type QrNumber = {
  id: string;
  ownerUserId: string | null;
  ownerName: string | null;
  phone: string | null;
  status: QrStatus;
  isDefault: boolean;
  lastError: string | null;
  createdAt: Date;
  /** The country picked when it was linked: numbers saved without a +country code are sent with this one. */
  country: CountryCode | null;
  /** When it last linked, and since when it has been down (from the worker's state; ISO strings). */
  connectedAt: string | null;
  downSince: string | null;
  /** Messages from people who aren't contacts yet add them (off: those messages are dropped). */
  createContacts: boolean;
  /** Messages sent from it in the last 30 days (those this person can see). */
  sent30d: number;
};

const isoOrNull = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);

/** The number a WhatsApp (QR) message goes to: one saved without a +country code gets the line's country (if it has one). */
export function qrRecipient(to: string, country: unknown): string {
  const v = to.trim();
  if (v.startsWith("+") || !isCountryCode(country)) return to;
  return normalizeStoredPhone(v, country) ?? to;
}

const sent30d = sql<number>`(select count(*)::int from ${messages} m where m.messaging_channel_id = messaging_channels.id and m.direction = 'outbound' and m.status in ('sent', 'delivered', 'read') and m.created_at > now() - interval '30 days')`;

const ownerName = sql<string | null>`(select coalesce(nullif(p.full_name, ''), p.email) from ${profiles} p where p.id = ${messagingChannels.ownerUserId})`;

/** The account's WhatsApp (QR) numbers: the default first, then by owner. */
export async function listWhatsAppQrNumbers(tx: UserTx, subAccountId: string): Promise<QrNumber[]> {
  const rows = await tx
    .select({
      id: messagingChannels.id,
      ownerUserId: messagingChannels.ownerUserId,
      ownerName,
      address: messagingChannels.address,
      settings: messagingChannels.settings,
      isDefault: messagingChannels.isDefault,
      lastError: messagingChannels.lastError,
      createdAt: messagingChannels.createdAt,
      sent30d,
    })
    .from(messagingChannels)
    .where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, "whatsapp_qr")))
    .orderBy(desc(messagingChannels.isDefault), asc(messagingChannels.createdAt));
  return rows.map((r) => {
    const status = (["connecting", "qr", "connected", "disconnected"].includes(String(r.settings.status)) ? r.settings.status : "disconnected") as QrStatus;
    return {
      id: r.id,
      ownerUserId: r.ownerUserId,
      ownerName: r.ownerName,
      phone: /\d/.test(r.address) ? r.address : null,
      status,
      isDefault: r.isDefault,
      lastError: r.lastError,
      createdAt: r.createdAt,
      country: isCountryCode(r.settings.country) ? (r.settings.country as CountryCode) : null,
      connectedAt: isoOrNull(r.settings.connectedAt),
      downSince: isoOrNull(r.settings.downSince),
      createContacts: r.settings.createContacts === true,
      sent30d: Number(r.sent30d) || 0,
    };
  });
}

/** Whether this person may link, reconnect and remove the number (admins: any; others: their own). */
export const canManageQrNumber = (n: Pick<QrNumber, "ownerUserId">, me: { userId: string; admin: boolean }) => me.admin || n.ownerUserId === me.userId;

function qrWriteError(error: unknown): never {
  const e = (error as { cause?: { code?: string; constraint_name?: string; message?: string } }).cause ?? (error as { code?: string; constraint_name?: string; message?: string });
  if (isPermissionDenied(error)) throw new UserFacingError("You can link and remove only your own WhatsApp number. Ask an admin to change other numbers.");
  if (e?.code === "54000") throw new UserFacingError(`An account can link up to ${QR_NUMBER_LIMIT} WhatsApp (QR) numbers. More linked numbers need a bigger WhatsApp server: ask your agency.`);
  if (e?.code === "23505" && e.constraint_name === "messaging_channels_qr_owner_key") throw new UserFacingError("That team member already has a WhatsApp number here. Each person has one.");
  if (e?.code === "23514" && /owner/.test(e.message ?? "")) throw new UserFacingError("Pick someone on this account's team.");
  throw error;
}

/**
 * Starts linking a WhatsApp (QR) number; the worker then shows the QR to scan. `ownerUserId`: whose number it is
 * (null: the account's shared line; only admins add numbers for others or shared ones). Reuses that person's (or the
 * shared) line if it exists. Without options: the account's default line (or a new shared one), as before. `country`: the
 * country picked on the connect screen (saved on a new line; see setWhatsAppQrCountry for existing ones).
 */
export async function createWhatsAppQrChannel(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, opts?: { ownerUserId: string | null; country?: string | null }) {
  const country = opts?.country && isCountryCode(opts.country) ? opts.country : null;
  const base = and(eq(messagingChannels.subAccountId, scope.subAccountId), eq(messagingChannels.kind, "whatsapp_qr"));
  const [existing] = await tx
    .select({ id: messagingChannels.id })
    .from(messagingChannels)
    .where(and(base, opts === undefined ? eq(messagingChannels.isDefault, true) : opts.ownerUserId ? eq(messagingChannels.ownerUserId, opts.ownerUserId) : isNull(messagingChannels.ownerUserId)))
    .orderBy(asc(messagingChannels.createdAt))
    .limit(1);
  if (existing) {
    if (country) await setWhatsAppQrCountry(tx, scope.subAccountId, existing.id, country);
    return existing.id;
  }
  const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(messagingChannels).where(base)) as [{ n: number }];
  if (n >= QR_NUMBER_LIMIT) qrWriteError({ code: "54000" });
  try {
    const [row] = await tx
      .insert(messagingChannels)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        kind: "whatsapp_qr",
        address: "Not linked yet",
        settings: country ? { status: "connecting", country } : { status: "connecting" },
        encryptedSecret: encryptSecret("{}"),
        createdBy: scope.userId,
        ownerUserId: opts?.ownerUserId ?? null,
      })
      .returning({ id: messagingChannels.id });
    return row!.id;
  } catch (error) {
    qrWriteError(error);
  }
}

/**
 * Saves the country of an existing line (the worker keeps other settings as they are). RLS lets admins change any line;
 * for anyone else nothing changes and the line keeps the country it was linked with.
 */
export async function setWhatsAppQrCountry(tx: UserTx, subAccountId: string, channelId: string, country: string): Promise<boolean> {
  if (!isCountryCode(country)) throw new UserFacingError("Pick a country.");
  const rows = await tx
    .update(messagingChannels)
    .set({ settings: sql`${messagingChannels.settings} || jsonb_build_object('country', ${country}::text)` })
    .where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, "whatsapp_qr"), eq(messagingChannels.id, channelId)))
    .returning({ id: messagingChannels.id });
  return rows.length > 0;
}

/**
 * "Create contacts from unknown numbers" on a line (its owner or an admin; the database checks). Off, the default:
 * messages from people who aren't contacts are dropped (app.record_inbound_message). Other settings stay as they are.
 */
export async function setWhatsAppQrCreateContacts(tx: UserTx, channelId: string, on: boolean) {
  try {
    await tx.execute(sql`select app.set_whatsapp_qr_create_contacts(${channelId}::uuid, ${on}::boolean)`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only the number's owner or an admin can change this.");
    throw error;
  }
}

/** One of the account's numbers, if this person can see channels (for the QR and status). */
export async function getWhatsAppQrNumber(tx: UserTx, subAccountId: string, channelId: string): Promise<QrNumber | null> {
  if (!/^[0-9a-f-]{36}$/i.test(channelId)) return null;
  return (await listWhatsAppQrNumbers(tx, subAccountId)).find((n) => n.id === channelId) ?? null;
}

/** Removes a number (its owner or an admin; RLS decides). The default passes to another number. */
export async function removeWhatsAppQrChannel(tx: UserTx, subAccountId: string, channelId: string) {
  let rows: { id: string }[];
  try {
    rows = await tx
      .delete(messagingChannels)
      .where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, "whatsapp_qr"), eq(messagingChannels.id, channelId)))
      .returning({ id: messagingChannels.id });
  } catch (error) {
    qrWriteError(error);
  }
  if (!rows.length) throw new UserFacingError("You can remove only your own WhatsApp number. Ask an admin to remove this one.");
}

/** Makes a number the account's default (admins). */
export async function setDefaultWhatsAppQr(tx: UserTx, subAccountId: string, channelId: string) {
  const base = and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, "whatsapp_qr"));
  const [target] = await tx.select({ id: messagingChannels.id }).from(messagingChannels).where(and(base, eq(messagingChannels.id, channelId)));
  if (!target) throw new UserFacingError("That number isn't on this account.");
  try {
    await tx.update(messagingChannels).set({ isDefault: false }).where(and(base, eq(messagingChannels.isDefault, true)));
    const rows = await tx.update(messagingChannels).set({ isDefault: true }).where(and(base, eq(messagingChannels.id, channelId))).returning({ id: messagingChannels.id });
    if (!rows.length) throw new UserFacingError("Only admins choose the default number.");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins choose the default number.");
    throw error;
  }
}

/** Gives a number to a team member, or makes it the shared line (null) (admins). */
export async function setWhatsAppQrOwner(tx: UserTx, subAccountId: string, channelId: string, ownerUserId: string | null) {
  if (ownerUserId !== null && !/^[0-9a-f-]{36}$/i.test(ownerUserId)) throw new UserFacingError("Pick someone on this account's team.");
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(messagingChannels)
      .set({ ownerUserId })
      .where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, "whatsapp_qr"), eq(messagingChannels.id, channelId)))
      .returning({ id: messagingChannels.id });
  } catch (error) {
    qrWriteError(error);
  }
  if (!rows.length) throw new UserFacingError("Only admins give numbers to team members.");
}

/** The account's default WhatsApp (QR) number id, if it has one (null when the user can't see channels). */
export async function whatsAppQrChannelId(tx: UserTx, subAccountId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: messagingChannels.id })
    .from(messagingChannels)
    .where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, "whatsapp_qr")))
    .orderBy(desc(messagingChannels.isDefault), asc(messagingChannels.createdAt))
    .limit(1);
  return row?.id ?? null;
}

// ── Alerts (team_notifications) ───────────────────────────────────────────────────────────

export type TeamNotification = { id: string; kind: string; title: string; body: string; link: string | null; createdAt: Date };

const UPDATE_KINDS = NOTIFICATION_TYPES.filter((t) => t.update).map((t) => t.key);

/**
 * The signed-in person's unread alerts in this account (newest first): up to 10 alerts, then up to 10 updates (bookings,
 * forms), then up to 5 conversations with new messages from contacts, so neither ever pushes out an alert that needs fixing.
 */
export async function listTeamNotifications(tx: UserTx, subAccountId: string, userId: string): Promise<TeamNotification[]> {
  const part = (which: SQL | undefined, limit: number) =>
    tx
      .select({ id: teamNotifications.id, kind: teamNotifications.kind, title: teamNotifications.title, body: teamNotifications.body, link: teamNotifications.link, createdAt: teamNotifications.createdAt })
      .from(teamNotifications)
      .where(and(eq(teamNotifications.subAccountId, subAccountId), eq(teamNotifications.userId, userId), isNull(teamNotifications.readAt), eq(teamNotifications.inApp, true), which))
      .orderBy(descNullsLast(teamNotifications.createdAt))
      .limit(limit);
  const noChat = isNull(teamNotifications.conversationId);
  const rows = await unionAll(
    part(and(noChat, notInArray(teamNotifications.kind, UPDATE_KINDS)), 10),
    part(and(noChat, inArray(teamNotifications.kind, UPDATE_KINDS)), 10),
    part(isNotNull(teamNotifications.conversationId), 5),
  );
  const rank = (n: TeamNotification) => (n.kind === "conversation_message" ? 2 : UPDATE_KINDS.includes(n.kind) ? 1 : 0);
  return rows.sort((a, b) => rank(a) - rank(b) || b.createdAt.getTime() - a.createdAt.getTime());
}

/** Alerts about a client's onboarding answers: opening the answers is what they ask for, so that clears them. */
export const ONBOARDING_ALERT_KINDS = ["intake_submitted", "onboarding_complete"] as const;

/** The signed-in person's unread onboarding alerts in this account, for the pages that show the answers. */
export async function unreadOnboardingAlertIds(tx: UserTx, subAccountId: string, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: teamNotifications.id })
    .from(teamNotifications)
    .where(and(eq(teamNotifications.subAccountId, subAccountId), eq(teamNotifications.userId, userId), isNull(teamNotifications.readAt), inArray(teamNotifications.kind, [...ONBOARDING_ALERT_KINDS])));
  return rows.map((r) => r.id);
}

/**
 * Marks the signed-in person's own alerts read (RLS: nobody else's), for good. Alerts already read or gone are fine;
 * one that is still unread afterwards is an error, never a silent "done".
 */
export async function markTeamNotificationsRead(tx: UserTx, subAccountId: string, ids: string[]): Promise<void> {
  const valid = [...new Set(ids)].filter((id) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id));
  if (!valid.length) return;
  const unread = and(eq(teamNotifications.subAccountId, subAccountId), inArray(teamNotifications.id, valid), isNull(teamNotifications.readAt));
  const marked = await tx.update(teamNotifications).set({ readAt: new Date() }).where(unread).returning({ id: teamNotifications.id });
  if (marked.length === valid.length) return;
  const left = await tx.select({ id: teamNotifications.id }).from(teamNotifications).where(unread).limit(1);
  if (left.length) throw new UserFacingError("This alert couldn't be dismissed. Please try again.");
}

export const markTeamNotificationRead = (tx: UserTx, subAccountId: string, id: string) => markTeamNotificationsRead(tx, subAccountId, [id]);

type DueAlertEmail = { id: string; email: string; full_name: string | null; title: string; body: string; link: string | null; account_name: string };

/**
 * Every-minute tick (withService): numbers disconnected for 15 minutes alert their owner and the admins, then alerts
 * are emailed once each.
 */
export async function runTeamAlerts(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  opts: { send?: (m: { to: string; subject: string; text: string }) => Promise<unknown>; origin?: string | null; downMinutes?: number } = {},
) {
  const [down] = await run((tx) => tx.execute<{ n: number }>(sql`select app.whatsapp_qr_down_alerts(${opts.downMinutes ?? 15}::int) as n`));
  // Contacts' tasks that just became due alert whoever they're assigned to (docs/PUSH.md "Deals and tasks").
  await run((tx) => tx.execute(sql`select app.task_due_alerts(200)`)).catch((error) => console.error("task due alerts failed", error instanceof Error ? error.message : "error"));
  const send = opts.send ?? ((m: { to: string; subject: string; text: string }) => import("./platform-email").then((pe) => pe.sendPlatformEmail(m)));
  const origin = opts.origin === undefined ? (await import("./trigger-links")).appOrigin() : opts.origin;
  const due = await run((tx) => tx.execute<DueAlertEmail>(sql`select * from app.team_notifications_email_due(50)`));
  let emailed = 0;
  for (const n of due) {
    const link = origin && n.link ? `${origin}${n.link}` : null;
    const text = [`Hi ${n.full_name?.split(" ")[0] || "there"},`, "", n.body, ...(link ? ["", `Open it: ${link}`] : [])].join("\n");
    try {
      await send({ to: n.email, subject: `${n.title} (${n.account_name})`.slice(0, 200), text });
      emailed++;
    } catch (error) {
      console.error("team alert email failed", n.id, error instanceof Error ? error.message : "error");
    }
  }
  return { alerted: Number(down?.n ?? 0), emailed };
}
