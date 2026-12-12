/** The person's own profile on "My profile" (/account): name in `profiles`, phone and time zone in their preferences. */
import { messagingChannels, profiles, type UserTx } from "@asr/db";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";
import { getPreferences, savePreferences } from "./preferences";

export const MY_NAME_MAX = 100;

/** A real IANA time zone the runtime knows (e.g. "Asia/Kolkata"). */
export function isTimeZone(zone: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]{1,63}$/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const myProfileInput = z.object({
  fullName: z
    .string()
    .transform((v) => v.replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1, "Enter your name").max(MY_NAME_MAX, `Keep your name to ${MY_NAME_MAX} characters`)),
  phone: z
    .string()
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .refine((v) => v === "" || (/^\+?[0-9 ()-]{6,24}$/.test(v) && v.replace(/\D/g, "").length >= 6), "Enter a phone number with digits only (a + at the start is fine)"),
  timeZone: z
    .string()
    .trim()
    .refine((v) => v === "" || isTimeZone(v), "Pick a time zone from the list, for example Asia/Kolkata"),
});
export type MyProfileInput = z.input<typeof myProfileInput>;

export type MyProfile = { fullName: string; email: string; phone: string; timeZone: string };

/** The signed-in person's profile (their own row only). */
export async function getMyProfileDetails(tx: UserTx, userId: string): Promise<MyProfile> {
  const [[row], prefs] = await Promise.all([
    tx.select({ fullName: profiles.fullName, email: profiles.email }).from(profiles).where(eq(profiles.id, sql`(select auth.uid())`)),
    getPreferences(tx, userId),
  ]);
  return {
    fullName: row?.fullName ?? "",
    email: row?.email ?? "",
    phone: typeof prefs.phone === "string" ? prefs.phone : "",
    timeZone: typeof prefs.timeZone === "string" ? prefs.timeZone : "",
  };
}

/** Saves name (profiles_update: only their own row), phone and time zone (their preferences). */
export async function saveMyProfile(tx: UserTx, userId: string, input: MyProfileInput): Promise<void> {
  const d = myProfileInput.parse(input);
  const rows = await tx
    .update(profiles)
    .set({ fullName: d.fullName })
    .where(eq(profiles.id, sql`(select auth.uid())`))
    .returning({ id: profiles.id });
  if (!rows.length) throw new UserFacingError("Couldn't save your profile. Sign in again and retry.");
  await savePreferences(tx, userId, { phone: d.phone, timeZone: d.timeZone });
}

export type MyMailbox = { subAccountId: string; sending: string | null; inbox: string | null; problem: boolean };

/**
 * The mailboxes connected in the accounts whose Conversations they can open (RLS: messaging_channels_select), for
 * My profile → Email: your own SMTP account for sending and the mailbox read into the inbox (IMAP). Built-in email
 * needs no mailbox, so an account may have neither.
 */
export async function listMyMailboxes(tx: UserTx): Promise<MyMailbox[]> {
  const rows = await tx
    .select({ subAccountId: messagingChannels.subAccountId, kind: messagingChannels.kind, address: messagingChannels.address, lastError: messagingChannels.lastError })
    .from(messagingChannels)
    .where(inArray(messagingChannels.kind, ["email", "imap"]));
  const by = new Map<string, MyMailbox>();
  for (const r of rows) {
    const m = by.get(r.subAccountId) ?? { subAccountId: r.subAccountId, sending: null, inbox: null, problem: false };
    if (r.kind === "email") m.sending = r.address;
    else m.inbox = r.address;
    if (r.lastError) m.problem = true;
    by.set(r.subAccountId, m);
  }
  return [...by.values()];
}
