import { customValues, forms, opportunities, pages, pipelineStages, webinarRegistrations, webinars, withAnon, withService, withUser, workflowEnrollments, workflows, type UserTx } from "@asr/db";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  addFormToFunnel,
  addFunnelStep,
  firstNextStep,
  firstNextStepLink,
  moveFunnelStep,
  NOT_A_NEXT_STEP,
  connectEmailChannel,
  createFormFromSpec,
  createAgency,
  createSubAccount,
  FUNNEL_TEMPLATES,
  funnelMergeFields,
  getFunnel,
  getPublishedPage,
  idleFormAutomations,
  instantiateFunnelTemplate,
  parseFunnelSettings,
  publishFunnel,
  runDueWorkflows,
  saveFunnelSettings,
  setFunnelChecklistItem,
  stepSchema,
  submitForm,
  unpublishFunnel,
  workflowProgress,
  ymdInZone,
  zonedTimeToUtc,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
/** 19:00 IST, d days from now (fixed time of day so reminders like "09:00 on the day" are predictable). */
const at7pm = (d: number) => zonedTimeToUtc(ymdInZone(new Date(Date.now() + d * 86_400_000), "Asia/Kolkata"), "19:00", "Asia/Kolkata").toISOString();

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("all templates (data)", () => {
  it("every workflow each template builds is valid, under 50 steps, with placeholder-marked messages", () => {
    for (const tpl of Object.values(FUNNEL_TEMPLATES)) {
      for (const whatsappChannel of ["qr", "api", "none"] as const) {
        const settings = parseFunnelSettings({ ...tpl!.defaults(new Date()), whatsappChannel });
        const stages = Object.fromEntries((tpl!.pipeline?.stages ?? []).map((s) => [s.key, `st-${s.key}`]));
        const ids = { subAccountId: "s", pipelineId: "p", stages, webinarId: tpl!.webinar ? "w" : null, forms: Object.fromEntries(tpl!.forms.map((f) => [f.key, `f-${f.key}`])), pagePaths: { booking: "/p/s/x-book", assessment: "/p/s/x-assessment" } };
        for (const wf of tpl!.workflows) {
          const built = wf.build({ funnelName: "X", settings, ids });
          expect(built.steps.length, `${tpl!.type} ${wf.key}`).toBeLessThanOrEqual(50);
          expect(new Set(built.steps.map((s) => s.id)).size, `${tpl!.type} ${wf.key} ids`).toBe(built.steps.length);
          for (const s of built.steps) {
            expect(stepSchema.safeParse(s).success, `${tpl!.type} ${wf.key} ${s.id}`).toBe(true);
            // Lead generation's delivery email is ready to send as it is (the funnel can go live straight away).
            if (s.type === "send_email" && !(tpl!.type === "lead_gen" && s.id === "lg-email")) expect(s.body.startsWith("[EDIT]"), `${tpl!.type} ${s.id}`).toBe(true);
          }
          if (whatsappChannel === "none") expect(built.steps.map((s) => s.type)).not.toContain("send_whatsapp");
        }
        for (const step of tpl!.steps) if (step.page) expect(() => step.page!({ funnelName: "X", settings, ids })).not.toThrow();
      }
      if (!tpl!.ready) expect(tpl!.checklist({ settings: parseFunnelSettings({}), webinarId: null }).some((c) => c.todo)).toBe(true);
    }
  });
});

describe("pipeline stages driven by payments and bookings (data)", () => {
  it("move only deals already in the funnel's pipeline, on the funnel's product and calendar", () => {
    const cases: [string, string, "order_paid" | "appointment_booked", string][] = [
      ["free_webinar", "purchased", "order_paid", "purchased"],
      ["free_webinar", "booked", "appointment_booked", "booked"],
      ["paid_webinar", "booked", "appointment_booked", "booked"],
      ["lead_magnet", "booked", "appointment_booked", "booked"],
      ["lead_magnet", "won", "order_paid", "won"],
    ];
    for (const [type, key, on, stage] of cases) {
      const tpl = FUNNEL_TEMPLATES[type as keyof typeof FUNNEL_TEMPLATES]!;
      expect(tpl.pipeline!.stages.map((x) => x.key), type).toContain(stage);
      const wf = tpl.workflows.find((w) => w.key === key)!;
      const stages = Object.fromEntries(tpl.pipeline!.stages.map((x) => [x.key, `st-${x.key}`]));
      const ids = { subAccountId: "s", pipelineId: "p", stages, webinarId: null, forms: {}, pagePaths: {} };
      const picked = wf.build({ funnelName: "X", settings: parseFunnelSettings({ offerProductId: "prod-1", calendarId: "cal-1" }), ids });
      expect(picked.trigger).toEqual(on === "order_paid" ? { type: on, productId: "prod-1" } : { type: on, calendarId: "cal-1" });
      expect(picked.steps).toEqual([expect.objectContaining({ type: "move_opportunity", pipelineId: "p", stageId: `st-${stage}`, createIfMissing: false })]);
      const any = wf.build({ funnelName: "X", settings: parseFunnelSettings({}), ids });
      expect(any.trigger).toMatchObject(on === "order_paid" ? { productId: null } : { calendarId: null });
    }
  });
});

