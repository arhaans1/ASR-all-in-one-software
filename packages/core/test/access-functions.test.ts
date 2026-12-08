import { agencies, agencyMembers, contacts, memberships, platformAdmins, subAccountMembers, subAccounts, supportGrants, withUser, type UserTx } from "@asr/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount } from "../src";

// Migration 0274 rewrote the access helpers that RLS policies call (plpgsql bodies, set-based my_permissions and
// feature states). access-fns-0273.sql holds them exactly as 0273 left them, in schema "legacy"; these tests call
// both for every person, place, key, module, feature, membership, contact and conversation, and expect the same.

let t: TestDb;
const u = {} as Record<
  "owner" | "staff" | "manager" | "clientAdmin" | "clientUser" | "closer" | "suspended" | "admin" | "platformOwner" | "visitor" | "subVisitor" | "outsider" | "freeOwner" | "goneOwner",
  string
>;
const ids = {} as Record<"agency" | "sub" | "paused" | "archived" | "suspendedSub" | "planned" | "freeAgency" | "freeSub" | "goneAgency" | "goneSub" | "other", string>;
const NIL = "00000000-0000-4000-8000-000000000000";
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const exec = (q: ReturnType<typeof sql>) => t.admin.execute(q);
/** Some helpers (membership_grants, feature_state, ...) aren't granted to `authenticated`; the security-definer
 * functions behave the same for any caller, so compare them as the owner with only the person's claims set. */
