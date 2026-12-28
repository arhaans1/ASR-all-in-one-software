import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { agencyAppOrigin, agencyEmailBrand } from "./agency-domain";
import { invitePhone } from "./invite-phone";
import { ensureInvitedAccount, whatsAppSignInEnabled } from "./login-otp";
import { invitationEmail, sendPlatformEmail, welcomeEmail, type PlatformEmail } from "./platform-email";
import { INVITE_VALID_DAYS } from "./team";

/**
 * Adding people without an "Accept invitation" step (docs/ARCHITECTURE.md "Adding people"). inviteToAgency,
 * inviteToSubAccount and createClientAccount write the invitation as the person adding (RLS, seats and role checks);
 * activateAdded then makes the Supabase account if the email has none and puts the person on the team at once.
 */

/** Where the phone typed for them ended up. */
export type AddedPhone =
  /** Signs them in with a WhatsApp code from now on. */
  | "linked"
  /** Another account signs in with it, so it was left there. */
  | "taken"
  /** They had an account already: they confirm the number themselves (My profile). */
  | "unconfirmed";

export type AddedPerson =
  | { status: "active"; phone: AddedPhone; emailed: boolean }
  /** The account couldn't be made just now: a normal invitation, accepted through `link`. */
  | { status: "invited"; link: string; emailed: boolean };

/** app.activate_invitation: only the person who just made the invitation. */
export async function activateInvitation(tx: UserTx, token: string): Promise<"active" | "no_account" | "not_staff" | "already"> {
  const [r] = await tx.execute<{ r: "active" | "no_account" | "not_staff" | "already" }>(sql`select app.activate_invitation(${token}) as r`);
  return r!.r;
}

/** app.finish_added_user (app_service): fills in the added person's name and phone where they have none. */
export async function finishAddedUser(tx: UserTx, p: { token: string; name: string | null; phone: string | null }): Promise<AddedPhone> {
  const [r] = await tx.execute<{ r: AddedPhone }>(sql`select app.finish_added_user(${p.token}, ${p.name}, ${p.phone}) as r`);
  return r!.r;
}

export async function activateAdded(p: {
  /** From inviteToAgency, inviteToSubAccount or createClientAccount, moments ago. */
  token: string;
  email: string;
  phone: string;
  name?: string | null;
  agency: { name: string; branding?: Record<string, unknown> | null };
  /** The client account's name; null for the agency's own team. */
  accountName: string | null;
  /** Who added them, for the email. */
  addedBy: string | null;
  /** The app's address for this agency (its own app domain, else the platform's). */
  origin: string;
  /** A new agency's owner hears from ASR Media Pro, not from their own empty agency. */
  platformEmail?: boolean;
  /** Runs as the person adding them. */
  asUser: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
  /** Runs as app_service. */
  asService: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  send?: (m: PlatformEmail) => Promise<string | null>;
}): Promise<AddedPerson> {
  const env = p.env ?? process.env;
  const email = p.email.trim().toLowerCase();
  const name = p.name?.trim() || null;
  const phone = invitePhone().safeParse(p.phone).data ?? null;
  const brand = p.platformEmail ? null : agencyEmailBrand(p.agency.name, p.agency.branding);
  const deliver = async (m: PlatformEmail) => {
    try {
      return !!(await (p.send ?? sendPlatformEmail)(m));
    } catch (error) {
      console.error("team email failed", error);
      return false;
    }
  };

  let active = false;
  try {
    await ensureInvitedAccount(email, env, p.fetch ?? fetch, name);
    active = (await p.asUser((tx) => activateInvitation(tx, p.token))) === "active";
  } catch (error) {
    // The invitation stays open, so they can still join with its link.
    console.error("adding a person without an invitation failed", error);
  }
  if (!active) {
    const link = `${p.origin}/invite/${p.token}`;
    const m = invitationEmail({ to: email, link, agencyName: p.agency.name, accountName: p.accountName, invitedBy: p.addedBy, validDays: INVITE_VALID_DAYS, brand });
    return { status: "invited", link, emailed: await deliver(m) };
  }

  const added = await p.asService((tx) => finishAddedUser(tx, { token: p.token, name, phone })).catch((error): AddedPhone => {
    // They're on the team and can sign in by email; only the name and phone are missing.
    console.error("saving an added person's name and phone failed", error);
    return "unconfirmed";
  });
  const m = welcomeEmail({
    to: email,
    loginUrl: `${p.origin}/login`,
    ownApp: !!agencyAppOrigin(p.agency.branding),
    agencyName: p.agency.name,
    accountName: p.accountName,
    addedBy: p.addedBy,
    whatsapp: added === "linked" && whatsAppSignInEnabled(env),
    brand,
  });
  return { status: "active", phone: added, emailed: await deliver(m) };
}

/** What the person who added them reads: that they're in, whether the email went out, and what became of the phone. */
export function addedMessage(email: string, r: AddedPerson): string {
  if (r.status === "invited") {
    return r.emailed ? `Their account couldn't be made just now, so we emailed ${email} an invitation instead. You can also send them this link:` : "Their account couldn't be made just now. They can join with this link instead:";
  }
  const parts = [r.emailed ? `${email} was added and can sign in now. We emailed them how.` : `${email} was added and can sign in now. The welcome email couldn't be sent, so let them know.`];
  if (r.phone === "taken") parts.push("Their phone number wasn't linked: another account already signs in with it.");
  if (r.phone === "unconfirmed") parts.push("To sign in with WhatsApp codes too, they confirm their number in My profile.");
  return parts.join(" ");
}