describe("free webinar template (data)", () => {
  it("every workflow it builds is valid for each room and WhatsApp channel, and the messages are marked as placeholders", () => {
    const tpl = FUNNEL_TEMPLATES.free_webinar!;
    for (const room of ["in_app", "zoom"] as const) {
      for (const whatsappChannel of ["qr", "api", "none"] as const) {
        const settings = parseFunnelSettings({ eventStart: inDays(5), room, whatsappChannel });
        const ids = { subAccountId: "s", pipelineId: "p", stages: { registered: "a", attended: "b", no_show: "c", offer_clicked: "d" }, webinarId: room === "in_app" ? "w" : null, forms: { registration: "f" }, pagePaths: {} };
        for (const wf of tpl.workflows) {
          const built = wf.build({ funnelName: "X", settings, ids });
          for (const s of built.steps) expect(stepSchema.safeParse(s).success, `${wf.key} ${s.id}`).toBe(true);
          const types = built.steps.map((s) => s.type);
          if (whatsappChannel === "none") expect(types).not.toContain("send_whatsapp");
          for (const s of built.steps) if (s.type === "send_email") expect(s.body.startsWith("[EDIT]")).toBe(true);
        }
        const w1 = tpl.workflows[0]!.build({ funnelName: "X", settings, ids });
        expect(w1.steps.filter((s) => s.type === "wait_event")).toHaveLength(6); // T-1d, morning, T-3h, T-1h, T-15m, T
        expect(w1.steps.some((s) => s.type === "register_webinar")).toBe(room === "in_app");
      }
    }
  });

  it("formats the {{funnel.*}} fields in the funnel's time zone", () => {
    const m = funnelMergeFields("March class", parseFunnelSettings({ eventStart: "2030-03-16T13:30:00Z", timezone: "Asia/Kolkata", hostName: "Dr Asha" }), "https://crm.example.test/w/room/abc");
    expect(m.event_start).toBe("Saturday, 16 March, 7:00 pm IST");
    expect(m.event_time).toBe("7:00 pm IST");
    expect(m.join_link).toBe("https://crm.example.test/w/room/abc");
    expect(m.calendar_link).toContain("dates=20300316T133000Z%2F20300316T143000Z");
  });
});

describe("starter templates", () => {
  it("create their pages, forms, automations and pipelines; call funnels send not-a-fit answers to their page; checkout forms follow the checkout link", async () => {
    for (const [type, name] of [["paid_webinar", "Paid class"], ["long_form_call", "Strategy call"], ["vsl_call", "VSL call"], ["cam", "Course"], ["lead_magnet", "Free guide"]] as const) {
      const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type, name }));
      const f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
      expect(f.steps.length, type).toBeGreaterThan(1);
      expect(f.workflows.length, type).toBe(FUNNEL_TEMPLATES[type]!.workflows.length);
      expect(f.checklist.some((c) => c.todo), type).toBe(!FUNNEL_TEMPLATES[type]!.ready);
      const [wf] = await t.admin.select().from(workflows).where(eq(workflows.id, f.workflows[0]!.id));
      expect(z.array(stepSchema).safeParse(wf!.steps).success, type).toBe(true);
    }
    const call = (await t.admin.execute<{ id: string }>(sql`select id from funnels where name = 'Strategy call'`))[0]!.id;
    const cf = (await as((tx) => getFunnel(tx, subAccountId, call)))!;
    const [app] = await t.admin.select().from(forms).where(eq(forms.id, cf.forms[0]!.id));
    expect(app!.settings).toMatchObject({ redirectUrl: `https://crm.example.test/p/${subAccountId}/strategy-call-book`, disqualify: { rules: [], redirectUrl: `https://crm.example.test/p/${subAccountId}/strategy-call-not-a-fit` } });
    expect(app!.settings).toMatchObject({ saveFirstStep: true });
    const [w0] = await t.admin.select().from(workflows).where(eq(workflows.id, cf.workflows.find((w) => w.name.includes("W0"))!.id));
    expect(w0!.trigger).toEqual({ type: "form_started", formId: app!.id });
    expect(JSON.stringify(w0!.steps)).toContain(`https://crm.example.test/p/${subAccountId}/strategy-call"`);
    const [w1] = await t.admin.select().from(workflows).where(eq(workflows.id, cf.workflows.find((w) => w.name.includes("W1"))!.id));
    expect(JSON.stringify(w1!.steps)).toContain(`https://crm.example.test/p/${subAccountId}/strategy-call-book`);
    // Paid webinar: the popup goes to the thank-you page until the checkout link is set, then to the checkout.
    const paid = (await t.admin.execute<{ id: string }>(sql`select id from funnels where name = 'Paid class'`))[0]!.id;
    const pf = (await as((tx) => getFunnel(tx, subAccountId, paid)))!;
    expect(pf.settings).toMatchObject({ price: "₹19", orderBumpPrice: "₹199", upsellPrice: "₹999" });
    const redirect = async () => ((await t.admin.select().from(forms).where(eq(forms.id, pf.forms[0]!.id)))[0]!.settings as { redirectUrl: string }).redirectUrl;
    expect(await redirect()).toBe(`https://crm.example.test/p/${subAccountId}/paid-class-thank-you`);
    await as((tx) => saveFunnelSettings(tx, scope(), paid, { ...pf.settings, offerLink: "https://pay.example.com/ticket" }));
    expect(await redirect()).toBe("https://pay.example.com/ticket");
    const cam = (await t.admin.execute<{ settings: { price: string } }>(sql`select settings from funnels where name = 'Course'`))[0]!;
    expect(cam.settings.price).toBe("₹699");
  });
});

