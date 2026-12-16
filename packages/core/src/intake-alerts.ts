import { agencyAlertSettings, agencySupportSettings, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { agencyAppOrigin, agencyEmailBrand } from "./agency-domain";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";
import type { PlatformEmail } from "./platform-email";

// Intake submitted alert (docs/ONBOARDING-REVAMP.md "Intake submitted alert", migrations 1214, 1215): when a client
// submits their onboarding form, the team's bell rings (a trigger) and the agency's own address plus its alert emails
// are emailed by the every-minute tick.

export const ALERT_EMAILS_MAX = 10;
const EMAIL = /^[^@\s<>,;"]+@[^@\s<>,;"]+\.[^@\s<>,;"]+$/;

export type AgencyAlertEmails = {
  /** Extra addresses that get the agency's alert emails. */
  emails: string[];
  /** The agency's own address, which always gets them: its support email, else its owners (null). */
  supportEmail: string | null;
};

export async function getAgencyAlertEmails(tx: UserTx, agencyId: string): Promise<AgencyAlertEmails> {
  const [[row], [support]] = await Promise.all([
    tx.select({ emails: agencyAlertSettings.emails }).from(agencyAlertSettings).where(eq(agencyAlertSettings.agencyId, agencyId)),
    tx.select({ email: agencySupportSettings.supportEmail }).from(agencySupportSettings).where(eq(agencySupportSettings.agencyId, agencyId)),
  ]);
  return { emails: row?.emails ?? [], supportEmail: support?.email ?? null };
}

/** Trims, lower-cases and de-duplicates the list; refuses a bad address or more than 10. */
export function cleanAlertEmails(input: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of input) {
    const e = String(raw ?? "").trim().toLowerCase();
    if (!e || out.includes(e)) continue;
    if (e.length > 254 || !EMAIL.test(e)) throw new UserFacingError(`"${String(raw).trim().slice(0, 80)}" isn't a valid email address.`);
    out.push(e);
  }
  if (out.length > ALERT_EMAILS_MAX) throw new UserFacingError(`Add at most ${ALERT_EMAILS_MAX} alert emails.`);
  return out;
}

/** Replaces the agency's alert emails (owners; RLS). Returns the saved list. */
export async function setAgencyAlertEmails(tx: UserTx, agencyId: string, input: readonly string[]): Promise<string[]> {
  const emails = cleanAlertEmails(input);
  try {
    const [row] = await tx
      .insert(agencyAlertSettings)
      .values({ agencyId, emails })
      .onConflictDoUpdate({ target: agencyAlertSettings.agencyId, set: { emails } })
      .returning({ emails: agencyAlertSettings.emails });
    return row?.emails ?? emails;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only agency owners can change the alert emails.");
    if (hasPgCode(error, "22023")) throw new UserFacingError("Check the alert emails: one isn't a valid address, or there are more than 10.");
    throw error;
  }
}

/** Adds one address (no change if it's already there). */
export async function addAgencyAlertEmail(tx: UserTx, agencyId: string, email: string): Promise<string[]> {
  const { emails } = await getAgencyAlertEmails(tx, agencyId);
  return setAgencyAlertEmails(tx, agencyId, [...emails, email]);
}

/** Removes one address (no change if it isn't there). */
export async function removeAgencyAlertEmail(tx: UserTx, agencyId: string, email: string): Promise<string[]> {
  const { emails } = await getAgencyAlertEmails(tx, agencyId);
  const drop = email.trim().toLowerCase();
  return setAgencyAlertEmails(tx, agencyId, emails.filter((e) => e !== drop));
}

type DueIntakeAlert = {
  intake_id: string;
  sub_account_id: string;
  account_name: string;
  agency_id: string;
  agency_name: string;
  branding: Record<string, unknown> | null;
  submitted_at: Date | string | null;
  emails: string[] | null;
};

/** The email for one recipient: the client finished their onboarding form, with a link to the responses. */
export function intakeAlertEmail(r: Pick<DueIntakeAlert, "account_name" | "agency_name" | "sub_account_id"> & { branding?: Record<string, unknown> | null }, to: string, origin: string | null): PlatformEmail {
  const link = origin ? `${origin}/s/${r.sub_account_id}/dashboard/onboarding?view=responses` : null;
  return {
    to,
    subject: `${r.account_name} submitted their onboarding form`,
    text: [
      `${r.account_name} has finished their onboarding form. Their answers and files are in.`,
      link ? `See their responses: ${link}` : "",
      `Sent to ${r.agency_name}'s own address and its alert emails (Agency settings → Alert emails).`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    fromName: r.agency_name,
    brand: agencyEmailBrand(r.agency_name, r.branding),
  };
}

/**
 * The jobs tick (withService): emails each newly submitted onboarding form to the agency's own address and its alert
 * emails, once. Links open the agency's own app domain once it's live.
 */
export async function runIntakeAlerts(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  opts: { send?: (m: PlatformEmail) => Promise<unknown>; origin?: string | null; limit?: number } = {},
): Promise<{ forms: number; sent: number; failed: number }> {
  const due = await run((tx) => tx.execute<DueIntakeAlert>(sql`select * from app.intake_alert_emails_claim(${opts.limit ?? 20}::int)`));
  if (!due.length) return { forms: 0, sent: 0, failed: 0 };
  const send = opts.send ?? ((m: PlatformEmail) => import("./platform-email").then((pe) => pe.sendPlatformEmail(m)));
  const fallback = opts.origin === undefined ? (await import("./trigger-links")).appOrigin() : opts.origin;
  let sent = 0;
  let failed = 0;
  for (const r of due) {
    const origin = agencyAppOrigin(r.branding) ?? fallback;
    for (const to of r.emails ?? []) {
      try {
        await send(intakeAlertEmail(r, to, origin));
        sent++;
      } catch (error) {
        failed++;
        console.error("intake alert email failed", r.intake_id, error instanceof Error ? error.message : "error");
      }
    }
  }
  return { forms: due.length, sent, failed };
}
