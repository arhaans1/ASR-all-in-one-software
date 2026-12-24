import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { domains, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/** app.client_public_hosts (1512; docs/FUNNELS.md "Links in messages on the client's domain"): which domain, and who may ask. */

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let sub: string;
let other: string;

type Hosts = { link_host: string | null; site_host: string | null; agency_host: string | null };
const ask = (id: string, preferred: string | null = null) => async (tx: UserTx) => [...(await tx.execute<Hosts>(sql`select * from app.client_public_hosts(${id}::uuid, ${preferred})`))];
const hosts = async (id: string, preferred: string | null = null) => (await withService(t.admin, ask(id, preferred)))[0];
const code = (p: Promise<unknown>) => p.then(() => undefined, (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code);
const day = (d: number) => new Date(Date.UTC(2026, 0, d));
const status = (hostname: string, s: string) => t.admin.execute(sql`update domains set status = ${s} where hostname = ${hostname}`);
const none = { link_host: null, site_host: null, agency_host: null };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  [sub, other] = (await withUser(t.admin, { sub: owner }, async (tx) => (await tx.insert(subAccounts).values([{ agencyId, name: "Client" }, { agencyId, name: "Other" }]).returning()).map((r) => r.id))) as [string, string];
  await withUser(t.admin, { sub: outsider }, (tx) => tx.execute(sql`select app.create_agency('Elsewhere', 'elsewhere')`));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("app.client_public_hosts", () => {
  it("answers only with working domains: the oldest site domain, else a portal's", async () => {
    expect(await hosts(sub)).toEqual(none);
    await t.admin.insert(domains).values([
      { agencyId, subAccountId: sub, hostname: "first.client.test", status: "pending", createdAt: day(1) },
      { agencyId, subAccountId: sub, hostname: "second.client.test", status: "error", createdAt: day(2) },
    ]);
    expect(await hosts(sub)).toEqual(none); // waiting for DNS, or broken
    await t.admin.insert(domains).values({ agencyId, subAccountId: sub, hostname: "learn.client.test", status: "active", purpose: "portal", createdAt: day(1) });
    expect(await hosts(sub)).toEqual({ ...none, link_host: "learn.client.test" }); // shared links only: a portal domain has no pages
    await status("second.client.test", "active");
    expect(await hosts(sub)).toEqual({ ...none, link_host: "second.client.test", site_host: "second.client.test" });
    await status("first.client.test", "active");
    expect(await hosts(sub)).toEqual({ ...none, link_host: "first.client.test", site_host: "first.client.test" });
    await status("first.client.test", "error");
    expect((await hosts(sub))!.link_host).toBe("second.client.test");
    expect(await hosts(other)).toEqual(none); // another account of the same agency
  });

  it("keeps the preferred address only while it's one of the account's working domains", async () => {
    await status("first.client.test", "active");
    expect(await hosts(sub, " Second.Client.test ")).toMatchObject({ link_host: "second.client.test", site_host: "second.client.test" });
    expect(await hosts(sub, "learn.client.test")).toMatchObject({ link_host: "learn.client.test", site_host: "first.client.test" });
    await status("second.client.test", "pending");
    expect((await hosts(sub, "second.client.test"))!.link_host).toBe("first.client.test");
    expect(await hosts(other, "first.client.test")).toEqual(none);
  });

  it("the agency's app domain: only when asked for, active, and the account has no working domain", async () => {
    await t.admin.execute(sql`update agencies set branding = branding || '{"appDomain":"App.Agency.test","appDomainStatus":"pending"}' where id = ${agencyId}`);
    expect(await hosts(other, "app.agency.test")).toEqual(none);
    await t.admin.execute(sql`update agencies set branding = branding || '{"appDomainStatus":"active"}' where id = ${agencyId}`);
    expect(await hosts(other, "app.agency.test")).toEqual({ ...none, agency_host: "app.agency.test" });
    expect(await hosts(other)).toEqual(none);
    expect(await hosts(sub, "app.agency.test")).toMatchObject({ link_host: "first.client.test", agency_host: null });
  });

  it("is for the server and people who can open the account; never for visitors", async () => {
    expect((await withUser(t.admin, { sub: owner }, ask(sub)))[0]).toMatchObject({ link_host: "first.client.test" });
    expect(await withUser(t.admin, { sub: outsider }, ask(sub, "first.client.test"))).toEqual([]);
    expect(await code(withAnon(t.admin, ask(sub)))).toBe("42501");
  });

  it("a deleted account has no address", async () => {
    await t.admin.execute(sql`update sub_accounts set deleted_at = now() where id = ${sub}`);
    expect(await withService(t.admin, ask(sub))).toEqual([]);
    await t.admin.execute(sql`update sub_accounts set deleted_at = null where id = ${sub}`);
  });
});