describe("adding the funnel's own forms", () => {
  it("wires a new form into the template's form-started / form-submitted automations, keeping the template's form", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "cam", name: "Course wiring" }));
    const f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    const formTriggered = async () =>
      (await t.admin.select({ id: workflows.id, trigger: workflows.trigger }).from(workflows).where(inArray(workflows.id, f.workflows.map((w) => w.id)))).filter((w) =>
        ["form_submitted", "form_started"].includes((w.trigger as { type: string }).type),
      );
    const before = await formTriggered();
    expect(before.length).toBeGreaterThan(0);
    const sales = await as((tx) => createFormFromSpec(tx, scope(), { name: "Sales form", fields: [{ kind: "first_name" }, { kind: "email", required: true }] }));
    const { wired } = await as((tx) => addFormToFunnel(tx, subAccountId, id, sales.id));
    expect(wired.length).toBe(before.filter((w) => (w.trigger as { formId?: string | null; formIds?: string[] }).formId || (w.trigger as { formIds?: string[] }).formIds?.length).length);
    for (const w of await formTriggered()) {
      const old = before.find((b) => b.id === w.id)!.trigger as { formId?: string | null; formIds?: string[] };
      const tr = w.trigger as { formId: string | null; formIds?: string[] };
      if (!old.formId && !old.formIds?.length) continue; // "any form" stays as it is
      expect(tr.formId).toBeNull();
      expect(tr.formIds).toEqual(expect.arrayContaining([...(old.formId ? [old.formId] : []), ...(old.formIds ?? []), sales.id]));
    }
    expect((await as((tx) => getFunnel(tx, subAccountId, id)))!.forms.map((x) => x.id)).toContain(sales.id);
    // Adding it again changes nothing; wire: false only lists it under the funnel.
    expect((await as((tx) => addFormToFunnel(tx, subAccountId, id, sales.id))).wired).toEqual([]);
    const other = await as((tx) => createFormFromSpec(tx, scope(), { name: "Survey", fields: [{ kind: "email", required: true }] }));
    expect((await as((tx) => addFormToFunnel(tx, subAccountId, id, other.id, { wire: false }))).wired).toEqual([]);
    for (const w of await formTriggered()) expect((w.trigger as { formIds?: string[] }).formIds ?? []).not.toContain(other.id);
  });

  it("reports the draft automations a form starts (it takes submissions, but no deal is made) until the funnel is published", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "cam", name: "Course idle" }));
    const sales = await as((tx) => createFormFromSpec(tx, scope(), { name: "Idle sales form", fields: [{ kind: "email", required: true }] }));
    const { wired } = await as((tx) => addFormToFunnel(tx, subAccountId, id, sales.id));
    expect(wired.length).toBeGreaterThan(0);
    const idle = await as((tx) => idleFormAutomations(tx, subAccountId, [sales.id]));
    expect(idle.map((w) => w.id).sort()).toEqual(wired.map((w) => w.id).sort());
    expect(idle.every((w) => w.status === "draft" && w.formIds.includes(sales.id))).toBe(true);
    // A form no automation names: nothing to report.
    const other = await as((tx) => createFormFromSpec(tx, scope(), { name: "Idle survey", fields: [{ kind: "email", required: true }] }));
    expect(await as((tx) => idleFormAutomations(tx, subAccountId, [other.id]))).toEqual([]);
    await as((tx) => publishFunnel(tx, subAccountId, id, { allowPlaceholders: true }));
    expect(await as((tx) => idleFormAutomations(tx, subAccountId, [sales.id]))).toEqual([]);
  });
});

