import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { apexOfWww, hostnameInUse, registrableDomain, resolveDomain, wwwCompanion, type DnsRecord, type DomainStatus } from "./domains";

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
  // A www. host that was only the redirect of its root domain (below) is now a domain of its own.
  const apex = res.ok ? null : apexOfWww(hostname);
  if (apex) {
    const path = `/v9/projects/${c.project}/domains/${hostname}`;
    if ((await call(path)).body.redirect === apex) {
      const own = await call(path, { method: "PATCH", body: JSON.stringify({ redirect: null }) });
      if (!own.ok) return { status: "error", detail: `${hostname} still redirects to ${apex}. Remove it and add it again.`, records: [] };
    }
  }
  return checkDomainOnVercel(hostname);
}

/** The TXT records Vercel asks for to prove ownership, named as registrars ask for them. */
function txtRecords(hostname: string, body: Record<string, unknown>): DnsRecord[] {
  const verification = (body.verification as { type: string; domain: string; value: string }[] | undefined) ?? [];
  return verification
    .filter((v) => v.type === "TXT")
    .map((v) => ({ type: "TXT", name: v.domain.slice(0, -(registrableDomain(hostname).length + 1)) || "@", value: v.value }));
}

/** Asks Vercel whether DNS is set up; returns any extra TXT record Vercel needs for ownership. */
export async function checkDomainOnVercel(hostname: string): Promise<DomainCheck | null> {
  const c = config();
  if (!c) return null;
  const project = await call(`/v9/projects/${c.project}/domains/${hostname}`);
  if (!project.ok) return { status: "error", detail: "This domain isn't on the hosting project yet. Remove it and add it again.", records: [], ...(project.status === 404 ? { missing: true as const } : {}) };
  const records = txtRecords(hostname, project.body);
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

// ── Clients' domains (sites, funnels and member portals) ─────────────────────────────
// On top of the steps above: a root domain's www. host is kept as a redirect to it, and a domain is only connected once
// it answers over HTTPS. Agencies' app domains use the plain steps: nothing re-checks those in the background.

export type ClientDomainCheck = Omit<DomainCheck, "status" | "missing"> & { status: DomainStatus; /** It was missing from the hosting project and was added again. */ readded?: true };

export const ISSUING_SSL_DETAIL = "DNS is verified. The SSL certificate is being issued, which usually takes 1–5 minutes; this is checked again automatically.";

/** Certificate problems (as opposed to timeouts and dropped connections, which say nothing about the certificate). */
const TLS_ERROR = /^(ERR_TLS|ERR_SSL|ERR_OSSL|EPROTO|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_)/;

/** Opens https://<hostname>/ : any answer means its certificate is valid for the name. */
export async function checkHttps(hostname: string): Promise<"ready" | "bad_certificate" | "unreachable"> {
  try {
    const res = await fetch(`https://${hostname}/`, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(4000) });
    // Behind Cloudflare's proxy the visitor's certificate is Cloudflare's; 525 and 526 are the one behind it failing.
    return res.status === 525 || res.status === 526 ? "bad_certificate" : "ready";
  } catch (error) {
    const e = error as { code?: unknown; cause?: { code?: unknown } };
    return TLS_ERROR.test(String(e?.cause?.code ?? e?.code ?? "")) ? "bad_certificate" : "unreachable";
  }
}

const problem = (body: Record<string, unknown>) => (body.error as { code?: string } | undefined)?.code ?? "unknown error";

/**
 * Registers www.<root domain> as a 308 redirect to the root domain, unless it's on the project already, is someone's own
 * domain here, or the root domain itself redirects. Never fails the domain's own check: problems are only logged.
 * Returns the TXT records Vercel wants for the www. host, if any.
 */
async function ensureWwwRedirect(run: Run, apex: string): Promise<DnsRecord[]> {
  const www = wwwCompanion(apex);
  if (!www) return [];
  try {
    const base = `/v9/projects/${config()!.project}/domains`;
    let companion = await call(`${base}/${www}`);
    if (companion.status === 404) {
      if (await run((tx) => hostnameInUse(tx, www))) return [];
      const root = await call(`${base}/${apex}`);
      if (!root.ok || root.body.redirect) return [];
      companion = await call(`/v10/projects/${config()!.project}/domains`, { method: "POST", body: JSON.stringify({ name: www, redirect: apex, redirectStatusCode: 308 }) });
      // Added by another check in the meantime.
      if (problem(companion.body) === "domain_already_in_use_by_project") return [];
    }
    if (!companion.ok) {
      console.warn(`${www} not set up as a redirect to ${apex}: ${problem(companion.body)} (${companion.status})`);
      return [];
    }
    if (companion.body.redirect !== apex || companion.body.verified !== false) return [];
    await call(`${base}/${www}/verify`, { method: "POST" });
    return txtRecords(www, companion.body);
  } catch (error) {
    console.warn(`${www} not set up as a redirect to ${apex}: ${(error as Error).message}`);
    return [];
  }
}

