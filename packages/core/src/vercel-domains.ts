import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { registrableDomain, type DnsRecord } from "./domains";

/**
 * Optional: registers client domains on the Vercel project so HTTPS certificates are issued
 * automatically. Needs VERCEL_API_TOKEN, VERCEL_PROJECT_ID and (for team projects)
 * VERCEL_TEAM_ID. Without them, domains still work once added in the Vercel dashboard.
 */
function config() {
  const token = process.env.VERCEL_API_TOKEN;
  const project = process.env.VERCEL_PROJECT_ID;
  if (!token || !project) return null;
  return { token, project, team: process.env.VERCEL_TEAM_ID };
}

export const vercelDomainsConfigured = () => config() !== null;

async function call(path: string, init: RequestInit = {}) {
  const c = config()!;
  const url = new URL(`https://api.vercel.com${path}`);
  if (c.team) url.searchParams.set("teamId", c.team);
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json", ...init.headers },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, body };
}

export type DomainCheck = { status: "pending" | "active" | "error"; detail: string | null; records: DnsRecord[]; /** Not on the hosting project (yet). */ missing?: true };

export async function addDomainToVercel(hostname: string): Promise<DomainCheck | null> {
  const c = config();
  if (!c) return null;
  const res = await call(`/v10/projects/${c.project}/domains`, { method: "POST", body: JSON.stringify({ name: hostname }) });
  const code = (res.body.error as { code?: string } | undefined)?.code;
  if (!res.ok && code !== "domain_already_in_use_by_project" && res.status !== 409) {
    const message = (res.body.error as { message?: string } | undefined)?.message ?? `Vercel returned ${res.status}`;
    return { status: "error", detail: message, records: [] };
  }
  return checkDomainOnVercel(hostname);
}

/** Asks Vercel whether DNS is set up; returns any extra TXT record Vercel needs for ownership. */
export async function checkDomainOnVercel(hostname: string): Promise<DomainCheck | null> {
  const c = config();
  if (!c) return null;
  const project = await call(`/v9/projects/${c.project}/domains/${hostname}`);
  if (!project.ok) return { status: "error", detail: "This domain isn't on the hosting project yet. Remove it and add it again.", records: [], ...(project.status === 404 ? { missing: true as const } : {}) };
  const verification = (project.body.verification as { type: string; domain: string; value: string }[] | undefined) ?? [];
  const records: DnsRecord[] = verification
    .filter((v) => v.type === "TXT")
    .map((v) => ({ type: "TXT", name: v.domain.slice(0, -(registrableDomain(hostname).length + 1)) || "@", value: v.value }));
  if (project.body.verified === false) {
    await call(`/v9/projects/${c.project}/domains/${hostname}/verify`, { method: "POST" });
    return { status: "pending", detail: "Add the TXT record below to prove you own this domain.", records };
  }
  const cfg = await call(`/v6/domains/${hostname}/config`);
  if (cfg.body.misconfigured === true) return { status: "pending", detail: "Waiting for the DNS record below. Changes can take up to an hour.", records };
  return { status: "active", detail: null, records: [] };
}

export async function removeDomainFromVercel(hostname: string): Promise<void> {
  const c = config();
  if (!c) return;
  await call(`/v9/projects/${c.project}/domains/${hostname}`, { method: "DELETE" });
}

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/**
 * Background checks (jobs tick, withService): asks Vercel about domains waiting for DNS (every 5
 * minutes for a week) and connected ones (daily), and saves the result, so a domain turns active on
 * its own once its DNS record is in place. A domain missing from the hosting project (say, Vercel
 * was down when it was added) is added again. Without the Vercel settings nothing is checked.
 */
export async function runCustomDomainChecks(run: Run, limit = 10) {
  const result = { automatic: vercelDomainsConfigured(), checked: 0, active: 0, readded: 0 };
  if (!result.automatic) return result;
  const due = await run((tx) => tx.execute<{ id: string; hostname: string; status: string }>(sql`select * from app.custom_domains_to_check(${limit})`));
  for (const d of due) {
    let check = await checkDomainOnVercel(d.hostname).catch((error: unknown) => ({ status: "error" as const, detail: `Couldn't reach the host: ${(error as Error).message}`.slice(0, 300), records: [] }));
    if (check && "missing" in check && check.missing) {
      check = (await addDomainToVercel(d.hostname)) ?? check;
      result.readded += 1;
    }
    if (!check) continue;
    const { status, detail, records } = check;
    await run((tx) => tx.execute(sql`select app.set_custom_domain_check(${d.id}::uuid, ${status}, ${detail}, ${JSON.stringify(records)}::jsonb)`));
    result.checked += 1;
    if (status === "active") result.active += 1;
  }
  return result;
}