describe("call funnels' booking page", () => {
  it("shows the booking calendar picked in the funnel settings, on the live page too; one picked in the page editor stays", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "vsl_call", name: "Booking check" }));
    const booking = async (published = false) => {
      const [p] = await t.admin.select({ content: pages.content, publishedContent: pages.publishedContent }).from(pages).where(eq(pages.slug, "booking-check-book"));
      const c = (published ? p!.publishedContent : p!.content) as { sections: { type: string; calendarId?: string | null }[] };
      return c.sections.filter((x) => x.type === "booking").map((x) => x.calendarId ?? null);
    };
    expect(await booking()).toEqual([null]);
    const first = "00000000-0000-4000-8000-0000000000c1";
    const second = "00000000-0000-4000-8000-0000000000c2";
    let f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    await as((tx) => saveFunnelSettings(tx, scope(), id, { ...f.settings, calendarId: first }));
    expect(await booking()).toEqual([first]);
    await as((tx) => publishFunnel(tx, subAccountId, id, { allowPlaceholders: true }));
    f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    await as((tx) => saveFunnelSettings(tx, scope(), id, { ...f.settings, calendarId: second }));
    expect(await booking()).toEqual([second]);
    expect(await booking(true)).toEqual([second]);
    // Pointed at another calendar in the page editor: a later settings change leaves it.
    const other = "00000000-0000-4000-8000-0000000000c3";
    await t.admin.execute(sql`update pages set content = jsonb_set(content, '{sections}', (select jsonb_agg(case when s->>'type' = 'booking' then s || jsonb_build_object('calendarId', ${other}::text) else s end) from jsonb_array_elements(content->'sections') s)) where slug = 'booking-check-book'`);
    f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    await as((tx) => saveFunnelSettings(tx, scope(), id, { ...f.settings, calendarId: first }));
    expect(await booking()).toEqual([other]);
    await as((tx) => unpublishFunnel(tx, subAccountId, id));
  });
});

