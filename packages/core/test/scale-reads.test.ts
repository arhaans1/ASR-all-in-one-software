import { agencyMembers, contacts, conversations, memberships, messages, opportunities, platformAdmins, subAccountMembers, supportGrants, withUser, type UserTx } from "@asr/db";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addLesson, createAgency, createCalendar, createCourse, createPipeline, createSubAccount, enrollByEmail, getCourse, listStages } from "../src";

// Migration 1533 (docs/ARCHITECTURE.md "Row-level security at scale") made the policies of the big tables ask once per query
// which accounts are open to the person (app.module_accounts). Who sees and changes what must be exactly as before: every
// person below reads every table, and gets the rows the policies' rules gave them before 1533 (written out in RULES).

let t: TestDb;
const PEOPLE = ["owner", "staff", "manager", "clientAdmin", "all", "team", "assigned", "noContacts", "suspended", "outsider", "visitor", "ownerVisit", "platform"] as const;
type Person = (typeof PEOPLE)[number];
const u = {} as Record<Person, string>;
/** `hidden`: an account whose agency hid Courses and Community; `far`: another agency's. */
const subs = {} as Record<"sub" | "other" | "hidden" | "far", string>;
let agencyId: string;
let farAgency: string;

const as = <T>(who: Person, fn: (tx: UserTx) => Promise<T>, page?: string) => withUser(t.admin, { sub: u[who] }, fn, page);
const module = (key: string) => sql.raw(`app.has_module(r.sub_account_id, '${key}')`);
const manage = sql.raw(`app.can_manage_sub_account(r.sub_account_id)`);

/** Each table's columns for its rule, and the rule its policies had before migration 1533 (all of them together, for reads). */
const RULES: Record<string, { user?: string; contact?: string; rule: SQL }> = {
  contacts: { rule: sql`${module("contacts")} and app.contact_in_scope(r.sub_account_id, r.id)` },
  conversations: { user: "assigned_user_id", contact: "contact_id", rule: sql`${module("conversations")} and app.record_in_scope(r.sub_account_id, r.user_id, r.contact_id)` },
  opportunities: { user: "owner_user_id", contact: "contact_id", rule: sql`${module("opportunities")} and app.record_in_scope(r.sub_account_id, r.user_id, r.contact_id)` },
  appointments: { user: "assigned_user_id", contact: "contact_id", rule: sql`${module("calendars")} and app.record_in_scope(r.sub_account_id, r.user_id, r.contact_id)` },
  messages: { contact: "conversation_id", rule: sql`${module("conversations")} and app.conversation_in_scope(r.contact_id)` },
  courses: { rule: sql`${module("courses")} or ${manage}` },
  course_modules: { rule: sql`${module("courses")} or ${manage}` },
  course_lessons: { rule: sql`${module("courses")} or ${manage}` },
  communities: { rule: sql`${module("community")} or ${manage}` },
  course_enrollments: { rule: module("courses") },
  community_members: { rule: module("community") },
  portal_visits: { rule: sql`${module("courses")} or ${module("community")}` },
};
const SCOPED = ["contacts", "conversations", "opportunities", "appointments", "messages"];
const MANAGED = ["courses", "course_modules", "course_lessons", "communities"];
const key = (table: string) => sql.raw(table === "portal_visits" ? "contact_id::text || day::text" : "id::text");
const list = (r: Iterable<{ id: string }>) => [...r].map((x) => x.id).sort();

async function expected(who: Person, table: string): Promise<string[]> {
  const { user, contact, rule } = RULES[table]!;
  const id = table === "portal_visits" ? "null::uuid" : "id";
  const [all] = await t.admin.execute<{ rows: unknown }>(sql`
    select coalesce(jsonb_agg(jsonb_build_object('key', ${key(table)}, 'id', ${sql.raw(id)}, 'sub_account_id', sub_account_id,
      'user_id', ${sql.raw(user ?? "null::uuid")}, 'contact_id', ${sql.raw(contact ?? "null::uuid")})), '[]') as rows from ${sql.raw(table)}`);
  return list(await as(who, (tx) => tx.execute<{ id: string }>(sql`
    select r.key as id from jsonb_to_recordset(${JSON.stringify(all!.rows)}::jsonb) as r(key text, id uuid, sub_account_id uuid, user_id uuid, contact_id uuid) where ${rule}`)));
}
const seen = async (who: Person, table: string, page?: string) => list(await as(who, (tx) => tx.execute<{ id: string }>(sql`select ${key(table)} as id from ${sql.raw(table)}`), page));