const asClaims = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) =>
  t.admin.transaction(async (tx) => {
    await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`);
    return fn(tx as unknown as UserTx);
  });

const membershipId = async (userId: string, subAccountId: string | null) =>
  (
    await t.admin
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.userId, userId), subAccountId ? eq(memberships.subAccountId, subAccountId) : isNull(memberships.subAccountId)))
  )[0]!.id;

beforeAll(async () => {
  t = await createTestDb();
  await t.admin.execute(sql.raw(await readFile(new URL("./access-fns-0273.sql", import.meta.url), "utf8")));
  for (const k of Object.keys({ owner: 1, staff: 1, manager: 1, clientAdmin: 1, clientUser: 1, closer: 1, suspended: 1, admin: 1, platformOwner: 1, visitor: 1, subVisitor: 1, outsider: 1, freeOwner: 1, goneOwner: 1 }) as (keyof typeof u)[])
    u[k] = await t.createUser(`${k}@example.com`);
  await t.admin.insert(platformAdmins).values([{ userId: u.admin }, { userId: u.visitor }, { userId: u.subVisitor }, { userId: u.platformOwner, role: "owner" }]);

  // Agency "Zeta" with a normal, a paused, an archived, a suspended and a client-plan account.
  ids.agency = await as(u.owner, (tx) => createAgency(tx, { name: "Zeta Studio", slug: "zeta" }));
  for (const [k, name] of [["sub", "Bakery"], ["paused", "Arcade"], ["archived", "Old Shop"], ["suspendedSub", "Gym"], ["planned", "Cafe"]] as const)
    ids[k] = await as(u.owner, (tx) => createSubAccount(tx, { agencyId: ids.agency, name }));
  await t.admin.update(subAccounts).set({ billingPausedAt: new Date(Date.now() - 86_400_000), billingPauseReason: "payment_failed" }).where(eq(subAccounts.id, ids.paused));
  await t.admin.update(subAccounts).set({ status: "suspended" }).where(eq(subAccounts.id, ids.suspendedSub));

  await t.admin.insert(agencyMembers).values([
    { agencyId: ids.agency, userId: u.staff, role: "staff" },
    { agencyId: ids.agency, userId: u.manager, role: "staff" },
  ]);
  await t.admin.insert(subAccountMembers).values([
    { subAccountId: ids.sub, agencyId: ids.agency, userId: u.clientAdmin, role: "admin" },
    { subAccountId: ids.paused, agencyId: ids.agency, userId: u.clientAdmin, role: "admin" },
    { subAccountId: ids.archived, agencyId: ids.agency, userId: u.clientAdmin, role: "admin" },
    { subAccountId: ids.sub, agencyId: ids.agency, userId: u.clientUser, role: "user", modules: ["contacts", "opportunities", "conversations"] },
    { subAccountId: ids.planned, agencyId: ids.agency, userId: u.clientUser, role: "user", modules: ["contacts", "payments", "social"] },
    { subAccountId: ids.planned, agencyId: ids.agency, userId: u.closer, role: "user", modules: ["contacts"] },
    { subAccountId: ids.sub, agencyId: ids.agency, userId: u.suspended, role: "admin" },
  ]);
  const staffM = await membershipId(u.staff, null);
  const managerM = await membershipId(u.manager, null);
  const clientUserM = await membershipId(u.clientUser, ids.sub);
  const closerM = await membershipId(u.closer, ids.planned);
  await exec(sql`update memberships set data_scope = 'assigned' where id = ${staffM}`);
  await exec(sql`update memberships set data_scope = 'team', role_id = (select id from roles where key = 'agency_manager' and agency_id is null) where id = ${managerM}`);
  await exec(sql`update memberships set data_scope = 'assigned' where id = ${clientUserM}`);
  await exec(sql`update memberships set status = 'suspended' where user_id = ${u.suspended}`);
  // Overrides: allow beyond the role, deny within it, and a deny on a module's view.
  await exec(sql`insert into membership_overrides (membership_id, permission_key, effect) values
    (${staffM}, 'contacts.delete', 'deny'), (${staffM}, 'funnels.custom_code', 'allow'),
    (${clientUserM}, 'opportunities.edit', 'allow'), (${clientUserM}, 'contacts.delete', 'deny'), (${clientUserM}, 'conversations.view', 'deny'),
    (${managerM}, 'reporting.view', 'deny')
    on conflict (membership_id, permission_key) do update set effect = excluded.effect`);
  // A custom sub-account role with a few keys.
  await exec(sql`insert into roles (key, level, agency_id, name, is_system, rank) values ('closer', 'sub_account', ${ids.agency}, 'Closer', false, 10)`);
  await exec(sql`insert into role_permissions (role_id, permission_key) select r.id, p.key from roles r, permissions p
    where r.key = 'closer' and r.agency_id = ${ids.agency} and p.key in ('contacts.view', 'contacts.edit', 'opportunities.view', 'opportunities.edit', 'payments.view', 'payments.edit')`);
  await exec(sql`update memberships set role_id = (select id from roles where key = 'closer' and agency_id = ${ids.agency}) where id = ${closerM}`);

  // Features: agency overrides, a client plan and per-account settings; one super-admin-only key switched on.
  await exec(sql`insert into agency_feature_overrides (agency_id, feature_key, state) values (${ids.agency}, 'funnels', 'locked'), (${ids.agency}, 'webinars', 'hidden'), (${ids.agency}, 'whatsapp_qr', 'enabled')`);
  await exec(sql`insert into plans (key, level, agency_id, name) values ('client-basic', 'sub_account', ${ids.agency}, 'Basic')`);
  await exec(sql`insert into plan_features (plan_id, feature_key, state) select p.id, f.k, f.s from plans p, (values ('opportunities', 'locked'), ('payments', 'enabled'), ('courses', 'hidden')) f(k, s) where p.key = 'client-basic'`);
  await exec(sql`update sub_accounts set plan_id = (select id from plans where key = 'client-basic') where id = ${ids.planned}`);
  await exec(sql`insert into sub_account_features (agency_id, sub_account_id, feature_key, state) values
    (${ids.agency}, ${ids.planned}, 'social', 'hidden'), (${ids.agency}, ${ids.planned}, 'courses', 'enabled'), (${ids.agency}, ${ids.sub}, 'reputation', 'locked'), (${ids.agency}, ${ids.sub}, 'funnels', 'enabled')`);
  await exec(sql`insert into agency_superadmin_keys (agency_id, permission_key) values (${ids.agency}, 'conversations.whatsapp_qr')`);

  // Teams, records and assignments for the data-scope helpers.
  const [team] = await t.admin.execute<{ id: string }>(sql`insert into teams (agency_id, sub_account_id, name) values (${ids.agency}, ${ids.sub}, 'Sales') returning id`);
  await exec(sql`insert into team_members (team_id, agency_id, sub_account_id, user_id) values (${team!.id}, ${ids.agency}, ${ids.sub}, ${u.manager}), (${team!.id}, ${ids.agency}, ${ids.sub}, ${u.clientUser})`);
  const contactRows = await t.admin
    .insert(contacts)
    .values([
      { agencyId: ids.agency, subAccountId: ids.sub, firstName: "Owned", ownerUserId: u.clientUser },
      { agencyId: ids.agency, subAccountId: ids.sub, firstName: "Assigned" },
      { agencyId: ids.agency, subAccountId: ids.sub, firstName: "Nobody's" },
      { agencyId: ids.agency, subAccountId: ids.planned, firstName: "Cafe lead", ownerUserId: u.closer },
    ])
    .returning({ id: contacts.id });
  await exec(sql`insert into contact_assignees (contact_id, agency_id, sub_account_id, user_id) values (${contactRows[1]!.id}, ${ids.agency}, ${ids.sub}, ${u.manager})`);
  await exec(sql`insert into conversations (agency_id, sub_account_id, contact_id, assigned_user_id) values
    (${ids.agency}, ${ids.sub}, ${contactRows[0]!.id}, ${u.clientUser}), (${ids.agency}, ${ids.sub}, ${contactRows[2]!.id}, null), (${ids.agency}, ${ids.planned}, ${contactRows[3]!.id}, ${u.manager})`);

  // A free-plan agency, an archived (deleted) agency, another agency; support grants agency-wide and for one account.
  ids.freeAgency = await as(u.freeOwner, (tx) => createAgency(tx, { name: "Alpha Agency", slug: "alpha" }));
  ids.freeSub = await as(u.freeOwner, (tx) => createSubAccount(tx, { agencyId: ids.freeAgency, name: "Dentist" }));
  await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, ids.freeAgency));
  ids.goneAgency = await as(u.goneOwner, (tx) => createAgency(tx, { name: "Gone Co", slug: "gone" }));
  ids.goneSub = await as(u.goneOwner, (tx) => createSubAccount(tx, { agencyId: ids.goneAgency, name: "Gone Shop" }));
  await t.admin.update(agencies).set({ deletedAt: new Date() }).where(eq(agencies.id, ids.goneAgency));
  await t.admin.update(subAccounts).set({ deletedAt: new Date() }).where(eq(subAccounts.id, ids.archived));
  ids.other = await as(u.outsider, (tx) => createAgency(tx, { name: "Other", slug: "other-x" }));
  await t.admin.insert(supportGrants).values([
    { agencyId: ids.agency, platformUserId: u.visitor, expiresAt: new Date(Date.now() + 3_600_000) },
    { agencyId: ids.agency, subAccountId: ids.sub, platformUserId: u.subVisitor, expiresAt: new Date(Date.now() + 3_600_000) },
    { agencyId: ids.freeAgency, platformUserId: u.subVisitor, expiresAt: new Date(Date.now() + 3_600_000), revokedAt: new Date() },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

type Args = { subs: string[]; agencies: string[]; users: string[]; memberships: string[]; contacts: string[]; conversations: string[] };

async function args(): Promise<Args> {
  const col = async (q: ReturnType<typeof sql>) => (await t.admin.execute<{ id: string }>(q)).map((r) => r.id);
  return {
    subs: [...(await col(sql`select id from sub_accounts order by id`)), NIL],
    agencies: [...(await col(sql`select id from agencies order by id`)), NIL],
    users: [...(await col(sql`select id from auth.users order by id`)), NIL],
    memberships: await col(sql`select id from memberships order by id`),
    contacts: [...(await col(sql`select id from contacts order by id`)), NIL],
    conversations: [...(await col(sql`select id from conversations order by id`)), NIL],
  };
}

/** Every helper, new and legacy, for one signed-in person: the mismatches, and how many calls returned true. */
async function compare(tx: UserTx, a: Args) {
  const uuids = (xs: string[]) => sql`${`{${xs.join(",")}}`}::uuid[]`;
  const [row] = await tx.execute<{ mismatches: string[] | null; calls: number; trues: number }>(sql`
    with subs as (select unnest(${uuids(a.subs)}) id),
    ags as (select unnest(${uuids(a.agencies)}) id),
    users as (select unnest(${uuids(a.users)}) id),
    mems as (select unnest(${uuids(a.memberships)}) id),
    cts as (select unnest(${uuids(a.contacts)}) id),
    convs as (select unnest(${uuids(a.conversations)}) id),
    keys as (select key, module from public.permissions union all select 'nope.view', 'nope'),
    mods as (select distinct module from public.permissions union all select 'nope'),
    feats as (select key from public.features union all select 'nope'),
    cmp(f, arg, n, o) as (
      select 'can', s.id || ' ' || k.key, app.can(s.id, k.key)::text, legacy.can(s.id, k.key)::text from subs s, keys k
      union all select 'key_features_enabled', s.id || ' ' || k.key, app.key_features_enabled(s.id, k.key, k.module)::text, legacy.key_features_enabled(s.id, k.key, k.module)::text from subs s, keys k
      union all select 'has_module', s.id || ' ' || m.module, app.has_module(s.id, m.module)::text, legacy.has_module(s.id, m.module)::text from subs s, mods m
      union all select 'in_scope', s.id || ' ' || us.id, app.in_scope(s.id, 'contacts', us.id)::text, legacy.in_scope(s.id, 'contacts', us.id)::text from subs s, users us
      union all select 'feature_state', s.id || ' ' || f.key, app.feature_state(s.id, f.key), legacy.feature_state(s.id, f.key) from subs s, feats f
      union all select 'agency_feature_state', g.id || ' ' || f.key, app.agency_feature_state(g.id, f.key), legacy.agency_feature_state(g.id, f.key) from ags g, feats f
      union all select 'membership_grants', m.id || ' ' || k.key, app.membership_grants(m.id, k.key)::text, legacy.membership_grants(m.id, k.key)::text from mems m, keys k
      union all select 'can_agency', g.id || ' ' || k.key, app.can_agency(g.id, k.key)::text, legacy.can_agency(g.id, k.key)::text from ags g, keys k
      union all select 'my_permissions', s.id::text, array(select app.my_permissions(s.id))::text, array(select legacy.my_permissions(s.id))::text from subs s
      union all select 'sub_account_feature_states', s.id::text,
        array(select row(x.feature_key, x.state)::text from app.sub_account_feature_states(s.id) x)::text,
        array(select row(x.feature_key, x.state)::text from legacy.sub_account_feature_states(s.id) x)::text from subs s
      union all select 'sub helpers', s.id::text,
        concat_ws(',', app.can_access_sub_account(s.id), app.can_manage_sub_account(s.id), app.is_sub_account_member(s.id), app.is_sub_account_admin(s.id), app.platform_sub_access(s.id), app.data_scope(s.id), app.media_can(s.id)),
        concat_ws(',', legacy.can_access_sub_account(s.id), legacy.can_manage_sub_account(s.id), legacy.is_sub_account_member(s.id), legacy.is_sub_account_admin(s.id), legacy.platform_sub_access(s.id), legacy.data_scope(s.id), legacy.media_can(s.id)) from subs s
      union all select 'agency helpers', g.id::text,
        concat_ws(',', app.is_agency_member(g.id), app.is_agency_owner(g.id), app.has_sub_account_in_agency(g.id), app.agency_live(g.id), app.platform_access(g.id, null)),
        concat_ws(',', legacy.is_agency_member(g.id), legacy.is_agency_owner(g.id), legacy.has_sub_account_in_agency(g.id), legacy.agency_live(g.id), legacy.platform_access(g.id, null)) from ags g
      union all select 'platform_access', g.id || ' ' || s.id, app.platform_access(g.id, s.id)::text, legacy.platform_access(g.id, s.id)::text from ags g, subs s
      union all select 'person helpers', us.id::text,
        concat_ws(',', app.can_see_profile(us.id), app.is_platform_admin(), app.is_platform_owner()),
        concat_ws(',', legacy.can_see_profile(us.id), legacy.is_platform_admin(), legacy.is_platform_owner()) from users us
      union all select 'can_host_for', s.id || ' ' || us.id, app.can_host_for(s.id, us.id)::text, legacy.can_host_for(s.id, us.id)::text from subs s, users us
      union all select 'scope_allows', s.id || ' ' || us.id, app.scope_allows(s.id, array[us.id])::text, legacy.scope_allows(s.id, array[us.id])::text from subs s, users us
      union all select 'contact helpers', s.id || ' ' || c.id,
        concat_ws(',', app.contact_in_scope(s.id, c.id), app.contact_users(c.id)::text),
        concat_ws(',', legacy.contact_in_scope(s.id, c.id), legacy.contact_users(c.id)::text) from subs s, cts c
      union all select 'record_in_scope', s.id || ' ' || c.id || ' ' || us.id, app.record_in_scope(s.id, us.id, c.id)::text, legacy.record_in_scope(s.id, us.id, c.id)::text from subs s, cts c, users us
      union all select 'conversation_in_scope', v.id::text, app.conversation_in_scope(v.id)::text, legacy.conversation_in_scope(v.id)::text from convs v
    )
    select array_agg(f || '(' || arg || '): ' || coalesce(n, 'null') || ' <> ' || coalesce(o, 'null')) filter (where n is distinct from o) as mismatches,
      count(*)::int as calls, count(*) filter (where n = 'true')::int as trues
    from cmp`);
  return row!;
}

describe("access helpers after 0274 return exactly what the 0273 versions did", () => {
  it("for every person, place, key, module, feature, membership and record", async () => {
    const a = await args();
    let calls = 0;
    for (const [name, who] of Object.entries(u)) {
      const r = await asClaims(who, (tx) => compare(tx, a));
      expect(r.mismatches ?? [], name).toEqual([]);
      expect(r.calls).toBeGreaterThan(4000);
      calls += r.calls;
    }
    // Not vacuous: the owner can do most things in their account, an outsider almost nothing there.
    const owner = await asClaims(u.owner, (tx) => compare(tx, a));
    const outsider = await asClaims(u.outsider, (tx) => compare(tx, a));
    expect(owner.trues).toBeGreaterThan(outsider.trues + 100);
    expect(calls).toBeGreaterThan(14 * 4000);
    // ~56k helper calls on both versions: well over the default 30 s on a busy CI runner.
  }, 180_000);

  it("covers the interesting cases (paused, archived, client plan, overrides, custom role, support grants)", async () => {
    const perms = (who: string, sub: string) => as(who, async (tx) => (await tx.execute<{ k: string }>(sql`select app.my_permissions(${sub}::uuid) as k`)).map((r) => r.k));
    expect(await perms(u.clientAdmin, ids.paused)).toEqual([]); // paused: the client's team is out
    expect((await perms(u.owner, ids.paused)).length).toBeGreaterThan(20); // the agency keeps access
    expect(await perms(u.clientAdmin, ids.archived)).toEqual([]);
    expect(await perms(u.suspended, ids.sub)).toEqual([]);
    expect(await perms(u.goneOwner, ids.goneSub)).toEqual([]);
    const closer = await perms(u.closer, ids.planned);
    expect(closer).toEqual(expect.arrayContaining(["contacts.view", "contacts.edit", "payments.view"]));
    expect(closer).not.toContain("opportunities.view"); // the client plan locks opportunities
    const client = await perms(u.clientUser, ids.sub);
    expect(client).toContain("opportunities.edit");
    expect(client).not.toContain("contacts.delete");
    expect(client).not.toContain("conversations.view");
    expect(await perms(u.owner, ids.sub)).toContain("conversations.whatsapp_qr");
    expect(await perms(u.freeOwner, ids.freeSub)).not.toContain("conversations.whatsapp_qr");
    const features = await as(u.clientUser, async (tx) =>
      Object.fromEntries((await tx.execute<{ feature_key: string; state: string }>(sql`select * from app.sub_account_feature_states(${ids.planned}::uuid)`)).map((r) => [r.feature_key, r.state])),
    );
    expect(features).toMatchObject({ social: "hidden", opportunities: "locked", courses: "enabled", funnels: "locked", webinars: "hidden" });
    expect(await as(u.subVisitor, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.platform_sub_access(${ids.sub}::uuid) as ok`))[0]!.ok)).toBe(true);
  });
});