/** Removes the www. redirect of a root domain that's going away; one that is its own domain here, or goes elsewhere, stays. */
async function removeWwwRedirect(run: Run, apex: string): Promise<void> {
  const www = wwwCompanion(apex);
  if (!www) return;
  try {
    const companion = await call(`/v9/projects/${config()!.project}/domains/${www}`);
    if (!companion.ok || companion.body.redirect !== apex) return;
    if (await run((tx) => hostnameInUse(tx, www))) return;
    await removeDomainFromVercel(www);
  } catch (error) {
    console.warn(`${www} not removed with ${apex}: ${(error as Error).message}`);
  }
}

async function finishCheck(run: Run, hostname: string, check: DomainCheck, wasActive: boolean): Promise<ClientDomainCheck> {
  const { status, detail, records } = check;
  if (status === "error") return { status, detail, records };
  const www = await ensureWwwRedirect(run, hostname);
  if (status === "pending") return { status, detail, records: [...records, ...www] };
  const https = await checkHttps(hostname);
  // A connected domain isn't taken back to "issuing" by a timeout, only by a certificate that is really wrong.
  if (https === "ready" || (https === "unreachable" && wasActive)) return { status, detail, records };
  return { status: "issuing_ssl", detail: ISSUING_SSL_DETAIL, records: [] };
}

/**
 * Registers a client's new domain with the host, and www. with a root domain. Null without the Vercel settings.
 * Call it after the domain is saved, outside that transaction; `run` opens short ones of its own.
 */
export async function connectClientDomain(run: Run, hostname: string): Promise<ClientDomainCheck | null> {
  const check = await addDomainToVercel(hostname);
  return check && finishCheck(run, hostname, check, false);
}

/** Checks a client's domain now: DNS, then HTTPS. One missing from the project is added again. Null without the Vercel settings. */
export async function checkClientDomain(run: Run, domain: { hostname: string; status: string }): Promise<ClientDomainCheck | null> {
  let check = await checkDomainOnVercel(domain.hostname);
  if (!check) return null;
  const missing = check.missing === true;
  if (missing) check = (await addDomainToVercel(domain.hostname)) ?? check;
  const result = await finishCheck(run, domain.hostname, check, domain.status === "active");
  return missing ? { ...result, readded: true } : result;
}

/** Releases a client's domain at the host once its row is gone, with the www. redirect of a root domain. */
export async function disconnectClientDomain(run: Run, hostname: string): Promise<void> {
  if (!vercelDomainsConfigured()) return;
  // The redirect first: Vercel keeps a domain that others still redirect to.
  await removeWwwRedirect(run, hostname);
  await removeDomainFromVercel(hostname);
  // www. was a domain of its own; with the root domain still connected it goes back to being its redirect.
  const apex = apexOfWww(hostname);
  if (apex && (await run((tx) => resolveDomain(tx, apex)).catch(() => null))) await ensureWwwRedirect(run, apex);
}

/**
 * Background checks (jobs tick, withService): asks Vercel about domains waiting for DNS (every 5
 * minutes for a week), ones whose certificate is being issued (every 5 minutes until HTTPS works) and
 * connected ones (daily), and saves the result, so a domain turns active on its own once its DNS
 * record and certificate are in place. A domain missing from the hosting project (say, Vercel was
 * down when it was added) is added again, and so is a root domain's www. redirect. Without the
 * Vercel settings nothing is checked.
 */
export async function runCustomDomainChecks(run: Run, limit = 10) {
  const result = { automatic: vercelDomainsConfigured(), checked: 0, active: 0, readded: 0 };
  if (!result.automatic) return result;
  const due = await run((tx) => tx.execute<{ id: string; hostname: string; status: string }>(sql`select * from app.custom_domains_to_check(${limit})`));
  for (const d of due) {
    const check = await checkClientDomain(run, d).catch((error: unknown): ClientDomainCheck => ({ status: "error", detail: `Couldn't reach the host: ${(error as Error).message}`.slice(0, 300), records: [] }));
    if (!check) continue;
    const { status, detail, records } = check;
    await run((tx) => tx.execute(sql`select app.set_custom_domain_check(${d.id}::uuid, ${status}, ${detail}, ${JSON.stringify(records)}::jsonb)`));
    result.checked += 1;
    if (check.readded) result.readded += 1;
    if (status === "active") result.active += 1;
  }
  return result;
}
