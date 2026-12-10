import { contacts, customFieldDefinitions, formSubmissions, subAccounts, withAnon, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  captureRequestTracking,
  createAgency,
  createForm,
  createHtmlPage,
  createSubAccount,
  getForm,
  newField,
  publishPage,
  saveForm,
  setFormStatus,
  submitForm,
  submitSiteForm,
  TRACKING_FIELDS,
  visitTracking,
  type TrackingValues,
} from "../src";

// The native tracker end to end: a visit through the proxy's cookie rules, a submission through the
// submit route's capture, and what lands on the submission and the contact (migration 0165).
let t: TestDb;
let owner: string;
let agencyId: string;
let subA: string;
let subB: string;
let formA: string;
let formB: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const DAY = 86_400_000;
const T0 = Date.parse("2026-12-01T09:00:00Z");

/** A browser: keeps the cookies the proxy sets, visits pages and submits forms. */
function browser(ip: string) {
  const jar: Record<string, string> = {};
  return {
    jar,
    visit(url: string, nowMs: number, referrer?: string) {
      const r = visitTracking({ url, cookie: (n) => jar[n], referrer, host: new URL(url).host, nowMs });
      for (const c of r.set) jar[c.name] = c.value;
      return r;
    },
    capture(nowMs: number, body: unknown = {}): TrackingValues {
      return captureRequestTracking({ headers: new Headers({ "x-forwarded-for": ip, "user-agent": CHROME, referer: "https://clinic.example.com/offer" }), cookie: (n) => jar[n], body, nowMs });
    },
  };
}

async function makeForm(sub: string, name: string) {
  const id = await as(owner, (tx) => createForm(tx, { agencyId, subAccountId: sub, userId: owner }, name));
  const form = (await as(owner, (tx) => getForm(tx, sub, id)))!;
  await as(owner, (tx) =>
    saveForm(tx, sub, id, { name, fields: [{ ...newField("first_name", "name"), required: true }, { ...newField("email", "email"), required: true }], settings: { ...form.settings, validateLeads: false, saveAnswers: false } }),
  );
  await as(owner, (tx) => setFormStatus(tx, sub, id, "active"));
  return id;
}
const contactFields = async (email: string) =>
  ((await t.admin.select({ cf: contacts.customFields, sub: contacts.subAccountId }).from(contacts).where(eq(contacts.email, email))) as { cf: Record<string, string>; sub: string }[]);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  subB = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  formA = await makeForm(subA, "Free consult");
  formB = await makeForm(subB, "Trial class");
  await leadChecksOff(t.admin);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("tracking fields on every client account", () => {
  it("the database catalog matches packages/core/src/tracking-fields.ts", async () => {
    const rows = await t.admin.execute<{ key: string; label: string; type: string; rule: string }>(sql`select key, label, type::text, rule from app.tracking_field_catalog() order by pos`);
    expect(rows.map((r) => ({ key: r.key, label: r.label, type: r.type, rule: r.rule }))).toEqual(TRACKING_FIELDS.map((f) => ({ key: f.key, label: f.label, type: f.type, rule: f.rule })));
  });

  it("a client account created after the migration has them, system and read-only, in Tracking details", async () => {
    const defs = await t.admin.execute<{ key: string; is_system: boolean; read_only: boolean; group_name: string; system_key: string }>(sql`
      select d.key, d.is_system, d.read_only, g.name as group_name, g.system_key
      from custom_field_definitions d join custom_field_groups g on g.id = d.group_id
      where d.sub_account_id = ${subA}::uuid and d.is_system order by d.position`);
    expect(defs.map((d) => d.key)).toEqual(TRACKING_FIELDS.map((f) => f.key));
    expect(defs.every((d) => d.is_system && d.read_only && d.group_name === "Tracking details" && d.system_key === "tracking")).toBe(true);
  });

  it("the backfill is idempotent and adopts a field someone already made with a tracking key (values kept)", async () => {
    const [sub] = await t.admin.insert(subAccounts).values({ agencyId, name: "Old account" }).returning({ id: subAccounts.id });
    // Imitate an account from before the migration that had its own utm_source field.
    await t.admin.execute(sql`delete from custom_field_definitions where sub_account_id = ${sub!.id}::uuid and is_system`);
    await t.admin.insert(customFieldDefinitions).values({ agencyId, subAccountId: sub!.id, key: "utm_source", label: "Source", type: "select", options: ["fb"] });
    const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId: sub!.id, firstName: "Old", customFields: { utm_source: "fb" } }).returning({ id: contacts.id });
    await t.admin.execute(sql`select app.seed_tracking_fields(${sub!.id}::uuid)`);
    await t.admin.execute(sql`select app.seed_tracking_fields(${sub!.id}::uuid)`);
    const defs = await t.admin.select().from(customFieldDefinitions).where(eq(customFieldDefinitions.subAccountId, sub!.id));
    expect(defs).toHaveLength(TRACKING_FIELDS.length);
    expect(defs.find((d) => d.key === "utm_source")).toMatchObject({ isSystem: true, readOnly: true, label: "UTM source", type: "text", options: [] });
    expect((await t.admin.select({ cf: contacts.customFields }).from(contacts).where(eq(contacts.id, c!.id)))[0]!.cf).toEqual({ utm_source: "fb" });
  });
});

