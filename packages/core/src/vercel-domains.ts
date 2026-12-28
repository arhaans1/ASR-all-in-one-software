import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAttempt, certificateIssued, certProblem, NO_SSL, sslJustTried, sslProblem, type CertResult, type HttpsState } from "./domain-ssl";
import { apexOfWww, hostnameInUse, registrableDomain, resolveDomain, wwwCompanion, type DnsRecord, type DomainSsl, type DomainStatus } from "./domains";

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
    signal: AbortSignal.timeout(10_000),
    ...init,
    headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json", ...init.headers },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, body, retryAfter: Number(res.headers.get("retry-after")) || 0 };
}

export type DomainCheck = { status: "pending" | "active" | "error"; detail: string | null; records: DnsRecord[]; /** Not on the hosting project (yet). */ missing?: true; /** Vercel didn't say whether DNS is right (its check failed). */ dnsUnknown?: true };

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
  return { status: "active", detail: null, records: [], ...(cfg.body.misconfigured === false ? {} : { dnsUnknown: true as const }) };
}

/**
 * Asks Vercel for a certificate now (POST /v8/certs). Vercel does this by itself when a domain is added, but gives up
 * after a while when DNS is only pointed days later. Never throws; null without the Vercel settings.
 */
export async function issueCertOnVercel(hostname: string): Promise<CertResult | null> {
  if (!config()) return null;
  try {
    // Vercel answers once the certificate is issued or refused.
    const res = await call("/v8/certs", { method: "POST", body: JSON.stringify({ cns: [hostname] }), signal: AbortSignal.timeout(15_000) });
    if (res.ok) return { ok: true };
    const { code = "", message = "", retryAfter } = (res.body.error ?? {}) as { code?: string; message?: string; retryAfter?: number };
    const seconds = res.retryAfter || Number(retryAfter) || 0;
    return { ok: false, problem: certProblem(res.status, code, message), error: `${res.status} ${code} ${message}`.trim().slice(0, 400), ...(seconds > 0 ? { retryAfterMs: seconds * 1000 } : {}) };
  } catch (error) {
    return { ok: false, problem: "other", error: (error as Error).message.slice(0, 400) };
  }
}

export async function removeDomainFromVercel(hostname: string): Promise<void> {
  const c = config();
  if (!c) return;
  await call(`/v9/projects/${c.project}/domains/${hostname}`, { method: "DELETE" });
}

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

// ── Clients' domains (sites, funnels and member portals) ─────────────────────────────
// On top of the steps above: a root domain's www. host is kept as a redirect to it, certificates are asked for (and
// retried: domain-ssl.ts) as soon as DNS is right, and a domain is only connected once it answers from here over HTTPS.
// Agencies' app domains use the plain steps: nothing re-checks those in the background.

/** A root domain's www. address: not_pointed is fine (it's optional), issuing_ssl has no working certificate yet. */
export type WwwSsl = { hostname: string; status: "active" | "issuing_ssl" | "not_pointed"; detail: string | null };

export type ClientDomainCheck = Omit<DomainCheck, "status" | "missing" | "dnsUnknown"> & {
  status: DomainStatus;
  /** Where the certificate attempts are, saved with the status. */
  ssl: DomainSsl;
  /** Only for a root domain whose DNS is right and whose www. is its redirect here. */
  www?: WwwSsl;
  /** It was missing from the hosting project and was added again. */
  readded?: true;
};

/** A domain as listDomains returns it; only the host name and status are needed. */
export type CheckedDomain = { hostname: string; status: string; statusDetail?: string | null; sslAttempts?: number; sslLastAttemptAt?: Date | null; sslNextRetryAt?: Date | null; sslLastError?: string | null };

export type DomainCheckOptions = {
  /** "Try again now": ask for a certificate even if the next automatic attempt isn't due. */
  forceCertIssue?: boolean;
  /** Between a certificate being issued and the second look at the domain (tests: 0). */
  waitMs?: number;
};

export const ISSUING_SSL_DETAIL = "DNS is verified. The SSL certificate is being issued, which usually takes 1–5 minutes; this is checked again automatically.";

