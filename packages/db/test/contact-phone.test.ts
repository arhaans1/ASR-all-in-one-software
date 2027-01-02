import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withAnon, withService, withUser } from "../src/client";
import { subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * One number, one contact (1544/1545, docs/CONTACTS.md): numbers in one format, refused when another contact has them,
 * public sign-ups that find the contact by number and keep a new email as an extra one, and merging contacts without losing
 * anything or setting anything off.
 */
let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subId: string;
let dubai: string;
let n = 0;

type Sql = ReturnType<typeof sql>;
const rows = async <T extends Record<string, unknown>>(q: Sql) => [...(await t.admin.execute<T>(q))] as T[];
const one = async <T extends Record<string, unknown>>(q: Sql) => (await rows<T>(q))[0]!;
const id = async (q: Sql) => (await one<{ id: string }>(q)).id;
/** The error's Postgres code, constraint and detail. */
const pgError = async (p: Promise<unknown>) => {
  const e = (await p.then(() => null, (x: unknown) => x)) as { cause?: Record<string, string> } | null;
  return e ? { code: e.cause?.code, constraint: e.cause?.constraint_name, detail: e.cause?.detail } : null;
};
const phone = () => `+9197${String(10_000_000 + ++n)}`;
const contact = (v: { phone?: string | null; email?: string | null; first?: string; sub?: string; extra?: Sql } = {}) =>
  id(sql`insert into contacts (agency_id, sub_account_id, first_name, phone, email) values (${agencyId}, ${v.sub ?? subId}, ${v.first ?? null}, ${v.phone ?? null}, ${v.email ?? null}) returning id`);
const signUp = (p: Record<string, string>, sub = subId) => id(sql`select app.upsert_public_contact(${agencyId}, ${sub}, ${JSON.stringify(p)}::jsonb, '{}', 'Form', false) as id`);
const get = (c: string) => one<{ email: string | null; phone: string | null; first_name: string | null }>(sql`select email, phone, first_name from contacts where id = ${c}`);
const extras = (c: string) => rows<{ email: string; can_sign_in: boolean; source: string }>(sql`select email, can_sign_in, source from contact_emails where contact_id = ${c} order by email`);
const course = (title = "Course") => id(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, ${title}, 'published') returning id`);
const enroll = (c: string, courseId: string, status = "active") =>
  id(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id, status) values (${agencyId}, ${subId}, ${courseId}, ${c}, ${status}) returning id`);
const merge = (keep: string, gone: string) => withUser(t.admin, { sub: owner }, (tx) => tx.execute(sql`select app.merge_contacts(${keep}, ${gone})`));
/** Every row of these contacts, by table and key: what a merge backs up. */
const everything = async (...contacts: string[]) =>
  Object.fromEntries((await rows<{ k: string; data: Record<string, unknown> }>(sql`select distinct tab || ' ' || row_key::text as k, data from app.merge_rows(array[${sql.join(contacts.map((c) => sql`${c}::uuid`), sql`, `)}]) where tab <> 'contact_merges' order by 1`)).map((r) => [r.k, r.data]));
const undo = (merged: string) => t.admin.execute(sql`select app.undo_merge(id) from contact_merges where merged_id = ${merged} and undone_at is null`);
/** Contacts with one number, as they were before the rule. */
const shared = async (make: () => Promise<void>) => {
  await t.admin.execute(sql`alter table contacts disable trigger contact_identity`);
  await t.admin.execute(sql`drop index if exists contacts_phone_digits_key`);
  try {
    await make();
  } finally {
    await t.admin.execute(sql`alter table contacts enable trigger contact_identity`);
  }
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  const account = (name: string, timezone: string) => withUser(t.admin, { sub: owner }, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name, timezone }).returning())[0]!.id);
  subId = await account("Client", "Asia/Kolkata");
  dubai = await account("Dubai", "Asia/Dubai");
}, 120_000);
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(() => {
  n += 10;
});

