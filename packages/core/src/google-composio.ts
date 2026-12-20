/**
 * "Connect Google Calendar" through Composio's managed Google app, while ASR's own Google OAuth app waits for
 * Google's verification. Same pattern as Zoom: the person approves on Google's screen (it names Composio) and comes
 * back; they need no Composio account and we never hold the tokens. Once connected, calendar-sync.ts uses it for
 * busy times, booking events and Google Meet links (through Composio's proxy to Google's own Calendar API).
 *
 * Provider switch: ASR's own Google app is approved, so new connections and reconnects go through it whenever it's set
 * up (googleConnectViaComposio; GOOGLE_CALENDAR_VIA_COMPOSIO=true forces Composio). Connections already made here keep
 * working (googleViaComposio) until the person reconnects directly (the direct callback then removes this one) or
 * disconnects. A direct connection always wins when both exist; GOOGLE_CALENDAR_VIA_COMPOSIO=off stops using this path
 * altogether. Rows stay, so turning it back on needs no reconnect. Optional COMPOSIO_GOOGLE_CALENDAR_AUTH_CONFIG_ID
 * picks the auth config.
 */
import { userMeetingConnections, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { googleConnectViaComposio, googleViaComposio, oauthApp, type CalendarConnectionProvider, getMyCalendarConnection } from "./calendar-sync";
import { UserFacingError } from "./errors";
import { composioAccountState, composioFailureReason, composioLink, composioProxy, composioUserId, deleteComposioAccount, managedAuthConfigId, type Fetch } from "./composio";

const OFF = "Connecting Google Calendar this way isn't switched on.";
const PROVIDER = "google_calendar";
const own = (userId: string) => and(eq(userMeetingConnections.userId, userId), eq(userMeetingConnections.provider, PROVIDER));

/** The Composio-managed Google Calendar auth config (from env, found, or created once). */
export const googleCalendarAuthConfigId = (f: Fetch = fetch) => managedAuthConfigId("googlecalendar", process.env.COMPOSIO_GOOGLE_CALENDAR_AUTH_CONFIG_ID, f, OFF);

/**
 * When "Connect Google Calendar" through Composio fails because Composio's settings are broken on our side (a rejected
 * COMPOSIO_API_KEY, a missing auth config), the connect route sends the person through ASR's own Google app instead,
 * if that's set up, so they still reach Google's screen. A plain hiccup ("retry") doesn't switch apps.
 */
export const googleDirectFallback = (error: unknown, env: Record<string, string | undefined> = process.env) =>
  composioFailureReason(error) === "setup" && !!oauthApp("google", env);

/** The person's own Google Calendar connection through Composio (their own row, through RLS). */
export async function getMyComposioGoogle(tx: UserTx, userId: string) {
  const [row] = await tx
    .select({ status: userMeetingConnections.status, accountEmail: userMeetingConnections.accountEmail, lastError: userMeetingConnections.lastError, updatedAt: userMeetingConnections.updatedAt })
    .from(userMeetingConnections)
    .where(own(userId));
  return row ?? null;
}

/** Starts connecting: returns Google's approval page (via Composio); they come back to `callbackUrl`. */
export async function startComposioGoogle(tx: UserTx, userId: string, callbackUrl: string, f: Fetch = fetch) {
  if (!googleConnectViaComposio()) throw new UserFacingError(OFF);
  const link = await composioLink(await googleCalendarAuthConfigId(f), userId, callbackUrl, f, OFF);
  const [before] = await tx.select({ accountId: userMeetingConnections.externalAccountId, status: userMeetingConnections.status }).from(userMeetingConnections).where(own(userId));
  const values = { externalAccountId: link.connected_account_id, externalUserId: composioUserId(userId), status: "pending", lastError: null };
  await tx
    .insert(userMeetingConnections)
    .values({ userId, provider: PROVIDER, ...values })
    .onConflictDoUpdate({ target: [userMeetingConnections.userId, userMeetingConnections.provider], set: values });
  // A connection that never finished is replaced; an active one stays at Composio until the new one is approved.
  if (before && before.status !== "active" && before.accountId !== link.connected_account_id) await deleteComposioAccount(before.accountId, f);
  return link.redirect_url;
}

/** After Google: confirms with Composio that this person's connection is active, and notes which Google account it is. */
export async function finishComposioGoogle(tx: UserTx, userId: string, f: Fetch = fetch): Promise<"connected" | "pending" | "failed"> {
  const [row] = await tx.select({ accountId: userMeetingConnections.externalAccountId }).from(userMeetingConnections).where(own(userId));
  if (!row) return "failed";
  const state = await composioAccountState(row.accountId, userId, f);
  if (state !== "active") return state;
  // The primary calendar's id is the Google account's address.
  const email = await composioProxy({ accountId: row.accountId, composioUserId: composioUserId(userId) }, "GET", "https://www.googleapis.com/calendar/v3/calendars/primary", undefined, f)
    .then((r) => (r.status === 200 ? ((r.data as { id?: string } | null)?.id ?? null) : null))
    .catch(() => null);
  await tx
    .update(userMeetingConnections)
    .set({ status: "active", lastError: null, accountEmail: email && email.includes("@") ? email.slice(0, 200) : null })
    .where(own(userId));
  return "connected";
}

export async function disconnectMyComposioGoogle(tx: UserTx, userId: string, f: Fetch = fetch) {
  const [row] = await tx.select({ accountId: userMeetingConnections.externalAccountId }).from(userMeetingConnections).where(own(userId));
  if (!row) return;
  await deleteComposioAccount(row.accountId, f);
  await tx.delete(userMeetingConnections).where(own(userId));
}

export type MyCalendarConnections = {
  /** The connection bookings use: direct first, then Google through Composio while those are used. */
  active: CalendarConnectionProvider | null;
  accountEmail: string | null;
  lastError: string | null;
  direct: Awaited<ReturnType<typeof getMyCalendarConnection>>;
  composioGoogle: Awaited<ReturnType<typeof getMyComposioGoogle>>;
  /** Whether a new "Connect Google Calendar" (or a reconnect) goes through Composio right now (else ASR's own Google app). */
  composioEnabled: boolean;
  /** Whether a Google Calendar already connected through Composio is used (busy times, events, Meet links). */
  composioInUse: boolean;
};

/** A person's calendar connections (their own rows, through RLS) and which one is used. */
export async function getMyCalendarConnections(tx: UserTx, userId: string): Promise<MyCalendarConnections> {
  const direct = await getMyCalendarConnection(tx, userId);
  const composioGoogle = await getMyComposioGoogle(tx, userId);
  const composioEnabled = googleConnectViaComposio();
  const composioInUse = googleViaComposio();
  const base = { direct, composioGoogle, composioEnabled, composioInUse };
  if (direct) return { active: direct.provider === "google" ? "google_direct" : "microsoft", accountEmail: direct.accountEmail, lastError: direct.lastError, ...base };
  if (composioInUse && composioGoogle?.status === "active") return { active: "composio_google", accountEmail: composioGoogle.accountEmail, lastError: composioGoogle.lastError, ...base };
  return { active: null, accountEmail: null, lastError: null, ...base };
}