// Migration 0280 remembers app.can / app.has_module / app.platform_sub_access / app.data_scope answers for the rest
// of one statement (the transaction-local setting app.access_memo). The rules moved unchanged into *_uncached
// copies; these tests check the remembered answers always equal a fresh one.
/** Every person x place x key: memoised (first call and repeat) vs uncached, in one statement. */
async function compareMemo(tx: UserTx, a: Args) {
  const uuids = (xs: string[]) => sql`${`{${xs.join(",")}}`}::uuid[]`;
  const [row] = await tx.execute<{ mismatches: string[] | null; calls: number; trues: number; memo: number }>(sql`
    with subs as (select unnest(${uuids(a.subs)}) id),
    keys as (select key from public.permissions union all select 'nope.view' union all select 'odd=key' union all select E'odd\nkey'),
    mods as (select distinct module from public.permissions union all select 'nope'),
    cmp(f, arg, n, r, o) as (
      select 'can', s.id || ' ' || k.key, app.can(s.id, k.key)::text, app.can(s.id, k.key)::text, app.can_uncached(s.id, k.key)::text from subs s, keys k
      union all select 'has_module', s.id || ' ' || m.module, app.has_module(s.id, m.module)::text, app.has_module(s.id, m.module)::text, app.has_module_uncached(s.id, m.module)::text from subs s, mods m
      union all select 'platform_sub_access', s.id::text, app.platform_sub_access(s.id)::text, app.platform_sub_access(s.id)::text, app.platform_sub_access_uncached(s.id)::text from subs s
      union all select 'data_scope', s.id::text, app.data_scope(s.id), app.data_scope(s.id), app.data_scope_uncached(s.id) from subs s
      union all select 'null sub', k.key, app.can(null, k.key)::text, app.has_module(null, k.key)::text, app.can_uncached(null, k.key)::text from keys k
    )
    select array_agg(f || '(' || arg || '): ' || coalesce(n, 'null') || ' / ' || coalesce(r, 'null') || ' <> ' || coalesce(o, 'null'))
        filter (where n is distinct from o or r is distinct from o or (f = 'null sub' and r is distinct from 'false')) as mismatches,
      count(*)::int as calls, count(*) filter (where o = 'true')::int as trues, length(current_setting('app.access_memo', true))::int as memo
    from cmp`);
  return row!;
}

