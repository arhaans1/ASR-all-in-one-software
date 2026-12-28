/** The person's own profile on "My profile" (/account): name in `profiles`, phone and time zone in their preferences. */
import { messagingChannels, profiles, type UserTx } from "@asr/db";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";
import { myLoginPhone, PHONE_TAKEN } from "./login-otp";
import { normalizePhone } from "./phone";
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
  /** Left out: stays as it is. "" removes it. */
  phone: z
    .string()
    .max(40, "Enter a valid phone number.")
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .optional(),
  timeZone: z
    .string()
    .trim()
    .refine((v) => v === "" || isTimeZone(v), "Pick a time zone from the list, for example Asia/Kolkata"),
});
export type MyProfileInput = z.input<typeof myProfileInput>;

export type MyProfile = {
  fullName: string;
  email: string;
  /** Their one phone number: the one WhatsApp sign-in codes go to, else the one saved for their team ("" for none). */
  phone: string;
  /** Whether `phone` signs them in with WhatsApp codes. */
  signsIn: boolean;
  /** Another number still saved for their team (from before the two were one, or changed by an admin), else null. */
  teamPhone: string | null;
  timeZone: string;
};

const e164 = (v: string) => {
  const r = normalizePhone(v);
  return r.ok ? r.e164 : v;
};

/** The signed-in person's profile (their own row only). */
export async function getMyProfileDetails(tx: UserTx, userId: string): Promise<MyProfile> {
  const [[row], prefs, login] = await Promise.all([
    tx.select({ fullName: profiles.fullName, email: profiles.email }).from(profiles).where(eq(profiles.id, sql`(select auth.uid())`)),
    getPreferences(tx, userId),
    myLoginPhone(tx),
  ]);
  const team = typeof prefs.phone === "string" ? e164(prefs.phone.trim()) : "";
  return {
    fullName: row?.fullName ?? "",
    email: row?.email ?? "",
    phone: login?.phone ?? team,
    signsIn: !!login,
    teamPhone: login && team && team !== login.phone ? team : null,
    timeZone: typeof prefs.timeZone === "string" ? prefs.timeZone : "",
  };
}

/**
 * Saves name (profiles_update: only their own row), time zone (their preferences) and their one phone number, for their
 * team and for WhatsApp sign-in codes together (app.save_my_phone). A number someone else signs in with is refused;
 * one they already had saved for their team stays that only ("taken"), so the rest of the form still saves.
 * `signIn: false` (AI apps, which mustn't be able to give someone a way in) never touches the sign-in number.
 */
export async function saveMyProfile(tx: UserTx, userId: string, input: MyProfileInput, opts: { signIn?: boolean } = {}): Promise<"linked" | "removed" | "taken" | "unchanged"> {
  const d = myProfileInput.parse(input);
  const phone = d.phone === undefined ? null : await savePhone(tx, userId, d.phone, opts.signIn ?? true);
  const rows = await tx
    .update(profiles)
    .set({ fullName: d.fullName })
    .where(eq(profiles.id, sql`(select auth.uid())`))
    .returning({ id: profiles.id });
  if (!rows.length) throw new UserFacingError("Couldn't save your profile. Sign in again and retry.");
  await savePreferences(tx, userId, { timeZone: d.timeZone });
  return phone ?? "unchanged";
}

async function savePhone(tx: UserTx, userId: string, typed: string, signIn: boolean): Promise<"linked" | "removed" | "taken" | "unchanged"> {
  const cur = await getMyProfileDetails(tx, userId);
  const r = typed ? normalizePhone(typed) : null;
  if (r && !r.ok) {
    // An old number that was never checked: it stays, and doesn't stop the rest from being saved.
    if (typed === cur.phone) return "unchanged";
    throw new UserFacingError(r.error);
  }
  const phone = r?.ok ? r.e164 : "";
  if (!signIn) {
    if (phone === cur.phone) return "unchanged";
    if (cur.signsIn) throw new UserFacingError("That number also signs you in with WhatsApp codes, so change it yourself in the app: My profile.");
    await savePreferences(tx, userId, { phone });
    return "unchanged";
  }
  const [row] = await tx.execute<{ r: "linked" | "removed" | "taken" }>(sql`select app.save_my_phone(${phone}) as r`);
  if (row!.r === "taken" && phone !== cur.phone) throw new UserFacingError(PHONE_TAKEN);
  return row!.r;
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
