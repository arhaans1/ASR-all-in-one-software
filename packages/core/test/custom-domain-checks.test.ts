import { withAnon, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addDomain, checkClientDomain as checkNow, connectClientDomain as connect, createAgency, createSubAccount, disconnectClientDomain, listDomains, removeDomain, runCustomDomainChecks as runChecks, runDomainSslAlerts, setAgencyAlertEmails, setAgencyAppDomain, setDomainStatus, type CheckedDomain, type DomainCheckOptions } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
// No pause between a certificate being issued and the second look.
const runCustomDomainChecks = (r: typeof run) => runChecks(r, 10, { waitMs: 0 });
const checkClientDomain = (r: typeof run, d: CheckedDomain, opts: DomainCheckOptions = {}) => checkNow(r, d, { waitMs: 0, ...opts });
const connectClientDomain = (r: typeof run, host: string) => connect(r, host, { waitMs: 0 });
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

/** A pretend Vercel project: which domains it has, whether each is verified and whether its DNS points here. */
type FakeDomain = { verified: boolean; misconfigured: boolean; redirect?: string | null; redirectStatusCode?: number };
/** What https://<host>/ does; a valid certificate unless a test says otherwise. */
type FakeHttps = "ok" | "no_certificate" | "timeout" | "old_host" | number;
const https = new Map<string, FakeHttps>();
/** Hosts that belong to another Vercel project. */
const elsewhere = new Set<string>();
/** What asking for a certificate does: "issued" makes the host answer over HTTPS; left out, it's accepted but nothing changes yet. */
type FakeCert = "issued" | { status: number; code: string; message: string; retryAfter?: number };
const certs = new Map<string, FakeCert>();
function fakeVercel(project: Map<string, FakeDomain>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.hostname === "api.vercel.com" ? url.pathname : url.href}`);
    if (url.hostname !== "api.vercel.com") {
      const answer = https.get(url.hostname) ?? "ok";
      if (answer === "no_certificate") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ERR_TLS_CERT_ALTNAME_INVALID" } });
      if (answer === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      if (answer === "old_host") return new Response(null, { status: 200, headers: { server: "nginx" } });
      return new Response(null, { status: answer === "ok" ? 200 : answer, headers: { server: "Vercel", "x-vercel-id": "bom1::abc" } });
    }
    expect(url.searchParams.get("teamId")).toBe("team_test");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok_test");
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    let m = url.pathname.match(/^\/v9\/projects\/prj_test\/domains\/([^/]+)(\/verify)?$/);
    if (m) {
      const d = project.get(m[1]!);
      if (!d) return json(404, { error: { code: "not_found" } });
      if (m[2]) return json(200, { verified: d.verified });
      if (method === "DELETE") {
        // As Vercel does: a domain others redirect to can't go first.
        if ([...project.values()].some((o) => o.redirect === m![1])) return json(400, { error: { code: "bad_request" } });
        project.delete(m[1]!);
        return json(200, {});
      }
      if (method === "PATCH") Object.assign(d, JSON.parse(String(init?.body)));
      return json(200, { name: m[1], redirect: d.redirect ?? null, redirectStatusCode: d.redirectStatusCode ?? null, verified: d.verified, verification: d.verified ? [] : [{ type: "TXT", domain: `_vercel.${m[1]!.split(".").slice(1).join(".")}`, value: "vc-domain-verify=abc" }] });
    }
    if (url.pathname === "/v8/certs" && method === "POST") {
      const [cn, ...more] = (JSON.parse(String(init?.body)) as { cns: string[] }).cns;
      expect(more).toEqual([]);
      calls.push(`cert ${cn}`);
      const cert = certs.get(cn!);
      if (cert && cert !== "issued") return new Response(JSON.stringify({ error: { code: cert.code, message: cert.message } }), { status: cert.status, headers: cert.retryAfter ? { "retry-after": String(cert.retryAfter) } : {} });
      if (cert === "issued") https.set(cn!, "ok");
      return json(200, { id: "cert_1", cns: [cn] });
    }
    if (url.pathname === "/v10/projects/prj_test/domains" && method === "POST") {
      const { name, ...redirect } = JSON.parse(String(init?.body)) as { name: string; redirect?: string; redirectStatusCode?: number };
      if (elsewhere.has(name)) return json(409, { error: { code: "domain_already_in_use" } });
      if (project.has(name)) return json(409, { error: { code: "domain_already_in_use_by_project" } });
      project.set(name, { verified: true, misconfigured: true, ...redirect });
      return json(200, { name });
    }
    m = url.pathname.match(/^\/v6\/domains\/([^/]+)\/config$/);
    if (m) return json(200, { misconfigured: project.get(m[1]!)?.misconfigured ?? true });
    return json(404, {});
  });
  return calls;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Demo Clinic" }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  https.clear();
  elsewhere.clear();
  certs.clear();
  delete process.env.VERCEL_API_TOKEN;
  delete process.env.VERCEL_PROJECT_ID;
  delete process.env.VERCEL_TEAM_ID;
});

afterAll(async () => {
  await t?.cleanup();
});

const statusOf = async (hostname: string) => (await as((tx) => listDomains(tx, subAccountId))).find((d) => d.hostname === hostname)!;
const setup = () => Object.assign(process.env, { VERCEL_API_TOKEN: "tok_test", VERCEL_PROJECT_ID: "prj_test", VERCEL_TEAM_ID: "team_test" });

describe("background checks for custom domains", () => {
  it("does nothing without the Vercel settings", async () => {
    await as((tx) => addDomain(tx, { agencyId, subAccountId }, "offers.example.com"));
    const calls = fakeVercel(new Map());
    expect(await runCustomDomainChecks(run)).toEqual({ automatic: false, checked: 0, active: 0, readded: 0 });
    expect(calls).toEqual([]);
    expect((await statusOf("offers.example.com")).checkedAt).toBeNull();
  });

  it("re-adds a domain missing from the project, waits for DNS, then turns it active on its own", async () => {
    setup();
    const project = new Map<string, FakeDomain>();
    const calls = fakeVercel(project);

    // First run: Vercel doesn't have it (it failed when the admin added it), so it's added again.
    expect(await runCustomDomainChecks(run)).toEqual({ automatic: true, checked: 1, active: 0, readded: 1 });
    expect(calls).toContain("POST /v10/projects/prj_test/domains");
    expect(await statusOf("offers.example.com")).toMatchObject({ status: "pending", statusDetail: expect.stringContaining("Waiting for the DNS record") });

    // Checked a moment ago: not due again for 5 minutes.
    calls.length = 0;
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 0 });
    expect(calls).toEqual([]);

    // The CNAME is in place: the next due check marks it active.
    project.get("offers.example.com")!.misconfigured = false;
    await t.admin.execute(sql`update domains set checked_at = now() - interval '6 minutes' where hostname = 'offers.example.com'`);
    expect(await runCustomDomainChecks(run)).toEqual({ automatic: true, checked: 1, active: 1, readded: 0 });
    expect(await statusOf("offers.example.com")).toMatchObject({ status: "active", statusDetail: null, verification: [] });

    // Active domains are re-checked once a day.
    await t.admin.execute(sql`update domains set checked_at = now() - interval '2 hours' where hostname = 'offers.example.com'`);
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 0 });
    await t.admin.execute(sql`update domains set checked_at = now() - interval '25 hours' where hostname = 'offers.example.com'`);
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 1, active: 1 });
  });

  it("shows the TXT record Vercel asks for when someone else's account had the domain", async () => {
    setup();
    await as((tx) => addDomain(tx, { agencyId, subAccountId }, "www.clinic.co.in"));
    fakeVercel(new Map([["www.clinic.co.in", { verified: false, misconfigured: true }], ["offers.example.com", { verified: true, misconfigured: false }]]));
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 1, active: 0 });
    expect(await statusOf("www.clinic.co.in")).toMatchObject({ status: "pending", verification: [{ type: "TXT", name: "_vercel", value: "vc-domain-verify=abc" }] });
  });

  it("gives up on pending domains after a week, and a network failure is saved as an error", async () => {
    setup();
    await t.admin.execute(sql`update domains set created_at = now() - interval '8 days', checked_at = now() - interval '1 hour' where hostname = 'www.clinic.co.in'`);
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 0 });
    await as((tx) => addDomain(tx, { agencyId, subAccountId }, "book.example.org"));
    vi.stubGlobal("fetch", async () => {
      throw new Error("getaddrinfo ENOTFOUND api.vercel.com");
    });
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 1 });
    expect(await statusOf("book.example.org")).toMatchObject({ status: "error", statusDetail: expect.stringContaining("Couldn't reach the host") });
  });

  it("the check functions are for the server only", async () => {
    for (const call of [sql`select * from app.custom_domains_to_check(5)`, sql`select app.set_custom_domain_check(gen_random_uuid(), 'active', null, '[]'::jsonb)`]) {
      const error = await as((tx) => tx.execute(call)).catch((e: unknown) => e);
      expect((error as { cause?: { code?: string } }).cause?.code).toBe("42501");
    }
  });
});

describe("SSL certificate before a domain is connected", () => {
  const due = (hostname: string) => t.admin.execute(sql`update domains set ssl_next_retry_at = now() - interval '1 second' where hostname = ${hostname}`);
  const live: FakeDomain = { verified: true, misconfigured: false };

  it("stays on issuing_ssl with DNS verified, is tried again however old it is, then turns active", async () => {
    setup();
    const host = "ssl.example.net";
    const { id } = await as((tx) => addDomain(tx, { agencyId, subAccountId }, host));
    fakeVercel(new Map([[host, { ...live }]]));
    https.set(host, "no_certificate");
    const check = await connectClientDomain(as, host);
    expect(check).toMatchObject({ status: "issuing_ssl", detail: expect.stringContaining("DNS is verified"), records: [] });
    // Saved as the person who added it (the table's check allows the new state).
    await as((tx) => setDomainStatus(tx, subAccountId, id, check!));
    expect(await statusOf(host)).toMatchObject({ status: "issuing_ssl" });

    await t.admin.execute(sql`update domains set checked_at = now() where hostname <> ${host}`);
    await t.admin.execute(sql`update domains set created_at = now() - interval '30 days' where hostname = ${host}`);
    // The first attempt was made as it was added; the next is due 2 minutes later.
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 0 });
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 0 });
    // Still no certificate, or no answer at all: keeps waiting.
    for (const answer of ["no_certificate", "timeout", 526] as const) {
      https.set(host, answer);
      await due(host);
      expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 1, active: 0 });
      expect((await statusOf(host)).status).toBe("issuing_ssl");
    }
    // Any answer over valid HTTPS will do, even a 404 (no home page yet).
    https.set(host, 404);
    await due(host);
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 1, active: 1 });
    expect(await statusOf(host)).toMatchObject({ status: "active", statusDetail: null });
  });

  it("a connected domain survives a timeout, but not a certificate that's wrong; no HTTPS check before DNS is ready", async () => {
    setup();
    const host = "ssl.example.net";
    const project = new Map([[host, { ...live }]]);
    const calls = fakeVercel(project);
    https.set(host, "timeout");
    expect(await checkClientDomain(as, { hostname: host, status: "active" })).toMatchObject({ status: "active" });
    https.set(host, "no_certificate");
    expect(await checkClientDomain(as, { hostname: host, status: "active" })).toMatchObject({ status: "issuing_ssl" });
    project.get(host)!.misconfigured = true;
    calls.length = 0;
    expect(await checkClientDomain(as, { hostname: host, status: "issuing_ssl" })).toMatchObject({ status: "pending" });
    expect(calls).not.toContain(`HEAD https://${host}/`);
  });
});