describe("access memo (0280)", () => {
  it("remembered answers equal fresh ones for every person, place and key", async () => {
    const a = await args();
    for (const [name, who] of Object.entries(u)) {
      const r = await asClaims(who, (tx) => compareMemo(tx, a));
      expect(r.mismatches ?? [], name).toEqual([]);
      expect(r.calls).toBeGreaterThan(1000);
    }
    const owner = await asClaims(u.owner, (tx) => compareMemo(tx, a));
    expect(owner.trues).toBeGreaterThan(100);
    expect(owner.memo).toBeGreaterThan(80); // the memo was really used
  }, 180_000);

  /** Reads `expr` (as text), runs `write`, reads it again and fresh, all inside ONE top-level statement; rolled back. */
  async function probe(who: string, expr: string, fresh: string, write: string) {
    let out: string | undefined;
    await t.admin
      .transaction(async (tx) => {
        await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: who, role: "authenticated" })}, true)`);
        await tx.execute(
          sql.raw(`create function pg_temp.memo_probe() returns text language plpgsql as $p$
            declare a text; b text; c text;
            begin
              execute 'select (' || ${pgLit(expr)} || ')::text' into a;
              execute ${pgLit(write)};
              execute 'select (' || ${pgLit(expr)} || ')::text' into b;
              execute 'select (' || ${pgLit(fresh)} || ')::text' into c;
              return concat_ws(',', coalesce(a, 'null'), coalesce(b, 'null'), coalesce(c, 'null'));
            end $p$`),
        );
        out = (await tx.execute<{ r: string }>(sql`select pg_temp.memo_probe() as r`))[0]!.r;
        throw new Rollback();
      })
      .catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
    return out!;
  }
  class Rollback extends Error {}
  const pgLit = (s: string) => `'${s.replaceAll("'", "''")}'`;

  it("a write to anything the rules read, later in the same statement, is seen straight away", async () => {
    const sub = ids.sub;
    const can = (k: string) => [`app.can('${sub}', '${k}')`, `app.can_uncached('${sub}', '${k}')`] as const;
    const mod = (m: string) => [`app.has_module('${sub}', '${m}')`, `app.has_module_uncached('${sub}', '${m}')`] as const;
    const clientUserM = await membershipId(u.clientUser, ids.sub);
    const staffM = await membershipId(u.staff, null);
    const cases: [string, string, readonly [string, string], string, string][] = [
      ["membership suspended", u.clientAdmin, can("contacts.view"), `update public.memberships set status = 'suspended' where user_id = '${u.clientAdmin}'`, "true,false,false"],
      ["override added", u.clientUser, can("opportunities.view"), `insert into public.membership_overrides (membership_id, permission_key, effect) values ('${clientUserM}', 'opportunities.view', 'deny') on conflict (membership_id, permission_key) do update set effect = 'deny'`, "true,false,false"],
      ["override removed", u.staff, can("contacts.delete"), `delete from public.membership_overrides where membership_id = '${staffM}' and permission_key = 'contacts.delete'`, "false,true,true"],
      ["role permission removed", u.manager, can("contacts.view"), `delete from public.role_permissions where permission_key = 'contacts.view' and role_id = (select role_id from public.memberships where user_id = '${u.manager}')`, "true,false,false"],
      ["account suspended", u.owner, mod("contacts"), `update public.sub_accounts set status = 'suspended' where id = '${sub}'`, "true,false,false"],
      ["agency archived", u.owner, mod("contacts"), `update public.agencies set deleted_at = now() where id = '${ids.agency}'`, "true,false,false"],
      ["agency paused for a failed payment (0463)", u.owner, mod("contacts"), `update public.agencies set billing_paused_at = now() - interval '1 minute' where id = '${ids.agency}'`, "true,false,false"],
      ["feature hidden for the agency", u.owner, mod("courses"), `insert into public.agency_feature_overrides (agency_id, feature_key, state) values ('${ids.agency}', 'courses', 'hidden')`, "true,false,false"],
      ["feature hidden for the account", u.owner, mod("contacts"), `insert into public.sub_account_features (agency_id, sub_account_id, feature_key, state) values ('${ids.agency}', '${sub}', 'contacts', 'hidden')`, "true,false,false"],
      ["super-admin key removed", u.owner, can("conversations.whatsapp_qr"), `delete from public.agency_superadmin_keys where agency_id = '${ids.agency}'`, "true,false,false"],
      ["support grant revoked", u.subVisitor, [`app.platform_sub_access('${sub}')`, `app.platform_sub_access_uncached('${sub}')`], `update public.support_grants set revoked_at = now() where platform_user_id = '${u.subVisitor}'`, "true,false,false"],
      ["support grant via has_module", u.visitor, mod("contacts"), `update public.support_grants set revoked_at = now() where platform_user_id = '${u.visitor}'`, "true,false,false"],
      ["data scope widened", u.staff, [`app.data_scope('${sub}')`, `app.data_scope_uncached('${sub}')`], `update public.memberships set data_scope = 'all' where id = '${staffM}'`, "assigned,all,all"],
      ["membership added", u.outsider, mod("contacts"), `insert into public.memberships (agency_id, user_id, status, role_id) values ('${ids.agency}', '${u.outsider}', 'active', (select role_id from public.memberships where user_id = '${u.staff}'))`, "false,true,true"],
      ["signed-in person changes", u.owner, can("contacts.view"), `select set_config('request.jwt.claims', '{"sub":"${u.outsider}","role":"authenticated"}', true)`, "true,false,false"],
    ];
    for (const [name, who, [expr, fresh], write, want] of cases) expect(await probe(who, expr, fresh, write), name).toBe(want);
  });

  it("every table the rules read clears the memo when written", async () => {
    // Walk the helpers the *_uncached functions call (by name in their bodies) and collect the tables they read.
    const rows = await t.admin.execute<{ tbl: string; has: boolean }>(sql`
      with recursive fns(name) as (
        select unnest(array['can_uncached', 'has_module_uncached', 'platform_sub_access_uncached', 'data_scope_uncached']) collate "C"
        union
        select m[1] from fns join pg_proc p on p.proname = fns.name and p.pronamespace = 'app'::regnamespace,
          regexp_matches(p.prosrc, 'app\\.([a-z_]+)\\(', 'g') m
      ),
      tbls as (
        select distinct m[1] as tbl from fns join pg_proc p on p.proname = fns.name and p.pronamespace = 'app'::regnamespace,
          regexp_matches(p.prosrc, 'public\\.([a-z_]+)', 'g') m
        where exists (select 1 from pg_class c where c.relname = m[1] and c.relnamespace = 'public'::regnamespace and c.relkind = 'r')
      )
      select tbl, exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || tbl)::regclass and g.tgname = '_access_memo_reset')
        and exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || tbl)::regclass and g.tgname = '_access_memo_reset_truncate') as has
      from tbls order by tbl`);
    expect(rows.length).toBeGreaterThanOrEqual(14);
    expect(rows.filter((r) => !r.has).map((r) => r.tbl)).toEqual([]);
  });

  it("odd keys never forge or read an entry", async () => {
    const r = await asClaims(u.clientUser, async (tx) =>
      (
        await tx.execute<{ forged: boolean; real: boolean; memo: string }>(sql`
          select app.can(${ids.sub}::uuid, ${`x=t\nc ${ids.sub} contacts.delete`}) as forged, app.can(${ids.sub}::uuid, 'contacts.delete') as real,
            current_setting('app.access_memo', true) as memo`)
      )[0]!,
    );
    expect(r).toMatchObject({ forged: false, real: false });
    expect(r.memo).not.toContain("x=t");
  });
});