/** Certificate problems (as opposed to timeouts and dropped connections, which say nothing about the certificate). */
const TLS_ERROR = /^(ERR_TLS|ERR_SSL|ERR_OSSL|EPROTO|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_)/;

/**
 * Opens https://<hostname>/. An answer means the certificate is valid for the name, but while a DNS change spreads it can
 * come from the old host, so it must also carry Vercel's headers (any status will do, even a 404: no home page yet).
 */
export async function checkHttps(hostname: string): Promise<{ state: HttpsState; /** Cloudflare's proxy answered with an error of its own. */ cloudflare: boolean }> {
  try {
    const res = await fetch(`https://${hostname}/`, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(4000) });
    // Behind Cloudflare's proxy the visitor's certificate is Cloudflare's; 525 and 526 are the one behind it failing.
    if (res.status === 525 || res.status === 526) return { state: "bad_certificate", cloudflare: true };
    const ours = res.headers.has("x-vercel-id") || res.headers.get("server")?.toLowerCase() === "vercel";
    // Vercel answers for a name no project has, too.
    if (ours && res.headers.get("x-vercel-error") !== "DEPLOYMENT_NOT_FOUND") return { state: "ready", cloudflare: false };
    return { state: "wrong_host", cloudflare: false };
  } catch (error) {
    const e = error as { code?: unknown; cause?: { code?: unknown } };
    return { state: TLS_ERROR.test(String(e?.cause?.code ?? e?.code ?? "")) ? "bad_certificate" : "unreachable", cloudflare: false };
  }
}

/** Asks for a certificate, then looks again: at once, and once more after a moment while it reaches Vercel's servers. */
async function issueAndCheck(hostname: string, waitMs: number) {
  const cert = await issueCertOnVercel(hostname);
  let https = await checkHttps(hostname);
  if (https.state !== "ready" && cert?.ok) {
    await new Promise((done) => setTimeout(done, waitMs));
    https = await checkHttps(hostname);
  }
  return { cert, https };
}

const problem = (body: Record<string, unknown>) => (body.error as { code?: string } | undefined)?.code ?? "unknown error";

/**
 * Registers www.<root domain> as a 308 redirect to the root domain, unless it's on the project already, is someone's own
 * domain here, or the root domain itself redirects. Never fails the domain's own check: problems are only logged.
 * Returns the TXT records Vercel wants for the www. host, if any, and the www. host when it is that redirect.
 */