describe("phone numbers in one format", () => {
  it("reads a number with or without a country code, spaces, dashes, brackets and a leading 0 as the account's country", async () => {
    const e164 = async (v: string | null, zone: string | null) => (await one<{ p: string | null }>(sql`select app.phone_e164(${v}, ${zone}) as p`)).p;
    for (const v of ["9876543210", "98765 43210", "098765-43210", "(+91) 98765 43210", "+91-98765-43210", "91 9876543210", "0091 98765 43210", "+91 098765 43210"])
      expect(await e164(v, "Asia/Kolkata"), v).toBe("+919876543210");
    expect(await e164("022 1234 5678", "Asia/Kolkata")).toBe("+912212345678");
    expect(await e164("9876543210", null)).toBe("+919876543210");
    for (const v of ["050 123 4567", "501234567", "+971 50 123 4567", "971501234567", "00971501234567"]) expect(await e164(v, "Asia/Dubai"), v).toBe("+971501234567");
    for (const v of ["(415) 555-0123", "1 415 555 0123", "+1 415-555-0123"]) expect(await e164(v, "America/New_York"), v).toBe("+14155550123");
    expect(await e164("07911 123456", "Europe/London")).toBe("+447911123456");
    // A number with another country's code keeps it.
    expect(await e164("+65 9123 4567", "Asia/Kolkata")).toBe("+6591234567");
    // What can't be read stays as typed.
    for (const v of ["12345", "call me"]) expect(await e164(v, "Asia/Kolkata")).toBe(v);
    expect(await e164("  ", "Asia/Kolkata")).toBeNull();
  });

  it("knows the same countries by time zone as the app does", async () => {
    const { countryFromTimeZone, getCountryCallingCode } = (await import("../../core/src/phone")) as typeof import("../../core/src/phone");
    const zones = [...new Set([...Intl.supportedValuesOf("timeZone"), "Asia/Kolkata", "Asia/Calcutta", "US/Eastern", "Canada/Pacific", "UTC", ""])];
    const got = await rows<{ z: string; d: string }>(sql`select z, app.zone_dial(z) as d from jsonb_array_elements_text(${JSON.stringify(zones)}::jsonb) z`);
    for (const { z, d } of got) expect(d, z).toBe(getCountryCallingCode(countryFromTimeZone(z) ?? "IN"));
  });

  it("saves every contact's number that way, whoever writes it", async () => {
    expect((await get(await contact({ phone: "098111 00001" }))).phone).toBe("+919811100001");
    const c = await contact({ phone: "98111-00002" });
    await t.admin.execute(sql`update contacts set phone = '(0) 98111 00003' where id = ${c}`);
    expect((await get(c)).phone).toBe("+919811100003");
    expect((await get(await contact({ phone: "050 123 4567", sub: dubai }))).phone).toBe("+971501234567");
  });
});