// Migration 0463: while ASR's billing has the agency paused for a failed renewal, nobody's membership opens its
// client accounts (app.can_uncached / app.my_permissions); agency pages (app.can_agency) and support access stay.
describe("agency paused for a failed payment (0463)", () => {
  const pause = (at: Date | null) => t.admin.update(agencies).set({ billingPausedAt: at }).where(eq(agencies.id, ids.agency));
  const one = <T>(who: string, q: ReturnType<typeof sql>) => as(who, async (tx) => (await tx.execute<{ v: T }>(q))[0]!.v);

  it("closes every client account to every membership, keeps agency pages and support access, and the memo agrees", async () => {
    await pause(new Date(Date.now() - 60_000));
    try {
      for (const who of [u.owner, u.staff, u.clientAdmin, u.clientUser])
        expect(await one<string[]>(who, sql`select array(select app.my_permissions(${ids.sub}::uuid)) as v`), who).toEqual([]);
      expect(await one<boolean>(u.owner, sql`select app.can(${ids.sub}::uuid, 'contacts.view') as v`)).toBe(false);
      expect(await one<boolean>(u.owner, sql`select app.has_module(${ids.sub}::uuid, 'contacts') as v`)).toBe(false);
      // The owner can still open Plan & usage and pay.
      expect(await one<boolean>(u.owner, sql`select app.can_agency(${ids.agency}::uuid, 'billing.manage') as v`)).toBe(true);
      expect(await one<boolean>(u.visitor, sql`select app.has_module(${ids.sub}::uuid, 'contacts') as v`)).toBe(true);
      // Other agencies aren't touched.
      expect((await one<string[]>(u.freeOwner, sql`select array(select app.my_permissions(${ids.freeSub}::uuid)) as v`)).length).toBeGreaterThan(20);
      const a = await args();
      for (const who of [u.owner, u.clientAdmin, u.visitor]) expect((await asClaims(who, (tx) => compareMemo(tx, a))).mismatches ?? [], who).toEqual([]);
    } finally {
      await pause(null);
    }
    expect((await one<string[]>(u.owner, sql`select array(select app.my_permissions(${ids.sub}::uuid)) as v`)).length).toBeGreaterThan(20);
  }, 60_000);

  it("a pause set for later doesn't close anything yet", async () => {
    await pause(new Date(Date.now() + 3_600_000));
    try {
      expect(await one<boolean>(u.clientAdmin, sql`select app.can(${ids.sub}::uuid, 'contacts.view') as v`)).toBe(true);
    } finally {
      await pause(null);
    }
  });
});