beforeAll(async () => {
  t = await createTestDb();
  for (const p of PEOPLE) u[p] = await t.createUser(`${p.toLowerCase()}@example.com`);
  agencyId = await as("owner", (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  farAgency = await as("outsider", (tx) => createAgency(tx, { name: "Far", slug: "far" }));
  for (const [k, name] of [["sub", "Arali"], ["other", "Bakery"], ["hidden", "Gym"]] as const) subs[k] = await as("owner", (tx) => createSubAccount(tx, { agencyId, name }));
  subs.far = await as("outsider", (tx) => createSubAccount(tx, { agencyId: farAgency, name: "Far shop" }));

  // The agency's people see the account's records by their own scope too.
  await t.admin.insert(agencyMembers).values([{ agencyId, userId: u.staff, role: "staff" }, { agencyId, userId: u.manager, role: "staff" }]);
  const agencyScope = (who: Person, set: SQL) => t.admin.execute(sql`update memberships set ${set} where user_id = ${u[who]} and agency_id = ${agencyId} and sub_account_id is null`);
  await agencyScope("staff", sql`data_scope = 'assigned'`);
  await agencyScope("manager", sql`data_scope = 'team', role_id = (select id from roles where key = 'agency_manager' and agency_id is null)`);

  const everything = ["contacts", "conversations", "opportunities", "calendars", "courses", "community"];
  await t.admin.insert(subAccountMembers).values([
    ...(["sub", "hidden"] as const).map((k) => ({ subAccountId: subs[k], agencyId, userId: u.clientAdmin, role: "admin" as const })),
    ...(["all", "team", "assigned", "suspended"] as const).map((p) => ({ subAccountId: subs.sub, agencyId, userId: u[p], role: "user" as const, modules: everything })),
    { subAccountId: subs.hidden, agencyId, userId: u.all, role: "user", modules: everything },
    { subAccountId: subs.sub, agencyId, userId: u.noContacts, role: "user", modules: ["courses"] },
  ]);
  const scope = (who: Person, dataScope: "team" | "assigned") => t.admin.update(memberships).set({ dataScope }).where(and(eq(memberships.userId, u[who]), eq(memberships.subAccountId, subs.sub)));
  await scope("team", "team");
  await scope("assigned", "assigned");
  await t.admin.execute(sql`update memberships set status = 'suspended' where user_id = ${u.suspended}`);
  // "team" and "all" are in one team, so "team" sees what's given to "all".
  const [team] = await t.admin.execute<{ id: string }>(sql`insert into teams (agency_id, sub_account_id, name) values (${agencyId}, ${subs.sub}, 'Sales') returning id`);
  for (const p of ["team", "all"] as const) await t.admin.execute(sql`insert into team_members (team_id, agency_id, sub_account_id, user_id) values (${team!.id}, ${agencyId}, ${subs.sub}, ${u[p]})`);
  await t.admin.execute(sql`insert into sub_account_features (agency_id, sub_account_id, feature_key, state) select ${agencyId}, ${subs.hidden}, k, 'hidden' from unnest(array['courses', 'community']) k`);
  await t.admin.insert(platformAdmins).values([{ userId: u.visitor }, { userId: u.platform }, { userId: u.ownerVisit, role: "owner" }]);
  const expiresAt = new Date(Date.now() + 3_600_000);
  await t.admin.insert(supportGrants).values([
    { agencyId, subAccountId: subs.sub, platformUserId: u.visitor, expiresAt },
    { agencyId, subAccountId: subs.sub, platformUserId: u.ownerVisit, expiresAt, kind: "owner_visit" },
  ]);

  // The same records in every account: nobody's, one person's own, one given through contact_assignees, and one only on the record.
  for (const [k, sub] of Object.entries(subs)) {
    const boss: Person = k === "far" ? "outsider" : "owner";
    const agency = k === "far" ? farAgency : agencyId;
    const at = { agencyId: agency, subAccountId: sub };
    const by = { ...at, userId: u[boss] };
    const calendar = await as(boss, (tx) => createCalendar(tx, by, "Consult"));
    const pipeline = await as(boss, (tx) => createPipeline(tx, by, { name: "Sales" }));
    const stage = (await as(boss, (tx) => listStages(tx, sub, pipeline)))[0]!.id;
    const mine = k === "sub";
    const people = await t.admin.insert(contacts).values([
      { ...at, firstName: "Nobody's" },
      { ...at, firstName: "All's", ownerUserId: mine ? u.all : null },
      { ...at, firstName: "Team's", ownerUserId: mine ? u.team : null },
      { ...at, firstName: "Assigned's", ownerUserId: mine ? u.assigned : null },
      { ...at, firstName: "Staff's", ownerUserId: k === "far" ? null : u.staff },
      { ...at, firstName: "Shared" },
    ]).returning({ id: contacts.id });
    if (mine) await t.admin.execute(sql`insert into contact_assignees (contact_id, agency_id, sub_account_id, user_id) values (${people[5]!.id}, ${agency}, ${sub}, ${u.assigned})`);
    for (const [i, c] of people.entries()) {
      // The first contact is nobody's, but its records are this person's.
      const holder = mine && i === 0 ? u.assigned : null;
      const [conv] = await t.admin.insert(conversations).values({ ...at, contactId: c.id, assignedUserId: holder }).returning({ id: conversations.id });
      await t.admin.insert(messages).values({ ...at, conversationId: conv!.id, channel: "email", direction: "inbound", body: "Hi", status: "received" } as never);
      await t.admin.insert(opportunities).values({ ...at, pipelineId: pipeline, stageId: stage, contactId: c.id, title: "Deal", ownerUserId: holder } as never);
      await t.admin.execute(sql`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, assigned_user_id, starts_at, ends_at, status, source)
        values (${agency}, ${sub}, ${calendar}, ${c.id}, ${holder}, now() + make_interval(days => ${i + 1}), now() + make_interval(days => ${i + 1}, mins => 30), 'booked', 'team')`);
    }
    if (k === "hidden") await t.admin.execute(sql`update sub_account_features set state = 'enabled' where sub_account_id = ${sub}`);
    const course = await as(boss, (tx) => createCourse(tx, by, "Pottery"));
    const first = (await as(boss, (tx) => getCourse(tx, sub, course)))!.modules[0]!.id;
    await as(boss, (tx) => addLesson(tx, at, course, first, "Clay"));
    const student = await as(boss, (tx) => enrollByEmail(tx, by, course, { email: "student@example.com", name: "Student" }));
    await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) select ${agency}, ${sub}, id, ${student} from communities where sub_account_id = ${sub} on conflict do nothing`);
    await t.admin.execute(sql`insert into portal_visits (agency_id, sub_account_id, contact_id, day) values (${agency}, ${sub}, ${student}, current_date) on conflict do nothing`);
    if (k === "hidden") await t.admin.execute(sql`update sub_account_features set state = 'hidden' where sub_account_id = ${sub}`);
  }
});

afterAll(async () => {
  await t?.cleanup();
});

describe("who reads what is as before migration 1533", () => {
  it.each(PEOPLE)("%s", async (who) => {
    // Without a page's account, on the account's own page, and with another account's id as the hint.
    for (const table of Object.keys(RULES)) {
      const rows = await expected(who, table);
      for (const page of [undefined, subs.sub, subs.other, subs.hidden, subs.far, "not-an-id"]) expect(await seen(who, table, page), `${who} ${table} ${page}`).toEqual(rows);
    }
  });

  it("covers every data scope, a manager with the module off, support access and people without access", async () => {
    const names = async (who: Person, page = subs.sub) =>
      (await as(who, (tx) => tx.execute<{ n: string }>(sql`select first_name as n from contacts where sub_account_id = ${subs.sub} and email is null order by first_name`), page)).map((r) => r.n);
    const everyone = ["All's", "Assigned's", "Nobody's", "Shared", "Staff's", "Team's"];
    for (const who of ["owner", "clientAdmin", "all", "visitor", "ownerVisit"] as const) expect(await names(who), who).toEqual(everyone);
    expect(await names("team")).toEqual(["All's", "Team's"]);
    expect(await names("assigned")).toEqual(["Assigned's", "Shared"]);
    expect(await names("staff")).toEqual(["Staff's"]);
    for (const who of ["noContacts", "suspended", "outsider", "platform"] as const) expect(await names(who), who).toEqual([]);
    // A record given to them on a contact that isn't theirs.
    const deals = (who: Person) => seen(who, "opportunities", subs.sub).then((r) => r.length);
    expect([await deals("assigned"), await deals("team"), await deals("all")]).toEqual([3, 2, 12]);
    // Courses and Community hidden: a manager still reads the courses (the write rule let them), someone with the module doesn't.
    const courses = (who: Person) => as(who, (tx) => tx.execute(sql`select id from courses where sub_account_id = ${subs.hidden}`), subs.hidden).then((r) => r.length);
    expect([await courses("clientAdmin"), await courses("owner"), await courses("all")]).toEqual([1, 1, 0]);
  });
});

describe("who changes what is as before migration 1533", () => {
  const rollback = async <T>(who: Person, fn: (tx: UserTx) => Promise<T>) => {
    let out: T | undefined;
    await as(who, async (tx) => {
      out = await fn(tx);
      throw new Error("undo");
    }, subs.sub).catch((e: Error) => {
      if (e.message !== "undo") throw e;
    });
    return out as T;
  };
  const code = (p: Promise<unknown>) => p.then(() => null, (e: { cause?: { code?: string } }) => e.cause?.code ?? String(e));

  it.each(PEOPLE)("%s", async (who) => {
    // Records with a data scope: whoever sees one may change it.
    for (const table of SCOPED.filter((x) => x !== "messages"))
      expect(list(await rollback(who, (tx) => tx.execute<{ id: string }>(sql`update ${sql.raw(table)} set updated_at = now() returning id`))), `${who} ${table}`).toEqual(await expected(who, table));
    // Courses and communities: only whoever manages the account.
    const managed = list(await as(who, (tx) => tx.execute<{ id: string }>(sql`select s.id from unnest(${`{${Object.values(subs).join(",")}}`}::uuid[]) as s(id) where app.can_manage_sub_account(s.id)`)));
    for (const table of MANAGED) {
      const rows = list(await t.admin.execute<{ id: string }>(sql`select id from ${sql.raw(table)} where sub_account_id = any(${`{${managed.join(",")}}`}::uuid[])`));
      expect(list(await rollback(who, (tx) => tx.execute<{ id: string }>(sql`update ${sql.raw(table)} set updated_at = now() returning id`))), `${who} update ${table}`).toEqual(rows);
    }
    const lessons = list(await t.admin.execute<{ id: string }>(sql`select id from course_lessons where sub_account_id = any(${`{${managed.join(",")}}`}::uuid[])`));
    expect(list(await rollback(who, (tx) => tx.execute<{ id: string }>(sql`delete from course_lessons returning id`))), `${who} delete`).toEqual(lessons);
    for (const [k, sub] of Object.entries(subs)) {
      const add = code(as(who, (tx) => tx.execute(sql`insert into courses (agency_id, sub_account_id, title, portal_id) values (${k === "far" ? farAgency : agencyId}, ${sub}, ${`New ${who}`}, (select app.portal_or_first(${sub})))`), sub));
      if (managed.includes(sub)) expect(await add, `${who} insert ${k}`).toBeNull();
      else expect(await add, `${who} insert ${k}`).toBe("42501");
    }
    await t.admin.execute(sql`delete from courses where title like 'New %'`);
  });
});

describe("app.module_accounts", () => {
  const accounts = (who: Person, page?: string, mod = "contacts", every = true) => as(who, (tx) => tx.execute<{ ids: string[] }>(sql`select app.module_accounts(${mod}, ${every}) as ids`), page).then((r) => [...r[0]!.ids].sort());

  it("gives only accounts open to the person, whatever the hint", async () => {
    expect(await accounts("all")).toEqual([subs.sub, subs.hidden].sort());
    expect(await accounts("all", subs.far)).toEqual([subs.sub, subs.hidden].sort());
    expect(await accounts("all", subs.hidden, "courses", false)).toEqual([subs.sub]);
    // Someone who doesn't see every record: not a shortcut for contacts, but one for what only needs the module.
    expect(await accounts("assigned", subs.sub)).toEqual([]);
    expect(await accounts("team", subs.sub)).toEqual([]);
    expect(await accounts("assigned", subs.sub, "courses", false)).toEqual([subs.sub]);
    // The agency's people have no membership of the account itself: only through the page they're on.
    expect(await accounts("owner")).toEqual([]);
    expect(await accounts("owner", subs.sub)).toEqual([subs.sub]);
    expect(await accounts("staff", subs.sub)).toEqual([]);
    expect(await accounts("visitor", subs.sub)).toEqual([subs.sub]);
    for (const who of ["platform", "outsider", "suspended", "noContacts"] as const) expect(await accounts(who, subs.sub), who).toEqual([]);
  });

  it("is asked once per query, not once per row", async () => {
    for (const table of ["contacts", "conversations", "opportunities", "appointments", "course_lessons", "course_enrollments"]) {
      const plan = await as("owner", (tx) => tx.execute<Record<string, string>>(sql`explain (analyze, verbose, timing off, costs off) select id from ${sql.raw(table)} where sub_account_id = ${subs.sub}`), subs.sub);
      const text = plan.map((r) => Object.values(r)[0]).join("\n");
      expect(text, table).toMatch(/InitPlan/);
      expect(text, table).not.toMatch(/SubPlan/);
    }
  });

  it("isn't for visitors", async () => {
    const [r] = await t.admin.execute<{ anon: boolean; person: boolean }>(sql`
      select has_function_privilege('anon', 'app.module_accounts(text, boolean)', 'execute') as anon, has_function_privilege('authenticated', 'app.module_accounts(text, boolean)', 'execute') as person`);
    expect(r).toEqual({ anon: false, person: true });
  });
});
