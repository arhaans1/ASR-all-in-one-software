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

export type DomainCheck = { status: "pending" | "active" | "error"; detail: string | null; records: DnsRecord[] };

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
  if (!project.ok) return { status: "error", detail: "This domain isn't on the hosting project yet. Remove it and add it again.", records: [] };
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
