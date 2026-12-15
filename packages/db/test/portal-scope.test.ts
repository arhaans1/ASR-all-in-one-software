import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Several member portals per client account (1415/1416, docs/MULTI-PORTAL.md): with app.portal_id set (the portal's
 * server, after the signed session) the portal's functions see only that portal; unset, the whole account as before.
 */

let t: TestDb;
let owner: string;
let agencyId: string;
let subId: string;
let vip: string;
let mainCourse: string;
let vipCourse: string;
let vipGroup: string;
let vipOnly: string;
let mainOnly: string;

const one = async <T>(q: SQL) => ((await t.admin.execute(q)) as unknown as T[])[0]!;
/**
 * One transaction with a portal named, as the portal's server does (null: none, like team pages and jobs). Some of these
 * functions are only called from others, so this runs as the test's superuser; grants are checked separately below.
 */
const inPortal = <T>(portal: string | null, fn: (tx: UserTx) => Promise<T>) =>
  t.admin.transaction(async (tx) => {
    if (portal) await tx.execute(sql`select set_config('app.portal_id', ${portal}, true)`);
    return fn(tx as unknown as UserTx);
  });
const value = async <T>(tx: UserTx, q: SQL) => ((await tx.execute(q)) as unknown as { v: T }[])[0]!.v;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  vip = (await one<{ id: string }>(sql`insert into portals (agency_id, sub_account_id, name) values (${agencyId}, ${subId}, 'VIP') returning id`)).id;
  mainCourse = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Main course', 'published') returning id`)).id;
  vipCourse = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, portal_id, title, status) values (${agencyId}, ${subId}, ${vip}, 'VIP course', 'published') returning id`)).id;
  vipGroup = (await one<{ id: string }>(sql`select id from communities where course_id = ${vipCourse}`)).id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${vipGroup}`);
  vipOnly = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Vee', 'vip@example.com') returning id`)).id;
  mainOnly = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Em', 'main@example.com') returning id`)).id;
  await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subId}, ${vipCourse}, ${vipOnly}), (${agencyId}, ${subId}, ${mainCourse}, ${mainOnly})`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("member portals: scoping", () => {
  it("a member is a member of their course's portal only; unset, anywhere in the account", async () => {
    const access = (portal: string | null, contact: string) => inPortal(portal, (tx) => value<boolean>(tx, sql`select app.student_has_access(${subId}, ${contact}) as v`));
    expect(await access(vip, vipOnly)).toBe(true);
    expect(await access(subId, vipOnly)).toBe(false);
    expect(await access(subId, mainOnly)).toBe(true);
    expect(await access(vip, mainOnly)).toBe(false);
    expect(await access(null, vipOnly)).toBe(true);
    expect(await access(null, mainOnly)).toBe(true);
    // Signing in: the lookup finds members of this portal only.
    const lookup = (portal: string | null, email: string) => inPortal(portal, async (tx) => (await tx.execute(sql`select * from app.student_lookup(${subId}, ${email})`)).length);
    expect(await lookup(vip, "vip@example.com")).toBe(1);
    expect(await lookup(subId, "vip@example.com")).toBe(0);
  });

  it("lists the portal's own courses and groups", async () => {
    type Space = { courses: { id: string; access: boolean }[]; groups: { id: string; access: boolean }[] };
    const space = (portal: string, contact: string) => inPortal(portal, (tx) => value<Space>(tx, sql`select app.student_space(${subId}, ${contact}) as v`));
    const inVip = await space(vip, vipOnly);
    expect(inVip.courses.map((c) => c.id)).toEqual([vipCourse]);
    expect(inVip.groups.map((g) => [g.id, g.access])).toEqual([[vipGroup, true]]);
    const inMain = await space(subId, vipOnly);
    expect(inMain.courses.map((c) => [c.id, c.access])).toEqual([[mainCourse, false]]);
    expect(inMain.groups.map((g) => g.id)).not.toContain(vipGroup);
    // A group of another portal isn't theirs here, even with the course bought.
    expect(await inPortal(subId, (tx) => value<boolean>(tx, sql`select app.community_is_member(${subId}, ${vipOnly}, ${vipGroup}) as v`))).toBe(false);
    expect(await inPortal(vip, (tx) => value<boolean>(tx, sql`select app.community_is_member(${subId}, ${vipOnly}, ${vipGroup}) as v`))).toBe(true);
  });

  it("gives each portal its own main community, member count and settings", async () => {
    const general = (portal: string) => inPortal(portal, (tx) => value<string>(tx, sql`select app.ensure_general_community(${subId}) as v`));
    const mainGeneral = await general(subId);
    const vipGeneral = await general(vip);
    expect(vipGeneral).not.toBe(mainGeneral);
    expect(await general(vip)).toBe(vipGeneral);
    expect((await one<{ portal_id: string }>(sql`select portal_id from communities where id = ${vipGeneral}`)).portal_id).toBe(vip);
    expect(await inPortal(null, (tx) => value<number>(tx, sql`select app.community_member_count(${vipGeneral}) as v`))).toBe(1);
    expect(await inPortal(null, (tx) => value<number>(tx, sql`select app.community_member_count(${mainGeneral}) as v`))).toBe(1);
    // Each portal's own look.
    await t.admin.execute(sql`insert into portal_settings (agency_id, sub_account_id, portal_id, portal_name) values (${agencyId}, ${subId}, ${vip}, 'VIP Club'), (${agencyId}, ${subId}, ${subId}, 'Main Club')`);
    const name = (portal: string) => inPortal(portal, (tx) => value<string>(tx, sql`select app.portal_look(${subId}) ->> 'name' as v`));
    expect(await name(vip)).toBe("VIP Club");
    expect(await name(subId)).toBe("Main Club");
  });

  it("finds a portal by its id, address name or domain; an archived one has no address", async () => {
    const route = (key: string) => withAnon(t.admin, async (tx) => [...(await tx.execute(sql`select * from app.portal_route(${key})`))]);
    expect(await route(vip)).toEqual([{ sub_account_id: subId, slug: null, portal_id: vip }]);
    await t.admin.execute(sql`update portal_settings set slug = 'vip-club' where portal_id = ${vip}`);
    expect(await route("vip-club")).toEqual([{ sub_account_id: subId, slug: "vip-club", portal_id: vip }]);
    expect(await route(subId)).toEqual([{ sub_account_id: subId, slug: null, portal_id: subId }]);
    // Both portals can have a domain.
    await t.admin.execute(sql`insert into domains (agency_id, sub_account_id, hostname, status, purpose) values (${agencyId}, ${subId}, 'members.client.test', 'active', 'portal')`);
    await t.admin.execute(sql`insert into domains (agency_id, sub_account_id, portal_id, hostname, status, purpose) values (${agencyId}, ${subId}, ${vip}, 'vip.client.test', 'active', 'portal')`);
    const domain = (host: string) => withAnon(t.admin, async (tx) => [...(await tx.execute(sql`select sub_account_id, purpose, portal_id from app.resolve_domain(${host})`))]);
    expect(await domain("members.client.test")).toEqual([{ sub_account_id: subId, purpose: "portal", portal_id: subId }]);
    expect(await domain("vip.client.test")).toEqual([{ sub_account_id: subId, purpose: "portal", portal_id: vip }]);
    const address = (portal: string) => withService(t.admin, (tx) => value<string>(tx, sql`select app.portal_address_of(${portal}::uuid) as v`));
    expect(await address(vip)).toBe("https://vip.client.test");
    expect(await address(subId)).toBe("https://members.client.test");
    await t.admin.execute(sql`delete from domains where hostname = 'vip.client.test'`);
    expect(await address(vip)).toBe("/learn/vip-club");
    await t.admin.execute(sql`update portals set status = 'archived' where id = ${vip}`);
    expect(await route(vip)).toEqual([]);
    expect(await route("vip-club")).toEqual([]);
    await t.admin.execute(sql`update portals set status = 'active' where id = ${vip}`);
  });

  it("answers the server's own questions: which portal, in which account, and who has no access", async () => {
    const run = <T>(q: SQL) => withService(t.admin, (tx) => value<T>(tx, q));
    expect(await run(sql`select app.portal_of('course', ${vipCourse}::uuid) as v`)).toBe(vip);
    expect(await run(sql`select app.portal_of('community', ${vipGroup}::uuid) as v`)).toBe(vip);
    expect(await run(sql`select app.portal_of('course', ${mainCourse}::uuid) as v`)).toBe(subId);
    expect(await run(sql`select app.portal_in_account(${vip}::uuid, ${subId}::uuid) as v`)).toBe(true);
    expect(await run(sql`select app.portal_in_account(${vip}::uuid, ${agencyId}::uuid) as v`)).toBe(false);
    const noAccess = (portal: string | null, email: string) => inPortal(portal, async (tx) => [...(await tx.execute<{ contact_id: string }>(sql`select contact_id from app.portal_no_access(${subId}, ${email})`))].map((r) => r.contact_id));
    expect(await noAccess(subId, "vip@example.com")).toEqual([vipOnly]);
    expect(await noAccess(vip, "vip@example.com")).toEqual([]);
    expect(await noAccess(subId, "nobody@example.com")).toEqual([]);
    expect(await noAccess(null, "vip@example.com")).toEqual([]);
    // The portal's server (app_service) can ask.
    expect(await withService(t.admin, async (tx) => (await tx.execute(sql`select * from app.portal_no_access(${subId}, 'nobody@example.com')`)).length)).toBe(0);
    // Not for visitors or the team: the server's own.
    expect(await withAnon(t.admin, (tx) => tx.execute(sql`select app.portal_no_access(${subId}, 'vip@example.com')`)).then(() => "ran", () => "refused")).toBe("refused");
  });
});