async function ensureWwwRedirect(run: Run, apex: string): Promise<{ records: DnsRecord[]; www: string | null }> {
  const none = { records: [], www: null };
  const www = wwwCompanion(apex);
  if (!www) return none;
  try {
    const base = `/v9/projects/${config()!.project}/domains`;
    let companion = await call(`${base}/${www}`);
    const added = companion.status === 404;
    if (added) {
      if (await run((tx) => hostnameInUse(tx, www))) return none;
      const root = await call(`${base}/${apex}`);
      if (!root.ok || root.body.redirect) return none;
      companion = await call(`/v10/projects/${config()!.project}/domains`, { method: "POST", body: JSON.stringify({ name: www, redirect: apex, redirectStatusCode: 308 }) });
      // Added by another check in the meantime.
      if (problem(companion.body) === "domain_already_in_use_by_project") return none;
    }
    if (!companion.ok) {
      console.warn(`${www} not set up as a redirect to ${apex}: ${problem(companion.body)} (${companion.status})`);
      return none;
    }
    if (!added && companion.body.redirect !== apex) return none;
    if (companion.body.verified !== false) return { records: [], www };
    await call(`${base}/${www}/verify`, { method: "POST" });
    return { records: txtRecords(www, companion.body), www: null };
  } catch (error) {
    console.warn(`${www} not set up as a redirect to ${apex}: ${(error as Error).message}`);
    return none;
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

/** A root domain's www. redirect: its certificate too, if its DNS points here. Never fails the root domain's own check. */
async function checkWww(www: string, issue: boolean, waitMs: number): Promise<WwwSsl & { asked: boolean }> {
  try {
    const cfg = await call(`/v6/domains/${www}/config`);
    if (cfg.body.misconfigured !== false) return { hostname: www, status: "not_pointed", detail: null, asked: false };
    let https = await checkHttps(www);
    let cert: CertResult | null = null;
    const asked = issue && https.state !== "ready" && https.state !== "wrong_host";
    if (asked) ({ cert, https } = await issueAndCheck(www, waitMs));
    if (https.state === "ready") return { hostname: www, status: "active", detail: null, asked };
    const said = sslProblem({ hostname: www, https: https.state, cloudflare: https.cloudflare, cert });
    return { hostname: www, status: "issuing_ssl", detail: said ?? `The SSL certificate for ${www} is still being issued.`, asked };
  } catch (error) {
    console.warn(`${www} not checked: ${(error as Error).message}`);
    return { hostname: www, status: "issuing_ssl", detail: `${www} couldn't be checked just now.`, asked: false };
  }
}

async function finishCheck(run: Run, before: CheckedDomain, check: DomainCheck, opts: DomainCheckOptions): Promise<ClientDomainCheck> {
  const { hostname } = before;
  const { status, detail, records } = check;
  const status0 = before.status as DomainStatus;
  const ssl: DomainSsl = { attempts: before.sslAttempts ?? 0, lastAttemptAt: before.sslLastAttemptAt ?? null, nextRetryAt: before.sslNextRetryAt ?? null, lastError: before.sslLastError ?? null };
  if (status === "error") return { status, detail, records, ssl: NO_SSL };
  const redirect = await ensureWwwRedirect(run, hostname);
  if (status === "pending") return { status, detail, records: [...records, ...redirect.records], ssl: NO_SSL };
  if (check.dnsUnknown) return unchanged(before, "Couldn't check the DNS record just now. It's checked again automatically.");

  const now = new Date();
  const age = ssl.lastAttemptAt ? now.getTime() - ssl.lastAttemptAt.getTime() : Infinity;
  const force = opts.forceCertIssue === true && !sslJustTried(before, now.getTime());
  const waiting = status0 === "issuing_ssl" || status0 === "error";
  const due = !waiting || !ssl.nextRetryAt || ssl.nextRetryAt <= now;
  const waitMs = opts.waitMs ?? 2000;
  const main = async () => {
    let https = await checkHttps(hostname);
    // A connected domain isn't taken back by a timeout or a missing header, only by a certificate that is really wrong.
    if (https.state === "ready" || (https.state !== "bad_certificate" && status0 === "active")) return null;
    if (!due && !force) return "wait" as const;
    let cert: CertResult | null = null;
    // Already issued, and only the address isn't there yet: asking again would use up Let's Encrypt's weekly limit.
    if (force || https.state === "bad_certificate" || !certificateIssued(ssl.lastError)) ({ cert, https } = await issueAndCheck(hostname, waitMs));
    if (https.state === "ready") return null;
    return afterAttempt({ hostname, status: status0, ssl, https: https.state, cloudflare: https.cloudflare, cert, early: !due, now }, ISSUING_SSL_DETAIL);
  };
  // A connected domain's own check has no schedule: its www. certificate is asked for at most every 10 minutes.
  const wwwDue = force || (waiting ? due : age > 10 * 60_000);
  const [result, wwwCheck] = await Promise.all([main(), redirect.www ? checkWww(redirect.www, wwwDue, waitMs) : null]);
  const { asked = false, ...www } = wwwCheck ?? {};
  const extra = wwwCheck ? { www: www as WwwSsl } : {};
  if (result === "wait") return { ...unchanged(before, ISSUING_SSL_DETAIL), ...extra };
  if (result) return { ...result, records: [], ...extra };
  const wwwDetail = wwwCheck?.status === "issuing_ssl" ? `${hostname} is live. ${wwwCheck.hostname} isn't ready yet: ${wwwCheck.detail}` : null;
  return { status: "active", detail: wwwDetail, records: [], ssl: { ...NO_SSL, lastAttemptAt: asked ? now : ssl.lastAttemptAt }, ...extra };
}

/** Nothing new was learned: the domain stays as it was, and one that isn't live yet is looked at again soon. */
function unchanged(before: CheckedDomain, detail: string): ClientDomainCheck {
  const soon = new Date(Date.now() + 5 * 60_000);
  const next = before.sslNextRetryAt ?? null;
  return {
    status: before.status as DomainStatus,
    detail: before.statusDetail ?? (before.status === "active" ? null : detail),
    records: [],
    ssl: {
      attempts: before.sslAttempts ?? 0,
      lastAttemptAt: before.sslLastAttemptAt ?? null,
      nextRetryAt: before.status === "issuing_ssl" || before.status === "error" ? (next && next > new Date() ? next : soon) : null,
      lastError: before.sslLastError ?? null,
    },
  };
}

/**
 * Registers a client's new domain with the host, and www. with a root domain. Null without the Vercel settings.
 * Call it after the domain is saved, outside that transaction; `run` opens short ones of its own.
 */
export async function connectClientDomain(run: Run, hostname: string, opts: DomainCheckOptions = {}): Promise<ClientDomainCheck | null> {
  const check = await addDomainToVercel(hostname);
  return check && finishCheck(run, { hostname, status: "pending" }, check, opts);
}

/**
 * Checks a client's domain now: DNS, then HTTPS, asking for a certificate when one is due (`forceCertIssue`: now). One
 * missing from the project is added again. Null without the Vercel settings.
 */
export async function checkClientDomain(run: Run, domain: CheckedDomain, opts: DomainCheckOptions = {}): Promise<ClientDomainCheck | null> {
  let check = await checkDomainOnVercel(domain.hostname);
  if (!check) return null;
  const missing = check.missing === true;
  if (missing) check = (await addDomainToVercel(domain.hostname)) ?? check;
  const result = await finishCheck(run, domain, check, opts);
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
 * Background checks (jobs tick, withService; when each is due: app.custom_domains_to_check, migration 1532): asks Vercel
 * about domains waiting for DNS, asks for certificates that are due, re-checks connected ones daily, and saves the
 * result, so a domain turns active on its own once its DNS record and certificate are in place. A domain missing from
 * the hosting project (say, Vercel was down when it was added) is added again, and so is a root domain's www. redirect.
 * Without the Vercel settings nothing is checked. After `deadline` no further domain is started (one always is).
 */
export async function runCustomDomainChecks(run: Run, limit = 10, opts: { deadline?: number; waitMs?: number } = {}) {
  const result = { automatic: vercelDomainsConfigured(), checked: 0, active: 0, readded: 0 };
  if (!result.automatic) return result;
  type Due = { id: string; hostname: string; status: string; status_detail: string | null; ssl_attempts: number; ssl_last_attempt_at: Date | string | null; ssl_next_retry_at: Date | string | null; ssl_last_error: string | null };
  const date = (v: Date | string | null) => (v ? new Date(v) : null);
  const due = await run((tx) => tx.execute<Due>(sql`select * from app.custom_domains_to_check(${limit})`));
  for (const row of due) {
    if (result.checked && opts.deadline && Date.now() > opts.deadline) break;
    const d = { hostname: row.hostname, status: row.status, statusDetail: row.status_detail, sslAttempts: row.ssl_attempts, sslLastAttemptAt: date(row.ssl_last_attempt_at), sslNextRetryAt: date(row.ssl_next_retry_at), sslLastError: row.ssl_last_error };
    const check = await checkClientDomain(run, d, { waitMs: opts.waitMs }).catch((error: unknown): ClientDomainCheck => {
      const failed = `Couldn't reach the host: ${(error as Error).message}`.slice(0, 300);
      // Our own connection failing says nothing about a domain that got further than waiting for DNS.
      if (d.status !== "pending") return unchanged(d, failed);
      return { status: "error", detail: failed, records: [], ssl: { ...NO_SSL, nextRetryAt: new Date(Date.now() + 15 * 60_000) } };
    });
    if (!check) continue;
    const { status, detail, records, ssl } = check;
    await run((tx) => tx.execute(sql`select app.set_custom_domain_check(${row.id}::uuid, ${status}, ${detail}, ${JSON.stringify(records)}::jsonb, ${JSON.stringify(ssl)}::jsonb)`));
    result.checked += 1;
    if (check.readded) result.readded += 1;
    if (status === "active") result.active += 1;
  }
  return result;
}
