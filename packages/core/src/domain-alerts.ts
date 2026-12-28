import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { agencyAppOrigin, agencyEmailBrand } from "./agency-domain";
import type { PlatformEmail } from "./platform-email";

// "Domain needs attention" (docs/FUNNELS.md "Connecting a domain", migration 1532): when a client domain's certificate
// can't be issued without someone's help, the agency's own address and its alert emails are emailed once.

type DueDomainAlert = {
  domain_id: string;
  hostname: string;
  purpose: string;
  status_detail: string | null;
  sub_account_id: string;
  account_name: string;
  agency_id: string;
  agency_name: string;
  branding: Record<string, unknown> | null;
  emails: string[] | null;
};

/** The email for one recipient: which client, which domain, what's wrong in plain words, and a link to its page. */
export function domainSslAlertEmail(r: Pick<DueDomainAlert, "hostname" | "purpose" | "status_detail" | "sub_account_id" | "account_name" | "agency_name"> & { branding?: Record<string, unknown> | null }, to: string, origin: string | null): PlatformEmail {
  const link = origin ? `${origin}/s/${r.sub_account_id}/${r.purpose === "portal" ? "learning/domain" : "pages/domains"}` : null;
  return {
    to,
    subject: `${r.account_name}: ${r.hostname} needs attention`,
    text: [
      `${r.hostname}, a domain of ${r.account_name}, isn't live yet: its SSL certificate (the padlock visitors see) couldn't be issued.`,
      r.status_detail ?? "",
      link ? `Open the domain's page: ${link}` : "",
      `Sent to ${r.agency_name}'s own address and its alert emails (Agency settings → Alert emails).`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    fromName: r.agency_name,
    brand: agencyEmailBrand(r.agency_name, r.branding),
  };
}

/** The jobs tick (withService): emails each domain that newly needs someone, once, however the problem was found. */
export async function runDomainSslAlerts(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  opts: { send?: (m: PlatformEmail) => Promise<unknown>; origin?: string | null; limit?: number } = {},
): Promise<{ domains: number; sent: number; failed: number }> {
  const due = await run((tx) => tx.execute<DueDomainAlert>(sql`select * from app.domain_ssl_alerts_claim(${opts.limit ?? 20}::int)`));
  if (!due.length) return { domains: 0, sent: 0, failed: 0 };
  const send = opts.send ?? ((m: PlatformEmail) => import("./platform-email").then((pe) => pe.sendPlatformEmail(m)));
  const fallback = opts.origin === undefined ? (await import("./trigger-links")).appOrigin() : opts.origin;
  let sent = 0;
  let failed = 0;
  for (const r of due) {
    const origin = agencyAppOrigin(r.branding) ?? fallback;
    for (const to of r.emails ?? []) {
      try {
        await send(domainSslAlertEmail(r, to, origin));
        sent++;
      } catch (error) {
        failed++;
        console.error("domain alert email failed", r.domain_id, error instanceof Error ? error.message : "error");
      }
    }
  }
  return { domains: due.length, sent, failed };
}
