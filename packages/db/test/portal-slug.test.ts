import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser } from "../src/client";
import { subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/** Portal address (0956/0957, docs/COURSES.md "Portal address"): the slug, app.portal_route and app.portal_address. */

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subId: string;
let otherSub: string;

const code = (p: Promise<unknown>) => p.then(() => undefined, (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code);
const address = (sub: string) => withService(t.admin, async (tx) => (await tx.execute<{ a: string | null }>(sql`select app.portal_address_of(${sub}) as a`))[0]!.a);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  const ids = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.insert(subAccounts).values([{ agencyId, name: "Client" }, { agencyId, name: "Other" }]).returning()).map((r) => r.id));
  subId = ids[0]!;
  otherSub = ids[1]!;
  await withUser(t.admin, { sub: outsider }, (tx) => tx.execute(sql`select app.create_agency('Elsewhere', 'elsewhere')`));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("portal address", () => {
  it("takes 3–32 lowercase letters, numbers and hyphens, unique across accounts", async () => {
    for (const bad of ["ab", "-abc", "abc-", "ABC", "a b c", "a".repeat(33), "12345678-1234-1234-1234-123456789012"]) {
      expect(await code(t.admin.execute(sql`insert into portal_settings (agency_id, sub_account_id, slug) values (${agencyId}, ${subId}, ${bad})`)), bad).toBe("23514");
    }
    await withUser(t.admin, { sub: owner }, (tx) => tx.execute(sql`insert into portal_settings (agency_id, sub_account_id, slug) values (${agencyId}, ${subId}, 'yoga-club')`));
    expect(await code(t.admin.execute(sql`insert into portal_settings (agency_id, sub_account_id, slug) values (${agencyId}, ${otherSub}, 'yoga-club')`))).toBe("23505");
  });

  it("finds the account by its slug or id, for visitors", async () => {
    const route = (key: string) => withAnon(t.admin, async (tx) => [...(await tx.execute<{ sub_account_id: string; slug: string | null; portal_id: string }>(sql`select * from app.portal_route(${key})`))]);
    // An account's first portal has the account's id (docs/MULTI-PORTAL.md).
    expect(await route("yoga-club")).toEqual([{ sub_account_id: subId, slug: "yoga-club", portal_id: subId }]);
    expect(await route(subId)).toEqual([{ sub_account_id: subId, slug: "yoga-club", portal_id: subId }]);
    expect(await route(otherSub)).toEqual([{ sub_account_id: otherSub, slug: null, portal_id: otherSub }]);
    expect(await route("nobody-here")).toEqual([]);
    expect(await route("../x")).toEqual([]);
  });

  it("is the portal domain, then a site domain, then the agency's app domain, then the app's address", async () => {
    expect(await address(otherSub)).toBe(`/learn/${otherSub}`);
    expect(await address(subId)).toBe("/learn/yoga-club");
    await t.admin.execute(sql`update agencies set branding = branding || '{"appDomain":"app.agency.test","appDomainStatus":"pending"}' where id = ${agencyId}`);
    expect(await address(subId)).toBe("/learn/yoga-club");
    await t.admin.execute(sql`update agencies set branding = branding || '{"appDomainStatus":"active"}' where id = ${agencyId}`);
    expect(await address(subId)).toBe("https://app.agency.test/learn/yoga-club");
    await t.admin.execute(sql`insert into domains (agency_id, sub_account_id, hostname, status) values (${agencyId}, ${subId}, 'site.client.test', 'active')`);
    expect(await address(subId)).toBe("https://site.client.test/learn/yoga-club");
    await t.admin.execute(sql`insert into domains (agency_id, sub_account_id, hostname, status, purpose) values (${agencyId}, ${subId}, 'learn.client.test', 'pending', 'portal')`);
    expect(await address(subId)).toBe("https://site.client.test/learn/yoga-club");
    await t.admin.execute(sql`update domains set status = 'active' where hostname = 'learn.client.test'`);
    expect(await address(subId)).toBe("https://learn.client.test");
    expect(await address(otherSub)).toBe(`https://app.agency.test/learn/${otherSub}`);
  });

  it("is for the account's own team only", async () => {
    const asTeam = (user: string) => withUser(t.admin, { sub: user }, async (tx) => (await tx.execute<{ a: string | null }>(sql`select app.portal_address(${subId}) as a`))[0]!.a);
    expect(await asTeam(owner)).toBe("https://learn.client.test");
    expect(await asTeam(outsider)).toBeNull();
    expect(await code(withUser(t.admin, { sub: owner }, (tx) => tx.execute(sql`select app.portal_address_of(${subId})`)))).toBe("42501");
    expect(await code(withAnon(t.admin, (tx) => tx.execute(sql`select app.portal_address(${subId})`)))).toBe("42501");
  });
});