describe("asking for certificates", () => {
  const live: FakeDomain = { verified: true, misconfigured: false };
  const CAA: FakeCert = { status: 400, code: "conflicting_caa_record", message: "CAA record prevents issuance" };
  const due = (hostname: string) => t.admin.execute(sql`update domains set ssl_next_retry_at = now() - interval '1 second' where hostname = ${hostname}`);
  const ordered = (calls: string[]) => calls.filter((c) => c.startsWith("cert "));
  /** A domain whose DNS was only just pointed, days after it was added. */
  async function pointed(host: string, purpose: "site" | "portal" = "site", portalId?: string) {
    setup();
    const { id } = await as((tx) => addDomain(tx, { agencyId, subAccountId, portalId }, host, null, purpose));
    await t.admin.execute(sql`update domains set checked_at = now(), ssl_next_retry_at = now() + interval '1 day' where hostname <> ${host}`);
    const project = new Map<string, FakeDomain>([[host, { ...live }]]);
    https.set(host, "no_certificate");
    return { id, project, calls: fakeVercel(project) };
  }
  const minutesToNext = async (host: string) => Math.round(((await statusOf(host)).sslNextRetryAt!.getTime() - Date.now()) / 60_000);
  const alertedAt = async (host: string) => (await t.admin.execute<{ a: string | null }>(sql`select ssl_alerted_at as a from domains where hostname = ${host}`))[0]!.a;

  it.each([["lp.coach-one.com", "site"], ["course.coach-one.com", "site"], ["coach-two.com", "site"], ["community.coach-one.com", "portal"]] as const)("%s (%s) is asked for as soon as DNS is verified, and is live in the same check", async (host, purpose) => {
    const { id, calls } = await pointed(host, purpose);
    certs.set(host, "issued");
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 1, active: 1 });
    expect(ordered(calls)).toEqual([`cert ${host}`]);
    expect(await statusOf(host)).toMatchObject({ status: "active", statusDetail: null, sslAttempts: 0, sslNextRetryAt: null, sslLastError: null });
    await as((tx) => removeDomain(tx, subAccountId, id));
  });

  it("no certificate is asked for before DNS is right, or for a domain that already works", async () => {
    const { project, calls } = await pointed("quiet.example.net");
    project.get("quiet.example.net")!.misconfigured = true;
    await runCustomDomainChecks(run);
    https.set("quiet.example.net", "ok");
    project.get("quiet.example.net")!.misconfigured = false;
    expect(await checkClientDomain(as, await statusOf("quiet.example.net"))).toMatchObject({ status: "active" });
    expect(ordered(calls)).toEqual([]);
  });

  it("waits 2, 5, 15, 30 and 60 minutes, then it's a problem, the agency is emailed once, and it still recovers by itself", async () => {
    const host = "slow.example.net";
    const { calls } = await pointed(host);
    certs.set(host, { status: 400, code: "dns_error", message: "NXDOMAIN looking up A for slow.example.net" });
    for (const [i, minutes] of [2, 5, 15, 30, 60].entries()) {
      expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 1 });
      expect(await statusOf(host)).toMatchObject({ status: "issuing_ssl", sslAttempts: i + 1, statusDetail: expect.stringContaining("can't see the new DNS record") });
      expect(await minutesToNext(host)).toBe(minutes);
      expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 0 });
      await due(host);
    }
    const mails: { to: string; subject: string; text: string }[] = [];
    const alerts = () => runDomainSslAlerts(run, { origin: "https://app.example.test", send: async (m) => void mails.push(m as never) });
    expect(await alerts()).toMatchObject({ domains: 0 });
    await as((tx) => setAgencyAlertEmails(tx, agencyId, ["ops@asr.example"]));
    await runCustomDomainChecks(run);
    expect(ordered(calls)).toHaveLength(6);
    expect(await statusOf(host)).toMatchObject({ status: "error", sslAttempts: 6, statusDetail: expect.stringContaining("Try again now"), sslLastError: expect.stringContaining("NXDOMAIN") });
    expect(await alerts()).toEqual({ domains: 1, sent: 2, failed: 0 });
    expect(mails.map((m) => m.to).sort()).toEqual(["ops@asr.example", "owner@example.com"]);
    expect(mails[0]!.subject).toBe("Demo Clinic: slow.example.net needs attention");
    expect(mails[0]!.text).toContain("can't see the new DNS record");
    expect(mails[0]!.text).toContain(`https://app.example.test/s/${subAccountId}/pages/domains`);
    expect(await alertedAt(host)).not.toBeNull();

    // Tried again a day later: still a problem, no second email.
    await due(host);
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 1 });
    expect((await statusOf(host)).status).toBe("error");
    expect(await alerts()).toMatchObject({ domains: 0 });
    // And once it works, everything starts fresh.
    certs.set(host, "issued");
    await due(host);
    expect(await runCustomDomainChecks(run)).toMatchObject({ active: 1 });
    expect(await statusOf(host)).toMatchObject({ status: "active", statusDetail: null, sslAttempts: 0, sslLastError: null });
    expect(await alertedAt(host)).toBeNull();
  });

  it("a CAA record is a problem at once; Try again now starts over after it's fixed, at most every 45 seconds", async () => {
    const host = "caa.example.net";
    const { id, calls } = await pointed(host);
    certs.set(host, CAA);
    await runCustomDomainChecks(run);
    expect(await statusOf(host)).toMatchObject({ status: "error", sslAttempts: 1, statusDetail: expect.stringContaining("letsencrypt.org") });
    expect(await runDomainSslAlerts(run, { origin: null, send: async () => {} })).toMatchObject({ domains: 1 });

    const again = async () => {
      const check = (await checkClientDomain(as, await statusOf(host), { forceCertIssue: true }))!;
      await as((tx) => setDomainStatus(tx, subAccountId, id, check));
      return check;
    };
    // Straight away: looked at, but nothing asked for.
    calls.length = 0;
    expect(await again()).toMatchObject({ status: "error" });
    expect(ordered(calls)).toEqual([]);
    certs.delete(host);
    await t.admin.execute(sql`update domains set ssl_last_attempt_at = now() - interval '1 minute' where hostname = ${host}`);
    expect(await again()).toMatchObject({ status: "issuing_ssl", ssl: { attempts: 1 } });
    expect(ordered(calls)).toEqual([`cert ${host}`]);
    // Told about already: not again until it was connected.
    expect(await alertedAt(host)).not.toBeNull();
    // Pressing it while it's being issued doesn't use up an automatic attempt.
    await t.admin.execute(sql`update domains set ssl_last_attempt_at = now() - interval '1 minute' where hostname = ${host}`);
    const next = (await statusOf(host)).sslNextRetryAt;
    expect((await again()).ssl).toMatchObject({ attempts: 1, nextRetryAt: next });
  });

  it("an old website that still answers over HTTPS doesn't count, and no second certificate is asked for meanwhile", async () => {
    const host = "moved.example.net";
    const { calls } = await pointed(host);
    https.set(host, "old_host");
    await runCustomDomainChecks(run);
    expect(await statusOf(host)).toMatchObject({ status: "issuing_ssl", statusDetail: expect.stringContaining("old website") });
    await due(host);
    await runCustomDomainChecks(run);
    expect(ordered(calls)).toEqual([`cert ${host}`]);
    // Already connected: a missing header alone doesn't take it offline.
    expect(await checkClientDomain(as, { hostname: host, status: "active" })).toMatchObject({ status: "active" });
    https.set(host, "ok");
    await due(host);
    expect(await runCustomDomainChecks(run)).toMatchObject({ active: 1 });
  });

  it("says what's wrong for a rate limit (and waits as long as told) and Cloudflare's proxy", async () => {
    const host = "limits.example.net";
    await pointed(host);
    certs.set(host, { status: 429, code: "rate_limited", message: "Too many requests", retryAfter: 3600 });
    await runCustomDomainChecks(run);
    expect((await statusOf(host)).statusDetail).toContain("limiting new requests");
    expect(await minutesToNext(host)).toBe(60);
    https.set(host, 526);
    certs.delete(host);
    await due(host);
    await runCustomDomainChecks(run);
    expect((await statusOf(host)).statusDetail).toContain("orange cloud");
  });

  it("a failed connection to Vercel keeps a domain where it was, and an unanswered DNS check never makes it live", async () => {
    const host = "blip.example.net";
    const { calls } = await pointed(host);
    await runCustomDomainChecks(run);
    await due(host);
    vi.stubGlobal("fetch", async () => {
      throw new Error("getaddrinfo ENOTFOUND api.vercel.com");
    });
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 1 });
    expect(await statusOf(host)).toMatchObject({ status: "issuing_ssl", sslAttempts: 1 });
    https.set(host, "ok");
    calls.length = 0;
    vi.stubGlobal("fetch", async (input: string | URL) => (String(input).includes("/config") ? new Response("{}", { status: 500 }) : new Response(JSON.stringify({ verified: true }), { status: 200, headers: { server: "Vercel" } })));
    expect(await checkClientDomain(as, await statusOf(host))).toMatchObject({ status: "issuing_ssl" });
  });

  it("www. gets its own certificate when it points here, and never holds the root domain back", async () => {
    const host = "rooted.com";
    const { project, calls } = await pointed(host);
    certs.set(host, "issued");
    const www = "www.rooted.com";
    project.set(www, { ...live, misconfigured: true, redirect: host, redirectStatusCode: 308 });
    https.set(www, "no_certificate");
    expect(await checkClientDomain(as, await statusOf(host))).toMatchObject({ status: "active", detail: null, www: { hostname: www, status: "not_pointed" } });
    expect(ordered(calls)).toEqual([`cert ${host}`]);

    project.get(www)!.misconfigured = false;
    certs.set(www, CAA);
    await runCustomDomainChecks(run);
    expect(ordered(calls)).toEqual([`cert ${host}`, `cert ${www}`]);
    expect(await statusOf(host)).toMatchObject({ status: "active", statusDetail: expect.stringContaining(`${www} isn't ready yet`) });
    // Tried hourly until it works.
    certs.set(www, "issued");
    await t.admin.execute(sql`update domains set checked_at = now() - interval '61 minutes', ssl_last_attempt_at = now() - interval '61 minutes' where hostname = ${host}`);
    expect(await runCustomDomainChecks(run)).toMatchObject({ checked: 1, active: 1 });
    expect(await statusOf(host)).toMatchObject({ status: "active", statusDetail: null });
  });

  it("only the server saves attempts and claims alerts", async () => {
    for (const call of [sql`select * from app.domain_ssl_alerts_claim(5)`, sql`select app.set_custom_domain_check(gen_random_uuid(), 'active', null, '[]'::jsonb, '{}'::jsonb)`]) {
      const error = await as((tx) => tx.execute(call)).catch((e: unknown) => e);
      expect((error as { cause?: { code?: string } }).cause?.code).toBe("42501");
    }
  });
});