describe("after a booking on a funnel's booking page (docs/CALENDARS.md \"Booking calendar in a funnel\")", () => {
  it("no template's disqualify page is ever the next step", () => {
    const keys = Object.values(FUNNEL_TEMPLATES).flatMap((tpl) => tpl!.forms.flatMap((f) => (f.disqualifyStep ? [f.disqualifyStep] : [])));
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(NOT_A_NEXT_STEP.has(k)).toBe(true);
  });

  it("picks the first step that can take a visitor: a page with an address, or a checkout / link step with a link", () => {
    const o = { origin: "https://crm.example.test", subAccountId: "s1", merge: { offer_link: "https://pay.example.com/o" } };
    expect(firstNextStep([], o)).toBeNull();
    expect(firstNextStep([{ key: "not_a_fit", kind: "page", slug: "nf", url: null }, { key: "confirmation", kind: "page", slug: "ok", url: null }], o)).toBe("https://crm.example.test/p/s1/ok");
    expect(firstNextStep([{ key: "a", kind: "page", slug: null, url: null }, { key: "b", kind: "link", url: "{{funnel.offer_link}}", slug: null }], o)).toBe("https://pay.example.com/o");
    expect(firstNextStep([{ key: "b", kind: "link", url: "javascript:alert(1)", slug: null }, { key: "c", kind: "checkout", url: "https://crm.example.test/pay/x", slug: null }], o)).toBe("https://crm.example.test/pay/x");
    expect(firstNextStep([{ key: "w", kind: "webinar", url: "https://x.example.com", slug: null }], o)).toBeNull();
    // A page live on the account's verified domain: there (https://<domain>/<slug>), else the app's address.
    expect(firstNextStepLink([{ key: "confirmation", kind: "page", slug: "ok", host: "lp.example-coach.test", url: null }], o)).toEqual({ url: "https://lp.example-coach.test/ok", page: true });
    expect(firstNextStepLink([{ key: "confirmation", kind: "page", slug: "ok", host: "LP.Example-Coach.test", url: null }], o)).toEqual({ url: "https://lp.example-coach.test/ok", page: true });
    expect(firstNextStepLink([{ key: "confirmation", kind: "page", slug: "ok", host: null, url: null }], o)).toEqual({ url: "https://crm.example.test/p/s1/ok", page: true });
    for (const host of ["evil.test/x", "evil.test:8080", "a b.test", "localhost", "-x.test", ""])
      expect(firstNextStep([{ key: "c", kind: "page", slug: "ok", host, url: null }], o)).toBe("https://crm.example.test/p/s1/ok");
    expect(firstNextStep([{ key: "c", kind: "page", slug: "ok", host: "lp.example-coach.test", url: null }], { ...o, origin: null })).toBe("https://lp.example-coach.test/ok");
    expect(firstNextStepLink([{ key: "b", kind: "link", url: "{{funnel.offer_link}}", slug: null }], o)).toEqual({ url: "https://pay.example.com/o", page: false });
  });

  it("the live booking page goes on to the confirmation (skipping Not a fit), follows the steps' order, and nothing outside a funnel", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "long_form_call", name: "After booking" }));
    const f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    await as((tx) => saveFunnelSettings(tx, scope(), id, { ...f.settings, calendarId: "00000000-0000-4000-8000-0000000000d1" }));
    const visit = (slug: string) => withAnon(t.admin, (tx) => getPublishedPage(tx, subAccountId, slug));
    const page = (slug: string) => `https://crm.example.test/p/${subAccountId}/${slug}`;
    expect(await visit("after-booking-book")).toBeNull(); // a draft
    await as((tx) => publishFunnel(tx, subAccountId, id, { allowPlaceholders: true }));
    expect((await visit("after-booking-book"))!.afterBooking).toBe(page("after-booking-confirmed"));
    expect((await visit("after-booking"))!.afterBooking).toBeNull(); // the sales page has no booking calendar
    expect((await visit("after-booking-book"))!.afterBookingPage).toBe(true);

    // With a verified domain the account's pages are live on, the next step is on that domain (any funnel); a domain
    // still waiting for its DNS changes nothing.
    await t.admin.execute(sql`insert into domains (agency_id, sub_account_id, hostname, status) values (${agencyId}, ${subAccountId}, 'lp.after-booking.test', 'pending')`);
    expect((await visit("after-booking-book"))!.afterBooking).toBe(page("after-booking-confirmed"));
    await t.admin.execute(sql`update domains set status = 'active' where hostname = 'lp.after-booking.test'`);
    expect((await visit("after-booking-book"))!.afterBooking).toBe("https://lp.after-booking.test/after-booking-confirmed");
    expect((await visit("after-booking-book"))!.afterBookingPage).toBe(true);
    await t.admin.execute(sql`delete from domains where hostname = 'lp.after-booking.test'`);
    expect((await visit("after-booking-book"))!.afterBooking).toBe(page("after-booking-confirmed"));

    // A custom HTML booking page (its own booking form, booking.js) gets the same next step; its other HTML, none.
    const live = (html: string) => t.admin.execute(sql`update pages set published_content = ${JSON.stringify({ html })}::jsonb where slug = 'after-booking-book'`);
    const saved = (await t.admin.execute<{ c: unknown }>(sql`select published_content as c from pages where slug = 'after-booking-book'`))[0]!.c;
    await live(`<!DOCTYPE html><html><body><form data-asr-booking="00000000-0000-4000-8000-0000000000d1"><div data-asr-slots></div></form></body></html>`);
    expect((await visit("after-booking-book"))!.afterBooking).toBe(page("after-booking-confirmed"));
    await live(`<!DOCTYPE html><html><body><p>Call us to book.</p></body></html>`);
    expect((await visit("after-booking-book"))!.afterBooking).toBeNull();
    await t.admin.execute(sql`update pages set published_content = ${JSON.stringify(saved)}::jsonb where slug = 'after-booking-book'`);

    // The confirmation moved before the booking page: only Not a fit is after it, so "You're booked!" again.
    const steps = (await as((tx) => getFunnel(tx, subAccountId, id)))!.steps;
    const confirmation = steps.find((s) => s.key === "confirmation")!;
    const booking = steps.find((s) => s.key === "booking")!;
    await as((tx) => moveFunnelStep(tx, subAccountId, id, confirmation.id, 1));
    expect((await visit("after-booking-book"))!.afterBooking).toBeNull();
    // A link step right after it takes over.
    await as((tx) => addFunnelStep(tx, scope(), id, { kind: "link", name: "Next", url: "https://next.example.com/thanks", afterStepId: booking.id }));
    expect((await visit("after-booking-book"))!.afterBooking).toBe("https://next.example.com/thanks");
    expect((await visit("after-booking-book"))!.afterBookingPage).toBe(false);

    // The same calendar on a page outside a funnel: no next step.
    await t.admin.execute(sql`update pages set slug = 'after-booking-solo' where slug = 'after-booking-book'`);
    await t.admin.execute(sql`delete from funnel_steps where funnel_id = ${id}::uuid and key = 'booking'`);
    expect((await visit("after-booking-solo"))!.afterBooking).toBeNull();
    await as((tx) => unpublishFunnel(tx, subAccountId, id));
  });
});

