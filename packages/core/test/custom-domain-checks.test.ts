import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addDomain, createAgency, createSubAccount, listDomains, runCustomDomainChecks } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

/** A pretend Vercel project: which domains it has, whether each is verified and whether its DNS points here. */
type FakeDomain = { verified: boolean; misconfigured: boolean };
function fakeVercel(project: Map<string, FakeDomain>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}`);
    expect(url.searchParams.get("teamId")).toBe("team_test");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok_test");
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    let m = url.pathname.match(/^\/v9\/projects\/prj_test\/domains\/([^/]+)(\/verify)?$/);
    if (m) {
      const d = project.get(m[1]!);
      if (!d) return json(404, { error: { code: "not_found" } });
      if (m[2]) return json(200, { verified: d.verified });
      return json(200, { name: m[1], verified: d.verified, verification: d.verified ? [] : [{ type: "TXT", domain: `_vercel.${m[1]!.split(".").slice(1).join(".")}`, value: "vc-domain-verify=abc" }] });
    }
    if (url.pathname === "/v10/projects/prj_test/domains" && method === "POST") {
      const name = (JSON.parse(String(init?.body)) as { name: string }).name;
      project.set(name, { verified: true, misconfigured: true });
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