describe("a root domain's www. redirect", () => {
  const live: FakeDomain = { verified: true, misconfigured: false };
  const add = (hostname: string, purpose: "site" | "portal" = "site") => as((tx) => addDomain(tx, { agencyId, subAccountId }, hostname, null, purpose));
  const remove = async (hostname: string) => {
    const d = await statusOf(hostname);
    await as((tx) => removeDomain(tx, subAccountId, d.id));
    await disconnectClientDomain(as, hostname);
  };
  const redirect = (apex: string) => ({ redirect: apex, redirectStatusCode: 308 });

  it.each([["6ddestiny.life", "site"], ["tribe.co.in", "portal"]] as const)("is registered with %s (%s) and removed with it", async (apex, purpose) => {
    setup();
    const project = new Map<string, FakeDomain>();
    const calls = fakeVercel(project);
    await add(apex, purpose);
    expect(await connectClientDomain(as, apex)).toMatchObject({ status: "pending" });
    expect(project.get(`www.${apex}`)).toMatchObject(redirect(apex));
    // Again: already there, so nothing is added twice.
    calls.length = 0;
    await checkClientDomain(as, { hostname: apex, status: "pending" });
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
    await remove(apex);
    expect([...project.keys()]).toEqual([]);
  });

  it("isn't registered for a subdomain", async () => {
    setup();
    const project = new Map<string, FakeDomain>();
    fakeVercel(project);
    await connectClientDomain(as, "learn.example.com");
    await connectClientDomain(as, "www.example.com");
    expect([...project.keys()]).toEqual(["learn.example.com", "www.example.com"]);
  });

  it("is backfilled by the background check of a domain connected before", async () => {
    setup();
    const { id } = await add("older.com");
    await as((tx) => setDomainStatus(tx, subAccountId, id, { status: "active", detail: null, records: [] }));
    await t.admin.execute(sql`update domains set checked_at = case when hostname = 'older.com' then now() - interval '25 hours' else now() end`);
    const project = new Map([["older.com", { ...live }]]);
    fakeVercel(project);
    expect(await runCustomDomainChecks(run)).toEqual({ automatic: true, checked: 1, active: 1, readded: 0 });
    expect(project.get("www.older.com")).toMatchObject(redirect("older.com"));
  });

  it("owned by another Vercel project, or failing, is only logged", async () => {
    setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const project = new Map([["older.com", { ...live }]]);
    fakeVercel(project);
    elsewhere.add("www.older.com");
    expect(await checkClientDomain(as, { hostname: "older.com", status: "active" })).toMatchObject({ status: "active" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("domain_already_in_use"));
    expect(project.has("www.older.com")).toBe(false);
    elsewhere.clear();
    expect(await checkClientDomain(async () => Promise.reject(new Error("db down")), { hostname: "older.com", status: "active" })).toMatchObject({ status: "active" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("db down"));
  });

  it("is left alone when someone set www. up differently, and never made into a loop", async () => {
    setup();
    const project = new Map<string, FakeDomain>([["older.com", { ...live }], ["www.older.com", { ...live, redirect: null }]]);
    fakeVercel(project);
    await checkClientDomain(as, { hostname: "older.com", status: "active" });
    await disconnectClientDomain(as, "older.com");
    expect([...project.keys()]).toEqual(["www.older.com"]);
    // The root domain redirects somewhere itself.
    project.clear();
    project.set("older.com", { ...live, redirect: "www.older.com" });
    await checkClientDomain(as, { hostname: "older.com", status: "active" });
    expect([...project.keys()]).toEqual(["older.com"]);
  });

  it("becomes a domain of its own when it's added here, stays when the root domain goes, and comes back as the redirect", async () => {
    setup();
    const project = new Map<string, FakeDomain>();
    fakeVercel(project);
    await add("both.com");
    await connectClientDomain(as, "both.com");
    await add("www.both.com");
    await connectClientDomain(as, "www.both.com");
    expect(project.get("www.both.com")!.redirect).toBeNull();
    await remove("www.both.com");
    expect(project.get("www.both.com")).toMatchObject(redirect("both.com"));

    await add("www.both.com");
    await connectClientDomain(as, "www.both.com");
    await remove("both.com");
    expect([...project.keys()]).toEqual(["www.both.com"]);
    // Added while www. is a domain here but missing at the host: not registered as a redirect.
    project.clear();
    await add("both.com");
    await connectClientDomain(as, "both.com");
    expect([...project.keys()]).toEqual(["both.com"]);
  });

  it("can't be taken by another account or another agency", async () => {
    await add("mine.com");
    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
    await expect(as((tx) => addDomain(tx, { agencyId, subAccountId: other }, "www.mine.com"))).rejects.toThrow("already connected to an account");
    const rival = await t.createUser("rival@example.com");
    const rivalAgency = await withUser(t.admin, { sub: rival }, (tx) => createAgency(tx, { name: "Rival", slug: "rival" }));
    await expect(withUser(t.admin, { sub: rival }, (tx) => setAgencyAppDomain(tx, rivalAgency, "www.mine.com"))).rejects.toThrow("already in use");
    expect(await as((tx) => setAgencyAppDomain(tx, agencyId, "www.mine.com"))).toBe("www.mine.com");
  });

  it("the lookup says yes or no to signed-in people and the server, and nothing to visitors", async () => {
    const ask = (host: string) => sql`select app.hostname_in_use(${host}) as r`;
    const rival = await t.createUser("someone@example.com");
    for (const [host, r] of [["Mine.com", true], ["www.mine.com", true], ["free.example", false]] as const) {
      expect((await withUser(t.admin, { sub: rival }, (tx) => tx.execute(ask(host))))[0]).toEqual({ r });
      expect((await run((tx) => tx.execute(ask(host))))[0]).toEqual({ r });
    }
    const error = await withAnon(t.admin, (tx) => tx.execute(ask("mine.com"))).catch((e: unknown) => e);
    expect((error as { cause?: { code?: string } }).cause?.code).toBe("42501");
  });
});