describe("a submission stores the visitor's tracking", () => {
  it("a new lead from an ad (?utm_*&fbclid) fills Tracking details and the submission snapshot", async () => {
    const b = browser("2401:4900:1c1a:1::7");
    b.visit("https://clinic.example.com/offer?utm_source=fb&utm_medium=paid&utm_campaign=x&utm_ad_id=123&fbclid=AbC", T0, "https://m.facebook.com/");
    b.visit("https://clinic.example.com/offer", T0 + 60_000); // a reload: no new touch
    const tracking = b.capture(T0 + 120_000);
    await visitor((tx) => submitForm(tx, formA, { name: "Asha", email: "asha@example.com" }, {}, {}, tracking));

    const [c] = await contactFields("asha@example.com");
    expect(c!.cf).toMatchObject({
      utm_source: "fb", utm_medium: "paid", utm_campaign: "x", utm_ad_id: "123", fbclid: "AbC",
      first_utm_source: "fb", first_utm_campaign: "x", first_fbclid: "AbC",
      fbc: `fb.1.${T0}.AbC`, // made when the fbclid was first seen, not at submit time
      fbp: expect.stringMatching(new RegExp(`^fb\\.1\\.${T0}\\.\\d{10}$`)),
      ip_address: "2401:4900:1c1a:1::7", user_agent: CHROME,
      landing_page_url: "https://clinic.example.com/offer?utm_source=fb&utm_medium=paid&utm_campaign=x&utm_ad_id=123&fbclid=AbC",
      initial_referrer: "https://m.facebook.com/",
      event_source_url: "https://clinic.example.com/offer",
      visitor_id: b.jar._asr_vid, first_visitor_id: b.jar._asr_vid, session_id: b.jar._asr_sid, event_id: tracking.event_id,
    });
    const [sub] = await t.admin.select({ tracking: formSubmissions.tracking }).from(formSubmissions).where(eq(formSubmissions.formId, formA));
    expect(sub!.tracking).toEqual(tracking);
  });

  it("a return visit from another ad updates the latest touch (as a whole) but never first_*; no-touch resubmits blank nothing", async () => {
    const b = browser("203.0.113.10");
    b.visit("https://clinic.example.com/offer?utm_source=fb&utm_campaign=diwali&utm_term=teeth&fbclid=One1", T0);
    await visitor((tx) => submitForm(tx, formA, { name: "Ravi", email: "ravi@example.com" }, {}, {}, b.capture(T0 + 1000)));

    b.visit("https://clinic.example.com/offer?utm_source=google&utm_campaign=brand&gclid=Cj0", T0 + 3 * DAY, "https://www.google.com/");
    const second = b.capture(T0 + 3 * DAY + 1000);
    await visitor((tx) => submitForm(tx, formA, { name: "Ravi", email: "ravi@example.com" }, {}, {}, second));
    let [c] = await contactFields("ravi@example.com");
    expect(c!.cf).toMatchObject({ utm_source: "google", utm_campaign: "brand", gclid: "Cj0", first_utm_source: "fb", first_utm_campaign: "diwali", first_utm_term: "teeth", first_fbclid: "One1" });
    // The touch is atomic: the earlier ad's term and fbclid aren't mixed into the latest touch.
    expect(c!.cf.utm_term).toBeUndefined();
    expect(c!.cf.fbclid).toBeUndefined();
    // The Meta click cookie stays (Meta's rule: fbc only changes with a new fbclid).
    expect(c!.cf.fbc).toBe(`fb.1.${T0}.One1`);
    expect(c!.cf.event_id).toBe(second.event_id);

    // From another device with nothing known: the contact keeps its attribution; IP and browser update.
    const other = browser("198.51.100.20");
    await visitor((tx) => submitForm(tx, formA, { name: "Ravi", email: "ravi@example.com" }, {}, {}, other.capture(T0 + 4 * DAY)));
    [c] = await contactFields("ravi@example.com");
    expect(c!.cf).toMatchObject({ utm_source: "google", first_utm_source: "fb", ip_address: "198.51.100.20", fbc: `fb.1.${T0}.One1` });
  });

  it("a form in another client account is isolated (same person, separate contacts and tracking)", async () => {
    const b = browser("203.0.113.30");
    b.visit("https://clinic.example.com/offer?utm_source=fb&utm_campaign=dental", T0);
    await visitor((tx) => submitForm(tx, formA, { name: "Meena", email: "meena@example.com" }, {}, {}, b.capture(T0 + 1000)));
    const gym = browser("203.0.113.31");
    gym.visit("https://gym.example.com/trial?utm_source=ig&utm_campaign=gym", T0 + DAY);
    await visitor((tx) => submitForm(tx, formB, { name: "Meena", email: "meena@example.com" }, {}, {}, gym.capture(T0 + DAY + 1000)));
    const rows = await contactFields("meena@example.com");
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.sub === subA)!.cf).toMatchObject({ utm_campaign: "dental", first_utm_campaign: "dental", ip_address: "203.0.113.30" });
    expect(rows.find((r) => r.sub === subB)!.cf).toMatchObject({ utm_campaign: "gym", first_utm_campaign: "gym", ip_address: "203.0.113.31" });
  });

  it("an embedded form on another site (no cookies) uses what the browser saw", async () => {
    const b = browser("203.0.113.40");
    const tracking = b.capture(T0, { utm_source: "newsletter", utm_campaign: "dec", landing_page_url: "https://blog.example.org/post", event_id: "evt-embed-0001" });
    await visitor((tx) => submitForm(tx, formA, { name: "Kiran", email: "kiran@example.com" }, {}, {}, tracking));
    const [c] = await contactFields("kiran@example.com");
    expect(c!.cf).toMatchObject({ utm_source: "newsletter", first_utm_source: "newsletter", landing_page_url: "https://blog.example.org/post", event_id: "evt-embed-0001", ip_address: "203.0.113.40" });
  });

  it("website (HTML) page forms: the tracking inputs go to Tracking details, not the note", async () => {
    const { id: pageId } = await as(owner, (tx) => createHtmlPage(tx, { agencyId, subAccountId: subA, userId: owner }, { title: "Offer", html: '<form method="post" action="{{form_action}}"><input name="email"></form>' }));
    await as(owner, (tx) => publishPage(tx, subA, pageId));
    const b = browser("203.0.113.50");
    b.visit("https://clinic.example.com/offer2?utm_source=fb&fbclid=Site1", T0);
    const raw = { email: "site@example.com", city: "Pune", utm_source: "fb", fbclid: "Site1", event_id: "evt-site-00001" };
    const tracking = b.capture(T0 + 1000, raw);
    await visitor((tx) => submitSiteForm(tx, pageId, raw, tracking));
    const [c] = await contactFields("site@example.com");
    expect(c!.cf).toMatchObject({ utm_source: "fb", fbclid: "Site1", fbc: `fb.1.${T0}.Site1`, event_id: "evt-site-00001", ip_address: "203.0.113.50" });
    const notes = await t.admin.execute<{ body: string }>(sql`select n.body from contact_notes n join contacts c on c.id = n.contact_id where c.email = 'site@example.com'`);
    expect(notes[0]!.body).toContain("city: Pune");
    expect(notes[0]!.body).not.toContain("utm_source");
    expect(notes[0]!.body).not.toContain("event_id");
  });

  it("visitors can't send junk keys or values through the database function either", async () => {
    await visitor((tx) =>
      tx.execute(sql`select app.submit_form(${formA}::uuid, '{"first_name":"Zed","email":"zed@example.com"}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, false,
        ${JSON.stringify({ utm_source: "ok", hacked: "x", first_utm_source: 5, utm_medium: "   " })}::jsonb)`),
    );
    const [c] = await contactFields("zed@example.com");
    expect(c!.cf).toEqual({ utm_source: "ok" });
    const [s] = await t.admin.select({ tracking: formSubmissions.tracking }).from(formSubmissions).where(and(eq(formSubmissions.formId, formA), sql`${formSubmissions.tracking} ->> 'utm_source' = 'ok'`));
    expect(s!.tracking).toEqual({ utm_source: "ok" });
  });
});
