import { agencies, subAccounts, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { apexOfWww, dnsRecordsFor, normalizeHostname, resolveDomain, type DnsRecord } from "./domains";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";

/**
 * Agency white-label app domain (branding.appDomain, e.g. app.youragency.com): the whole app runs
 * there with the agency's own sign-in page, and invitations from the agency link to it.
 */
export type AppDomainStatus = "pending" | "active" | "error";
export type AgencyAppDomain = { hostname: string; status: AppDomainStatus; detail: string | null; records: DnsRecord[] };

/** The app's own hostnames (APP_URL, APP_HOSTNAMES and the isolated pages host): never an agency's domain. */
function appHostnames() {
  const host = (v: string | undefined) => (v ?? "").trim().replace(/^https?:\/\//, "").replace(/[/:].*$/, "").toLowerCase();
  return new Set([host(process.env.APP_URL), host(process.env.PUBLIC_PAGES_ORIGIN || process.env.NEXT_PUBLIC_PAGES_ORIGIN), ...(process.env.APP_HOSTNAMES ?? "").split(",").map((h) => h.trim().toLowerCase())].filter(Boolean));
}

/** The agency's app domain as stored in its branding, with the DNS records to add. */
export function agencyAppDomain(branding: Record<string, unknown> | null | undefined): AgencyAppDomain | null {
  const hostname = typeof branding?.appDomain === "string" ? branding.appDomain : "";
  if (!hostname) return null;
  const status = (["pending", "active", "error"] as const).find((s) => s === branding?.appDomainStatus) ?? "pending";
  const extra = Array.isArray(branding?.appDomainRecords) ? (branding.appDomainRecords as DnsRecord[]) : [];
  return { hostname, status, detail: typeof branding?.appDomainDetail === "string" ? branding.appDomainDetail : null, records: dnsRecordsFor(hostname, extra) };
}

/** Where the agency's people and clients should open the app: its own domain once it's live. */
export function agencyAppOrigin(branding: Record<string, unknown> | null | undefined): string | null {
  const d = agencyAppDomain(branding);
  return d?.status === "active" ? `https://${d.hostname}` : null;
}

function rethrow(error: unknown): never {
  if (isUniqueViolation(error)) throw new UserFacingError("That domain is already in use.");
  if (isPermissionDenied(error)) throw new UserFacingError("Only agency owners can change the app domain.");
  throw error;
}

/** Sets the agency's app domain (owners; RLS). Returns the hostname to register with the host. */
export async function setAgencyAppDomain(tx: UserTx, agencyId: string, input: string): Promise<string> {
  const hostname = normalizeHostname(input);
  if (appHostnames().has(hostname)) throw new UserFacingError("That's this app's own address. Use a domain of yours, like app.youragency.com.");
  // www.<root domain> opens a client's root domain (vercel-domains.ts): only that client's own agency can take it.
  const apex = apexOfWww(hostname);
  const owner = apex ? await resolveDomain(tx, apex) : null;
  if (owner) {
    const [own] = await tx.select({ id: subAccounts.id }).from(subAccounts).where(and(eq(subAccounts.id, owner.subAccountId), eq(subAccounts.agencyId, agencyId)));
    if (!own) throw new UserFacingError("That domain is already in use.");
  }
  const patch = { appDomain: hostname, appDomainStatus: "pending", appDomainDetail: null, appDomainRecords: [] };
  try {
    const rows = await tx
      .update(agencies)
      .set({ branding: sql`${agencies.branding} || ${JSON.stringify(patch)}::jsonb` })
      .where(eq(agencies.id, agencyId))
      .returning({ id: agencies.id });
    if (rows.length === 0) throw new UserFacingError("Only agency owners can change the app domain.");
    return hostname;
  } catch (error) {
    rethrow(error);
  }
}

/** Records what the host said about the domain (DNS / certificate). */
export async function setAgencyAppDomainStatus(tx: UserTx, agencyId: string, hostname: string, check: { status: AppDomainStatus; detail: string | null; records: DnsRecord[] }) {
  const patch = { appDomainStatus: check.status, appDomainDetail: check.detail, appDomainRecords: check.records };
  try {
    await tx
      .update(agencies)
      .set({ branding: sql`${agencies.branding} || ${JSON.stringify(patch)}::jsonb` })
      .where(sql`${agencies.id} = ${agencyId} and ${agencies.branding} ->> 'appDomain' = ${hostname}`);
  } catch (error) {
    rethrow(error);
  }
}

/** Removes the app domain. Returns the hostname that was set, to remove it from the host too. */
export async function removeAgencyAppDomain(tx: UserTx, agencyId: string): Promise<string | null> {
  try {
    const [before] = await tx.select({ branding: agencies.branding }).from(agencies).where(eq(agencies.id, agencyId));
    const hostname = agencyAppDomain(before?.branding)?.hostname ?? null;
    await tx
      .update(agencies)
      .set({ branding: sql`${agencies.branding} - 'appDomain' - 'appDomainStatus' - 'appDomainDetail' - 'appDomainRecords'` })
      .where(eq(agencies.id, agencyId));
    return hostname;
  } catch (error) {
    rethrow(error);
  }
}

export type AppDomainBrand = { agencyId: string; name: string; logoUrl: string | null; primaryColor: string | null };

/** For the sign-in page (withAnon): the agency whose app domain this hostname is, if any. */
export async function resolveAppDomain(tx: UserTx, hostname: string): Promise<AppDomainBrand | null> {
  const h = hostname.trim().toLowerCase().replace(/:\d+$/, "");
  if (!/^[a-z0-9.-]{3,253}$/.test(h)) return null;
  const rows = await tx.execute<{ agency_id: string; name: string; logo_url: string | null; primary_color: string | null }>(sql`select * from app.resolve_app_domain(${h})`);
  const r = rows[0];
  if (!r) return null;
  return {
    agencyId: r.agency_id,
    name: r.name,
    logoUrl: r.logo_url && /^https:\/\//.test(r.logo_url) ? r.logo_url : null,
    primaryColor: r.primary_color && /^#[0-9a-f]{6}$/i.test(r.primary_color) ? r.primary_color : null,
  };
}

/**
 * The agency's look for the emails it sends (invitations, notices): its name, and its logo, dark-mode logo and colour
 * when set, whether or not it has its own app domain (links still open on the right address: agencyAppOrigin). Null
 * only without a name (then the email is ASR Media Pro's).
 */
export function agencyEmailBrand(name: string | null | undefined, branding: Record<string, unknown> | null | undefined): { name: string; logoUrl: string | null; primaryColor: string | null; logoDarkUrl: string | null } | null {
  if (!name?.trim()) return null;
  name = name.trim();
  const logo = typeof branding?.logoUrl === "string" && /^https:\/\//.test(branding.logoUrl) ? branding.logoUrl : null;
  const color = typeof branding?.primaryColor === "string" && /^#[0-9a-f]{6}$/i.test(branding.primaryColor) ? branding.primaryColor : null;
  const dark = typeof branding?.logoUrlDark === "string" && /^https:\/\//.test(branding.logoUrlDark) ? branding.logoUrlDark : null;
  return { name, logoUrl: logo, primaryColor: color, logoDarkUrl: dark };
}