describe("a number belongs to one contact", () => {
  it("refuses a second contact with it however it's typed, and names the one who has it; other accounts aren't affected", async () => {
    const c = await contact({ phone: "+919811200001", first: "Asha" });
    const taken = { code: "23505", constraint: "contacts_phone_digits_key", detail: c };
    for (const v of ["9811200001", "0 98112 00001", "+91 98112-00001"]) expect(await pgError(contact({ phone: v })), v).toEqual(taken);
    const other = await contact({ phone: "+919811200002" });
    const edit = (v: string) => withUser(t.admin, { sub: owner }, (tx) => tx.execute(sql`update contacts set phone = ${v} where id = ${other}`));
    expect(await pgError(edit("98112 00001"))).toEqual(taken);
    await edit("98112 00003");
    expect(await pgError(contact({ phone: "9811200001", sub: dubai }))).toBeNull();
    // The same last 10 digits with another country code is another number.
    expect(await pgError(contact({ phone: "+19811200001" }))).toBeNull();
  });

  it("is kept by an index too, for two writes at the same moment", async () => {
    await t.admin.execute(sql`alter table contacts disable trigger contact_identity`);
    await contact({ phone: "+919811300001" });
    expect(await pgError(contact({ phone: "9811300001" }))).toMatchObject({ code: "23505", constraint: "contacts_phone_digits_key" });
    await t.admin.execute(sql`alter table contacts enable trigger contact_identity`);
  });

  it("tells people of that account whose number it is, and nobody else", async () => {
    const c = await contact({ phone: "+919811400001", first: "Meera" });
    const ask = (user: string, v: string) => withUser(t.admin, { sub: user }, async (tx) => [...(await tx.execute(sql`select * from app.contact_owners(${subId}, array[${v}]::text[], array['meera@example.com', 'nobody@example.com'])`))]);
    await t.admin.execute(sql`insert into contact_emails (agency_id, sub_account_id, contact_id, email) values (${agencyId}, ${subId}, ${c}, 'meera@example.com')`);
    expect(await ask(owner, "098114 00001")).toEqual([
      { kind: "phone", value: "098114 00001", contact_id: c, name: "Meera" },
      { kind: "email", value: "meera@example.com", contact_id: c, name: "Meera" },
    ]);
    expect(await ask(stranger, "098114 00001")).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.contact_owners(${subId}, '{}', '{}')`)))).toMatchObject({ code: "42501" });
  });
});

describe("signing up, booking or paying with a known number", () => {
  it("uses that contact; a new email becomes an extra one and never the primary", async () => {
    const p = phone();
    const c = await contact({ phone: p, email: "first@example.com", first: "Asha" });
    // Someone else of the family, with their own email: the contact keeps its name too.
    expect(await signUp({ phone: p.slice(3), email: "Second@Example.com", first_name: "Ravi" })).toBe(c);
    expect(await get(c)).toEqual({ email: "first@example.com", phone: p, first_name: "Asha" });
    expect(await signUp({ phone: p, email: "first@example.com", first_name: "Asha Devi" })).toBe(c);
    expect((await get(c)).first_name).toBe("Asha Devi");
    expect(await extras(c)).toEqual([{ email: "second@example.com", can_sign_in: true, source: "form" }]);
    // The new email alone finds them from now on, and typing it again adds nothing.
    expect(await signUp({ email: "second@example.com" })).toBe(c);
    expect(await signUp({ phone: p, email: "second@example.com" })).toBe(c);
    expect(await extras(c)).toHaveLength(1);
    // A contact without an email gets it as their own.
    const q = phone();
    const d = await contact({ phone: q });
    expect(await signUp({ phone: q, email: "only@example.com" })).toBe(d);
    expect((await get(d)).email).toBe("only@example.com");
    expect(await extras(d)).toEqual([]);
  });

  it("never fails when the number and the email are two contacts: the number decides, unless only the email's contact is a member", async () => {
    const [p, q] = [phone(), phone()];
    const byPhone = await contact({ phone: p, first: "Number" });
    const byEmail = await contact({ phone: q, email: "two@example.com", first: "Email" });
    expect(await signUp({ phone: p, email: "two@example.com" })).toBe(byPhone);
    expect(await signUp({ phone: p, email: "two@example.com" })).toBe(byPhone);
    expect(await get(byPhone)).toMatchObject({ email: null, phone: p });
    const notes = await rows<{ body: string }>(sql`select body from contact_notes where contact_id = ${byPhone}`);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toMatch(/^Possible duplicate: .*Email \(two@example\.com\)/);
    await enroll(byEmail, await course());
    expect(await signUp({ phone: p, email: "two@example.com" })).toBe(byEmail);
    expect((await get(byEmail)).phone).toBe(q);
  });

  it("lets someone correct a form's answers with a number another contact has: nobody's number moves", async () => {
    const [p, q] = [phone(), phone()];
    const c = await contact({ phone: p, email: "correct@example.com", first: "Nila" });
    const other = await contact({ phone: q, first: "Other" });
    const form = await id(sql`insert into forms (agency_id, sub_account_id, name, status) values (${agencyId}, ${subId}, 'Apply', 'active') returning id`);
    const sent = await id(sql`insert into form_submissions (agency_id, sub_account_id, form_id, contact_id, ai_check) values (${agencyId}, ${subId}, ${form}, ${c}, 'rejected') returning id`);
    const who = { first_name: "Nila", email: "correct@example.com", phone: q.slice(3) };
    expect(await withService(t.admin, async (tx) => [...(await tx.execute(sql`select app.form_ai_resubmit(${sent}, ${JSON.stringify(who)}::jsonb, '{}', '[]', '{}', false, '{}') as id`))])).toEqual([{ id: c }]);
    expect(await get(c)).toMatchObject({ phone: p, first_name: "Nila" });
    expect((await get(other)).phone).toBe(q);
  });

  it("two sign-ups at the same moment with one new number make one contact", async () => {
    const p = phone();
    const ids = await Promise.all([1, 2, 3, 4].map((i) => signUp({ phone: i % 2 ? p : p.slice(3), email: `race${i}@example.com` })));
    expect(new Set(ids).size).toBe(1);
    expect((await extras(ids[0]!)).length).toBe(3);
  });

  it("a form finds them too", async () => {
    const p = phone();
    const c = await contact({ phone: p, email: "form1@example.com" });
    const form = await id(sql`insert into forms (agency_id, sub_account_id, name, status) values (${agencyId}, ${subId}, 'Lead', 'active') returning id`);
    const got = await withAnon(t.admin, async (tx) =>
      (await tx.execute<{ id: string }>(sql`select app.submit_form(${form}, ${JSON.stringify({ phone: p, email: "form2@example.com" })}::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, false) as id`))[0]!.id);
    expect(got).toBe(c);
    expect((await get(c)).email).toBe("form1@example.com");
    expect((await extras(c)).map((x) => x.email)).toEqual(["form2@example.com"]);
  });

  it("an email typed in public onto a member can't open their account until the team allows it", async () => {
    const p = phone();
    const c = await contact({ phone: p, email: "member@example.com" });
    await enroll(c, await course());
    await signUp({ phone: p, email: "maybe-not-them@example.com" });
    expect(await extras(c)).toEqual([{ email: "maybe-not-them@example.com", can_sign_in: false, source: "form" }]);
    const look = (email: string) =>
      withService(t.admin, async (tx) => {
        await tx.execute(sql`select set_config('app.portal_id', ${subId}, true)`);
        const [s] = await tx.execute<{ contact_id: string }>(sql`select contact_id from app.student_lookup(${subId}, ${email})`);
        const [h] = await tx.execute<{ hint: string }>(sql`select hint from app.portal_held_email(${subId}, ${email})`);
        return { id: s?.contact_id ?? null, hint: h?.hint ?? null };
      });
    expect(await look("member@example.com")).toEqual({ id: c, hint: null });
    expect(await look("maybe-not-them@example.com")).toEqual({ id: null, hint: "m•••@example.com" });
    await withUser(t.admin, { sub: owner }, (tx) => tx.execute(sql`update contact_emails set can_sign_in = true where contact_id = ${c}`));
    expect(await look("Maybe-Not-Them@example.com")).toEqual({ id: c, hint: null });
  });
});

describe("a contact's other emails", () => {
  it("are nobody else's, and swap with the primary one when the team picks another", async () => {
    const c = await contact({ email: "main@example.com" });
    const add = (email: string, to = c) => t.admin.execute(sql`insert into contact_emails (agency_id, sub_account_id, contact_id, email) values (${agencyId}, ${subId}, ${to}, ${email})`);
    await add("spare@example.com");
    expect(await pgError(add("main@example.com"))).toMatchObject({ code: "23505", constraint: "contact_emails_primary" });
    const other = await contact({ email: "other@example.com" });
    expect(await pgError(add("other@example.com"))).toMatchObject({ code: "23505", constraint: "contact_emails_key", detail: other });
    expect(await pgError(contact({ email: "Spare@example.com" }))).toMatchObject({ code: "23505", constraint: "contact_emails_key", detail: c });
    await withUser(t.admin, { sub: owner }, (tx) => tx.execute(sql`update contacts set email = 'spare@example.com' where id = ${c}`));
    expect((await get(c)).email).toBe("spare@example.com");
    expect((await extras(c)).map((x) => x.email)).toEqual(["main@example.com"]);
  });
});

describe("merging contacts", () => {
  it("only people who may edit and delete contacts; the steps behind it are closed to everyone", async () => {
    const [a, b] = [await contact({ first: "A" }), await contact({ first: "B" })];
    expect(await pgError(withUser(t.admin, { sub: stranger }, (tx) => tx.execute(sql`select app.merge_contacts(${a}, ${b})`)))).toMatchObject({ code: "42501" });
    const open = await rows<{ f: string }>(sql`
      select p.proname as f from pg_proc p, unnest(array['anon', 'authenticated', 'app_service']) r(role)
      where p.pronamespace = 'app'::regnamespace and p.proname in ('merge_contacts_core', 'merge_move', 'merge_fill', 'merge_phone_duplicates', 'phone_duplicates', 'contact_by_email', 'match_contact', 'contact_standing')
        and has_function_privilege(r.role, p.oid, 'EXECUTE')`);
    expect(open).toEqual([]);
  });

  it("covers every column that holds a contact", async () => {
    const missing = await rows<{ c: string }>(sql`
      select c.relname || '.' || a.attname as c from pg_class c join pg_attribute a on a.attrelid = c.oid
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and a.atttypid = 'uuid'::regtype and not a.attisdropped
        and (a.attname like '%contact_id' or a.attname in ('contact_a', 'contact_b'))
        and not exists (select 1 from app.contact_columns() x where x.tab = c.relname and x.col = a.attname)
      order by 1`);
    // A new table with a contact: give it a foreign key to contacts, or add it to app.contact_columns().
    expect(missing).toEqual([]);
  });

  it("keeps everything of both, combines the same course and community, and the old email still signs in", async () => {
    const p = phone();
    const [both, onlyA, onlyB] = [await course("Both"), await course("A"), await course("B")];
    const module = await id(sql`insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subId}, ${both}, 'M') returning id`);
    const lesson = (title: string) => id(sql`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title) values (${agencyId}, ${subId}, ${both}, ${module}, ${title}) returning id`);
    const [l1, l2] = [await lesson("One"), await lesson("Two")];
    let [a, b] = ["", ""];
    await shared(async () => {
      a = await contact({ phone: p, email: "keep@example.com", first: "Kavita" });
      b = await contact({ phone: p.slice(3), email: "gone@example.com", first: "Kavita" });
    });
    await t.admin.execute(sql`update contacts set tags = '{Hot,Buyer}', custom_fields = '{"city":"Pune","age":"40"}', last_name = 'Rao', created_at = now() - interval '2 years' where id = ${b}`);
    await t.admin.execute(sql`update contacts set tags = '{Buyer}', custom_fields = '{"city":"","plan":"gold"}' where id = ${a}`);
    const ea = await enroll(a, both, "revoked");
    const eb = await enroll(b, both);
    await enroll(a, onlyA);
    await enroll(b, onlyB);
    const done = (e: string, l: string) => t.admin.execute(sql`insert into lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id) values (${agencyId}, ${subId}, ${e}, ${l})`);
    await done(ea, l1);
    await done(eb, l1);
    await done(eb, l2);
    const conv = (c: string) => id(sql`insert into conversations (agency_id, sub_account_id, contact_id, unread_count) values (${agencyId}, ${subId}, ${c}, 1) returning id`);
    const [ca, cb] = [await conv(a), await conv(b)];
    for (const [c, body] of [[ca, "to a"], [cb, "to b"]]) await t.admin.execute(sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, body) values (${agencyId}, ${subId}, ${c}, 'outbound', 'email', ${body})`);
    await t.admin.execute(sql`insert into contact_notes (agency_id, sub_account_id, contact_id, body) values (${agencyId}, ${subId}, ${b}, 'Likes mornings')`);
    await t.admin.execute(sql`insert into contact_tasks (agency_id, sub_account_id, contact_id, title) values (${agencyId}, ${subId}, ${b}, 'Call back')`);
    await t.admin.execute(sql`insert into orders (id, agency_id, sub_account_id, contact_id, product_name, amount, currency, provider, provider_ref, status, customer) values (gen_random_uuid(), ${agencyId}, ${subId}, ${b}, 'Course', 69900, 'INR', 'razorpay', ${`r_${b}`}, 'paid', '{}'::jsonb)`);
    await t.admin.execute(sql`insert into portal_visits (agency_id, sub_account_id, contact_id, day, page_views) values (${agencyId}, ${subId}, ${a}, current_date, 2), (${agencyId}, ${subId}, ${b}, current_date, 3)`);
    const communityId = await id(sql`select id from communities where sub_account_id = ${subId} and kind = 'general' limit 1`).catch(() =>
      id(sql`insert into communities (agency_id, sub_account_id, name, portal_id, status) values (${agencyId}, ${subId}, 'Club', ${subId}, 'published') returning id`),
    );
    for (const c of [a, b]) await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${communityId}, ${c}) on conflict do nothing`);
    // A has the points of one lesson; B of the same one, another, the module and the course. Merged: the same lesson counts once.
    const total = async (c: string) => Number((await one<{ points: number }>(sql`select points from community_points_totals where contact_id = ${c}`)).points);
    const [lessonPoints, allPoints] = [await total(a), await total(b)];
    expect(allPoints).toBeGreaterThan(2 * lessonPoints);
    // Automations that would start on any of this: nothing may.
    for (const trigger of [{ type: "tag_added", tag: "Hot" }, { type: "contact_changed", field: "last_name" }, { type: "contact_changed", field: "city" }, { type: "course_access_changed" }, { type: "contact_created" }])
      await t.admin.execute(sql`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps) values (${agencyId}, ${subId}, 'W', 'active', ${JSON.stringify(trigger)}::jsonb, '[{"id":"s","type":"add_note","body":"x"}]'::jsonb)`);
    const live = await id(sql`insert into workflows (agency_id, sub_account_id, name, status) values (${agencyId}, ${subId}, 'Live', 'active') returning id`);
    for (const c of [a, b]) await t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subId}, ${live}, ${c})`);
    const count = async () => (await one<{ m: number; w: number; q: number }>(sql`select (select count(*)::int from messages) m, (select count(*)::int from workflow_enrollments) w, (select count(*)::int from meta_event_queue) q`));
    const before = await count();
    const were = await everything(a, b);

    await merge(a, b);

    expect(await count()).toEqual(before);
    expect(await one(sql`select first_name, last_name, email, phone, tags, custom_fields, created_at < now() - interval '1 year' as old from contacts where id = ${a}`)).toEqual({
      first_name: "Kavita", last_name: "Rao", email: "keep@example.com", phone: p, tags: ["Buyer", "Hot"], custom_fields: { city: "Pune", age: "40", plan: "gold" }, old: true,
    });
    expect(await rows(sql`select id from contacts where id = ${b}`)).toEqual([]);
    const mine = await rows<{ title: string; status: string; id: string }>(sql`select co.title, e.status, e.id from course_enrollments e join courses co on co.id = e.course_id where e.contact_id = ${a} order by 1`);
    expect(mine.map((x) => [x.title, x.status])).toEqual([["A", "active"], ["B", "active"], ["Both", "active"]]);
    expect(await rows(sql`select lesson_id from lesson_progress where enrollment_id = ${ea}`)).toHaveLength(2);
    expect((await rows<{ body: string }>(sql`select m.body from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${a} order by 1`)).map((x) => x.body)).toEqual(["to a", "to b"]);
    expect(await one(sql`select unread_count from conversations where contact_id = ${a}`)).toEqual({ unread_count: 2 });
    for (const table of ["contact_tasks", "orders"]) expect(await rows(sql`select 1 from ${sql.identifier(table)} where contact_id = ${a}`), table).toHaveLength(1);
    expect(await rows(sql`select status from community_members where contact_id = ${a} and community_id = ${communityId}`)).toEqual([{ status: "active" }]);
    expect((await rows<{ body: string }>(sql`select body from contact_notes where contact_id = ${a}`)).map((x) => x.body)).toEqual(expect.arrayContaining(["Likes mornings", expect.stringMatching(/^Merged with Kavita Rao \(gone@example\.com, \d+\)\.$/)]));
    expect(await one(sql`select page_views from portal_visits where contact_id = ${a}`)).toEqual({ page_views: 5 });
    expect(await total(a)).toBe(allPoints);
    expect(await one(sql`select (select sum(points)::int from community_points_ledger where contact_id = ${a}) as ledger, (select sum(points)::int from community_points_daily where contact_id = ${a}) as daily`)).toEqual({ ledger: allPoints, daily: allPoints });
    expect(await rows(sql`select status from workflow_enrollments where contact_id = ${a} and workflow_id = ${live} order by status`)).toEqual([{ status: "active" }, { status: "cancelled" }]);
    // Nothing is left behind under the old id.
    const left = await rows<{ q: string }>(sql`select format('select %L as t, count(*)::int as n from public.%I where %I = %L', tab || '.' || col, tab, col, ${b}::uuid) as q from app.contact_columns()`);
    const found = await rows<{ t: string; n: number }>(sql.raw(left.map((x) => x.q).join(" union all ")));
    expect(found.filter((x) => x.n > 0)).toEqual([]);

    // The log: both contacts as they were, what moved, and the double enrolment.
    const log = await one<{ kept_contact_id: string; merged: { email: string }; kept_before: { email: string }; moved: Record<string, number>; same: Record<string, unknown[]>; merged_by: string }>(sql`select * from contact_merges where merged_id = ${b}`);
    expect(log).toMatchObject({ kept_contact_id: a, merged: { email: "gone@example.com" }, kept_before: { email: "keep@example.com" }, merged_by: owner });
    expect(log.moved).toMatchObject({ course_enrollments: 1, contact_notes: 1, orders: 1, messages: 1, lesson_progress: 1 });
    expect(log.same.course_enrollments).toHaveLength(1);
    expect(log.same.lesson_progress).toHaveLength(1);

    // Both emails sign in to the one contact, and links to the old contact lead to it.
    expect(await extras(a)).toEqual([{ email: "gone@example.com", can_sign_in: true, source: "merge" }]);
    const signsIn = (email: string) =>
      withService(t.admin, async (tx) => {
        await tx.execute(sql`select set_config('app.portal_id', ${subId}, true)`);
        return [...(await tx.execute<{ contact_id: string }>(sql`select contact_id from app.student_lookup(${subId}, ${email})`))][0]?.contact_id;
      });
    expect(await signsIn("keep@example.com")).toBe(a);
    expect(await signsIn("gone@example.com")).toBe(a);
    await withService(t.admin, (tx) => tx.execute(sql`select app.unsubscribe_contact(${b})`));
    expect(await one(sql`select unsubscribed_at is not null as off from contacts where id = ${a}`)).toEqual({ off: true });

    // Undone: both contacts and every row of theirs as they were. What happened since stays with the kept one.
    const later = await id(sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, body) values (${agencyId}, ${subId}, ${ca}, 'inbound', 'email', 'since') returning id`);
    const counted = await count();
    await undo(b);
    expect(await count()).toEqual(counted);
    const now = await everything(a, b);
    const key = (table: string, rowId: string) => `${table} {"id": "${rowId}"}`;
    expect(now[key("messages", later)]).toMatchObject({ conversation_id: ca });
    const back = Object.entries(now).filter(([k, d]) => k.startsWith("contact_notes") && String(d.body).startsWith("Brought back"));
    expect(back.map(([, d]) => [d.contact_id, d.body])).toEqual([[b, `Brought back: the merge into Kavita was undone. The number ${p} stays with them.`]]);
    const unsubscribed = Object.entries(now).filter(([k, d]) => k.startsWith("contact_notes") && d.body === "Unsubscribed from marketing email");
    expect(unsubscribed.map(([, d]) => d.contact_id)).toEqual([a]);
    for (const k of [back[0]![0], unsubscribed[0]![0], key("messages", later)]) delete now[k];
    expect(now[key("contacts", b)]).toMatchObject({ phone: null, email: "gone@example.com" });
    // The number stays with the kept contact; they unsubscribed after the merge, and the new message is theirs.
    for (const [k, over] of [[key("contacts", b), ["phone"]], [key("contacts", a), ["unsubscribed_at", "updated_at"]], [key("conversations", ca), ["last_message_at", "last_message_preview", "updated_at", "unread_count", "last_inbound_at"]]] as const)
      for (const c of over) for (const side of [now, were]) delete side[k]![c];
    expect(now).toEqual(were);
    expect(await signsIn("gone@example.com")).toBe(b);
    expect(await one(sql`select app.merged_into(${b}) as id`)).toEqual({ id: b });
    await expect(undo(b)).resolves.toHaveLength(0);
    // And merged again.
    await merge(a, b);
    expect(await signsIn("gone@example.com")).toBe(a);
  });

  it("joins members' direct messages, and a chat between the two is kept in the log", async () => {
    const [a, b, c] = [await contact({ first: "A" }), await contact({ first: "B" }), await contact({ first: "C" })];
    const thread = async (x: string, y: string, body: string) => {
      const tid = await id(sql`insert into member_threads (agency_id, sub_account_id, portal_id, kind, contact_a, contact_b) values (${agencyId}, ${subId}, ${subId}, 'dm', least(${x}::uuid, ${y}::uuid), greatest(${x}::uuid, ${y}::uuid)) returning id`);
      for (const m of [x, y]) await t.admin.execute(sql`insert into member_thread_members (agency_id, sub_account_id, thread_id, contact_id) values (${agencyId}, ${subId}, ${tid}, ${m})`);
      const msg = await id(sql`insert into member_thread_messages (agency_id, sub_account_id, thread_id, sender_contact_id, body) values (${agencyId}, ${subId}, ${tid}, ${x}, ${body}) returning id`);
      await t.admin.execute(sql`insert into member_message_attachments (agency_id, sub_account_id, thread_id, message_id, kind, storage_key, file_name, mime, size_bytes) values (${agencyId}, ${subId}, ${tid}, ${msg}, 'image', ${`${tid}/x.webp`}, 'x.webp', 'image/webp', 10)`);
      return tid;
    };
    const ac = await thread(a, c, "a to c");
    await thread(b, c, "b to c");
    await thread(a, b, "a to b");
    const were = await everything(a, b);
    await merge(a, b);
    await undo(b);
    const now = await everything(a, b);
    for (const k of Object.keys(now).filter((k) => k.startsWith("contact_notes"))) delete now[k];
    expect(now).toEqual(were);
    await merge(a, b);
    expect(await rows(sql`select body, sender_contact_id as s from member_thread_messages where thread_id = ${ac} order by body`)).toEqual([{ body: "a to c", s: a }, { body: "b to c", s: a }]);
    expect(await rows(sql`select 1 from member_message_attachments where thread_id = ${ac}`)).toHaveLength(2);
    expect(await rows(sql`select 1 from member_threads where ${a} in (contact_a, contact_b)`)).toHaveLength(1);
    const { same } = await one<{ same: { member_threads: { messages: { body: string }[] }[] } }>(sql`select same from contact_merges where merged_id = ${b} and undone_at is null`);
    expect(same.member_threads[0]!.messages.map((m) => m.body)).toEqual(["a to b"]);
  });

  it("merges every number shared from before, keeps the contact that signs in, and leaves the skipped number and other accounts alone", async () => {
    const [p, q, keepShared] = [phone(), phone(), phone()];
    const sub = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Old", timezone: "Asia/Kolkata" }).returning())[0]!.id);
    const c: Record<string, string> = {};
    await shared(async () => {
      for (const [key, ph] of [["old", p], ["buyer", p], ["login", p], ["few", q], ["many", q], ["skip1", keepShared], ["skip2", keepShared]] as const) c[key] = await contact({ phone: ph, email: `${key}@old.example.com`, sub });
    });
    const co = await id(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${sub}, 'C', 'published') returning id`);
    await t.admin.execute(sql`update contacts set created_at = now() - interval '1 year' where id in (${c.old}, ${c.few})`);
    await t.admin.execute(sql`insert into orders (id, agency_id, sub_account_id, contact_id, product_name, amount, currency, provider, provider_ref, status, customer) values (gen_random_uuid(), ${agencyId}, ${sub}, ${c.buyer}, 'C', 100, 'INR', 'razorpay', ${`r_${c.buyer}`}, 'paid', '{}'::jsonb)`);
    await t.admin.execute(sql`insert into portal_visits (agency_id, sub_account_id, contact_id, day) values (${agencyId}, ${sub}, ${c.login}, current_date)`);
    await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${sub}, ${co}, ${c.many})`);

    // While they're still two, a code on WhatsApp and a sign-up already find the one the person uses.
    expect(await signUp({ phone: q }, sub)).toBe(c.many);
    expect((await get(c.many!)).email).toBe("many@old.example.com");

    const skip = [keepShared.slice(1)];
    const arr = sql`array[${skip[0]}]::text[]`;
    expect(await rows<{ contact_ids: string[] }>(sql`select contact_ids from app.phone_duplicates(${sub}, ${arr}) order by digits`)).toEqual([{ contact_ids: [c.login, c.buyer, c.old] }, { contact_ids: [c.many, c.few] }]);
    const run = (limit: number) => one(sql`select * from app.merge_phone_duplicates(${sub}, ${arr}, 'test', ${limit})`);
    expect(await run(1)).toEqual({ numbers: 1, merged: 2 });
    expect(await run(50)).toEqual({ numbers: 1, merged: 1 });
    expect(await run(50)).toEqual({ numbers: 0, merged: 0 });
    expect((await rows<{ id: string }>(sql`select id from contacts where sub_account_id = ${sub} order by email`)).map((x) => x.id)).toEqual([c.login, c.many, c.skip1, c.skip2]);
    expect((await extras(c.login!)).map((x) => [x.email, x.can_sign_in])).toEqual([["buyer@old.example.com", true], ["old@old.example.com", true]]);
    expect(await rows(sql`select 1 from orders where contact_id = ${c.login}`)).toHaveLength(1);
    expect(await rows(sql`select batch from contact_merges where sub_account_id = ${sub}`)).toEqual([{ batch: "test" }, { batch: "test" }, { batch: "test" }]);
    // Two merged into one contact: undone newest first.
    expect(await pgError(undo(c.buyer!))).toMatchObject({ code: "22023" });
    await undo(c.old!);
    await undo(c.buyer!);
    expect((await rows<{ id: string }>(sql`select id from contacts where sub_account_id = ${sub} order by email`)).map((x) => x.id)).toEqual([c.buyer, c.login, c.many, c.old, c.skip1, c.skip2]);
    expect(await rows(sql`select contact_id from orders where sub_account_id = ${sub}`)).toEqual([{ contact_id: c.buyer }]);
    expect(await extras(c.login!)).toEqual([]);
    // The unique index, made while the skipped number is still shared: only those contacts are left out of it.
    const file = await readFile(new URL("../migrations/1545_contact_phone_key.sql", import.meta.url), "utf8");
    await t.admin.execute(sql.raw(file));
    const { def } = await one<{ def: string }>(sql`select pg_get_indexdef('contacts_phone_digits_key'::regclass) as def`);
    for (const k of ["skip1", "skip2"]) expect(def).toContain(c[k]);
    for (const k of ["login", "many"]) expect(def).not.toContain(c[k]);
    // It holds by itself, for two saves at the same moment.
    await t.admin.execute(sql`alter table contacts disable trigger contact_identity`);
    expect(await pgError(contact({ phone: q, sub }))).toMatchObject({ code: "23505" });
    await t.admin.execute(sql`alter table contacts enable trigger contact_identity`);
    // The skipped number: both contacts can still be edited, and no third one can take it.
    await withUser(t.admin, { sub: owner }, (tx) => tx.execute(sql`update contacts set first_name = 'Edited', phone = ${keepShared} where id = ${c.skip1}`));
    expect(await pgError(contact({ phone: keepShared, sub }))).toMatchObject({ code: "23505" });
  });
});