describe("creating, setting up and publishing a free webinar funnel", () => {
  it("creates everything as drafts in one go, with unique names", async () => {
    const start = at7pm(5);
    const { id, name } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "March class", settings: { eventStart: start, hostName: "Dr Asha" } }));
    expect(name).toBe("March class");
    const f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    expect(f.status).toBe("draft");
    expect(f.steps.map((s) => [s.key, s.kind])).toEqual([["registration", "page"], ["thank_you", "page"], ["room", "webinar"], ["offer", "link"]]);
    expect(f.steps.filter((s) => s.kind === "page").every((s) => s.publishedAt === null)).toBe(true);
    expect(f.forms).toEqual([expect.objectContaining({ name: "March class: Webinar registration", status: "paused" })]);
    expect(f.workflows.map((w) => [w.name.replace("March class: ", "").slice(0, 2), w.status])).toEqual([["W1", "draft"], ["W2", "draft"], ["W3", "draft"], ["W4", "draft"], ["W5", "draft"], ["W6", "draft"]]);
    const stages = await t.admin.select({ name: pipelineStages.name }).from(pipelineStages).where(eq(pipelineStages.pipelineId, f.pipeline!.id)).orderBy(asc(pipelineStages.position));
    expect(stages.map((s) => s.name)).toEqual(["Registered", "Attended", "No-show", "Offer clicked", "L1 purchased", "Call booked", "Won", "Lost"]);
    // The linked webinar follows the funnel and its own reminder emails are off.
    const [w] = await t.admin.select().from(webinars).where(eq(webinars.id, f.webinar!.id));
    expect(w).toMatchObject({ kind: "live", status: "draft", timezone: "Asia/Kolkata" });
    expect(w!.startsAt!.toISOString()).toBe(start);
    expect(Object.values(w!.reminders as Record<string, { enabled: boolean }>).every((r) => r.enabled === false)).toBe(true);
    // The form redirects to the thank-you page and tags the registrant.
    const [form] = await t.admin.select().from(forms).where(eq(forms.id, f.forms[0]!.id));
    expect(form!.settings).toMatchObject({ tags: ["fn-fw-registered"], redirectUrl: `https://crm.example.test/p/${subAccountId}/march-class-thank-you` });
    // Custom values written for {{custom_values.*}}.
    const cvs = await t.admin.select({ key: customValues.key, value: customValues.value }).from(customValues).where(eq(customValues.subAccountId, subAccountId));
    expect(cvs).toEqual(expect.arrayContaining([{ key: "host_name", value: "Dr Asha" }, { key: "whatsapp_group_link", value: "" }]));
    // Checklist: worked out from the settings, ticked by hand, or done by publishing.
    expect(f.checklist.find((c) => c.key === "event")).toMatchObject({ done: true, manual: false });
    expect(f.checklist.find((c) => c.key === "group")).toMatchObject({ done: false });
    await as((tx) => setFunnelChecklistItem(tx, subAccountId, id, "email", true));
    expect((await as((tx) => getFunnel(tx, subAccountId, id)))!.checklist.find((c) => c.key === "email")).toMatchObject({ done: true, manual: true });
    // A second funnel with the same name gets "(2)" and its own page addresses.
    const again = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "March class" }));
    expect(again.name).toBe("March class (2)");

  });

  it("settings update the webinar and custom values; switching to Zoom rebuilds the automations; publishing asks about placeholder copy", async () => {
    const id = (await t.admin.execute<{ id: string }>(sql`select id from funnels where name = 'March class'`))[0]!.id;
    const f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    const later = at7pm(6);
    await as((tx) => saveFunnelSettings(tx, scope(), id, { ...f.settings, eventStart: later, whatsappGroupLink: "https://chat.whatsapp.com/abc", offerLink: "https://smile.in/offer" }));
    const [w] = await t.admin.select().from(webinars).where(eq(webinars.id, f.webinar!.id));
    expect(w!.startsAt!.toISOString()).toBe(later);
    expect(w!.offer).toMatchObject({ url: "https://smile.in/offer" });
    const [cv] = await t.admin.select().from(customValues).where(eq(customValues.key, "whatsapp_group_link"));
    expect(cv!.value).toBe("https://chat.whatsapp.com/abc");
    // Custom values are shared by the account's funnels: a new funnel only fills empty ones and never blanks them.
    await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "April class" }));
    const shared = await t.admin.select({ key: customValues.key, value: customValues.value }).from(customValues).where(eq(customValues.subAccountId, subAccountId));
    expect(shared).toEqual(expect.arrayContaining([{ key: "whatsapp_group_link", value: "https://chat.whatsapp.com/abc" }, { key: "offer_link", value: "https://smile.in/offer" }, { key: "host_name", value: "Dr Asha" }]));

    // Zoom: the linked webinar holds the Zoom link; registrants are registered on it and attendance
    // (through the tracked join link) starts the follow-ups, as in our own room.
    await as((tx) => saveFunnelSettings(tx, scope(), id, { ...f.settings, eventStart: later, room: "zoom", joinLink: "https://zoom.us/j/1" }));
    const [zw] = await t.admin.select().from(webinars).where(eq(webinars.id, f.webinar!.id));
    expect(zw!.joinUrl).toBe("https://zoom.us/j/1");
    const [w1] = await t.admin.select().from(workflows).where(eq(workflows.id, f.workflows[0]!.id));
    expect(JSON.stringify(w1!.steps)).toContain("register_webinar");
    expect(JSON.stringify(w1!.steps)).toContain('"source":"webinar"');
    const [w2] = await t.admin.select().from(workflows).where(eq(workflows.id, f.workflows[1]!.id));
    expect(w2!.trigger).toMatchObject({ type: "webinar_attended", webinarId: f.webinar!.id });
    // Back to our own room.
    await as((tx) => saveFunnelSettings(tx, scope(), id, { ...f.settings, eventStart: later, room: "in_app", whatsappGroupLink: "https://chat.whatsapp.com/abc", offerLink: "https://smile.in/offer" }));

    // Refused with each page and automation that still has placeholder text named.
    const refused = await as((tx) => publishFunnel(tx, subAccountId, id)).then(() => "", (e: Error) => e.message);
    expect(refused).toMatch(/^Placeholder text is still in this funnel: Page “[^”]+”: \[/);
    expect(refused).toMatch(/Automation “[^”]+W1[^”]*”: \d+ steps?/);
    await as((tx) => publishFunnel(tx, subAccountId, id, { allowPlaceholders: true }));
    const live = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    expect(live.status).toBe("published");
    expect(live.forms[0]!.status).toBe("active");
    expect(live.workflows.every((x) => x.status === "active")).toBe(true);
    expect(live.webinar!.status).toBe("published");
    expect(live.checklist.find((c) => c.key === "publish")!.done).toBe(true);
    // The webinar room can't change while live (the WhatsApp channel can: it only changes the WhatsApp steps).
    await expect(as((tx) => saveFunnelSettings(tx, scope(), id, { ...live.settings, room: "zoom", joinLink: "https://zoom.us/j/2" }))).rejects.toThrow(/Unpublish/);
  });

  it("live pages fill in {{funnel.*}} and {{custom_values.*}}", async () => {
    const page = (await withAnon(t.admin, (tx) => getPublishedPage(tx, subAccountId, "march-class-thank-you")))!;
    const hero = page.content.sections[0] as { ctaHref: string; secondaryCtaHref: string; subheading: string };
    expect(hero.ctaHref).toBe("https://chat.whatsapp.com/abc");
    expect(hero.secondaryCtaHref).toContain("https://calendar.google.com/calendar/render?action=TEMPLATE");
    expect(hero.subheading).toMatch(/^The webinar is on \w+day, \d+ \w+, \d+:\d\d (am|pm) IST\./);
    const reg = (await withAnon(t.admin, (tx) => getPublishedPage(tx, subAccountId, "march-class")))!;
    const countdown = reg.content.sections.find((s) => s.type === "countdown") as { endsAt: string };
    expect(Number.isNaN(Date.parse(countdown.endsAt))).toBe(false);
    expect(reg.content.popup?.formId).toBeTruthy();
  });

  it("a registration from the popup runs W1: registered for the webinar, deal, confirmation with their own room link, then waits for the reminders", async () => {
    const id = (await t.admin.execute<{ id: string }>(sql`select id from funnels where name = 'March class'`))[0]!.id;
    const f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    const formId = f.forms[0]!.id;
    // The owner has replaced the [EDIT] copy (messages still marked [EDIT] are skipped, see automation-placeholder.test.ts).
    await t.admin.update(workflows).set({ steps: sql`replace(${workflows.steps}::text, '[EDIT] ', '')::jsonb` }).where(inArray(workflows.id, f.workflows.map((w) => w.id)));
    await leadChecksOff(t.admin);
    await withAnon(t.admin, (tx) => submitForm(tx, formId, { name: "Neha", phone: "98765 43210", email: "neha@example.com", consent: "yes" }, {}));
    const before = mails.length;
    await runDueWorkflows(run, { transport });
    const sent = mails.slice(before);
    expect(sent.map((m) => m.subject)).toEqual([`You're registered: March class`]);
    const text = String(sent[0]!.text);
    expect(text).toContain("https://chat.whatsapp.com/abc");
    expect(text).toMatch(/Your joining link: https:\/\/crm\.example\.test\/w\/room\/[0-9a-f-]{36}\.[\w-]{22}/);
    const [reg] = await t.admin.select().from(webinarRegistrations).where(eq(webinarRegistrations.webinarId, f.webinar!.id));
    expect(reg!.sessionAt.toISOString()).toBe(f.settings.eventStart);
    const deals = await t.admin.select().from(opportunities).where(eq(opportunities.pipelineId, f.pipeline!.id));
    expect(deals).toEqual([expect.objectContaining({ title: "Neha: March class", stageId: f.assets.stageIds!.registered })]);
    // Waiting until a day before their session; WhatsApp (QR) skipped since it isn't connected.
    const [enr] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, f.workflows[0]!.id));
    expect(Math.abs(enr!.nextRunAt!.getTime() - (Date.parse(f.settings.eventStart) - 86_400_000))).toBeLessThan(10_000);
    const log = (await as((tx) => workflowProgress(tx, f.workflows[0]!.id))).recent.map((r) => r.detail);
    expect(log).toEqual(expect.arrayContaining([expect.stringMatching(/^Register for the webinar: registered for/), expect.stringMatching(/WhatsApp \(QR\) isn't connected/)]));
    // The morning-of reminder waits until 9:00 IST on the day.
    await t.admin.update(workflowEnrollments).set({ nextRunAt: new Date(Date.now() - 1000) }).where(eq(workflowEnrollments.id, enr!.id));
    await runDueWorkflows(run, { transport });
    expect(mails.at(-1)!.subject).toBe("Tomorrow: March class");
    const [enr2] = await t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.id, enr!.id));
    const ist = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(enr2!.nextRunAt!.getTime() + 5000));
    expect(ist).toBe("09:00");
  });

  it("a payment moves the registrant's deal to L1 purchased; buyers outside the funnel get no deal", async () => {
    const id = (await t.admin.execute<{ id: string }>(sql`select id from funnels where name = 'March class'`))[0]!.id;
    const f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    const w5 = f.workflows.find((w) => w.name.includes("W5"))!;
    expect(w5.status).toBe("active");
    const [neha] = await t.admin.execute<{ id: string }>(sql`select id from contacts where email = 'neha@example.com'`);
    // Someone who never registered buys (with "any product" picked).
    const [ravi] = await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Ravi', 'ravi@example.com') returning id`);
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}::uuid, ${neha!.id}::uuid, 'order_paid', null, null), app.enroll_contact(${subAccountId}::uuid, ${ravi!.id}::uuid, 'order_paid', null, null)`);
    await runDueWorkflows(run, { transport });
    const deals = await t.admin.select().from(opportunities).where(eq(opportunities.pipelineId, f.pipeline!.id));
    expect(deals.find((d) => d.contactId === neha!.id)!.stageId).toBe(f.assets.stageIds!.purchased);
    expect(deals.some((d) => d.contactId === ravi!.id)).toBe(false);
  });

  it("picking a product re-points the payment automations, even while published", async () => {
    const id = (await t.admin.execute<{ id: string }>(sql`select id from funnels where name = 'March class'`))[0]!.id;
    const f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    const productId = "00000000-0000-4000-8000-000000000001";
    await as((tx) => saveFunnelSettings(tx, scope(), id, { ...f.settings, offerProductId: productId }));
    const [w5] = await t.admin.select().from(workflows).where(eq(workflows.id, f.workflows.find((w) => w.name.includes("W5"))!.id));
    expect(w5!.trigger).toMatchObject({ type: "order_paid", productId });
  });

  it("unpublishing pauses it", async () => {
    const id = (await t.admin.execute<{ id: string }>(sql`select id from funnels where name = 'March class'`))[0]!.id;
    await as((tx) => unpublishFunnel(tx, subAccountId, id));
    const f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    expect(f.status).toBe("draft");
    expect(f.workflows.every((x) => x.status === "paused")).toBe(true);
    expect(await withAnon(t.admin, (tx) => getPublishedPage(tx, subAccountId, "march-class"))).toBeNull();
  });
});
