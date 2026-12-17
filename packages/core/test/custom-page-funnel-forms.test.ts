import { forms, withAnon, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addFunnelStep, blankSection, createAgency, createHtmlPage, createSubAccount, formSkipsBooking, getForm, getFunnel, getPublishedPage, instantiateFunnelTemplate, pageShowsCalendar, publishFunnel, submitHeadlessForm, syncFunnelFormRedirects } from "../src";

process.env.APP_URL = "https://crm.example.test";
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Grow Co" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("forms on custom pages in a funnel", () => {
  it("go on to the funnel's next step with the contact link, unless someone chose another page", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const { id: funnelId } = await as((tx) => instantiateFunnelTemplate(tx, scope, { type: "blank", name: "Apply funnel" }));
    const apply = await as((tx) =>
      createHtmlPage(tx, scope, { title: "Apply", slug: "apply", html: '<form data-asr-form="auto" data-asr-form-name="Application"><input name="name"><input name="email" type="email" required><button>Apply</button></form>' }),
    );
    const formId = apply.forms[0]!.formId!;
    const book = await as((tx) => createHtmlPage(tx, scope, { title: "Book a call", slug: "book-call", html: "<h1>Pick a time</h1>" }));
    const first = await as((tx) => addFunnelStep(tx, scope, funnelId, { kind: "existing_page", pageId: apply.id, name: "Apply", afterStepId: null }));
    await as((tx) => addFunnelStep(tx, scope, funnelId, { kind: "existing_page", pageId: book.id, name: "Book", afterStepId: first.id }));
    const steps = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!.steps;
    expect(steps.findIndex((s) => s.pageId === book.id)).toBe(steps.findIndex((s) => s.pageId === apply.id) + 1);

    const next = `https://crm.example.test/p/${subAccountId}/book-call`;
    expect((await as((tx) => getForm(tx, subAccountId, formId)))!.settings.redirectUrl).toBe(next);

    const mx = { resolveMx: async () => [{ exchange: "mx.example.com", priority: 10 }] };
    const res = await anon((tx) => submitHeadlessForm(tx, formId, { name: "Kavya Rao", email: "kavya@example.com" }, {}, mx));
    expect(res.redirectUrl).toMatch(new RegExp(`^${next}\\?asr_c=`));

    // A page someone chose stays.
    await t.admin.update(forms).set({ settings: sql`${forms.settings} || '{"redirectUrl":"https://other.example/thanks"}'::jsonb` }).where(eq(forms.id, formId));
    await as((tx) => syncFunnelFormRedirects(tx, subAccountId, funnelId));
    expect((await as((tx) => getForm(tx, subAccountId, formId)))!.settings.redirectUrl).toBe("https://other.example/thanks");
  });

  it("on a booking step, stay on the page: the calendar goes on to the next step once they've booked", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const { id: funnelId } = await as((tx) => instantiateFunnelTemplate(tx, scope, { type: "blank", name: "Booking funnel" }));
    const calendar = "031e77e3-854f-4519-a5af-2d7933605bca";
    // The live test's page: a details form, then the calendar's booking page in a frame.
    const html = `<form data-asr-form="auto" data-asr-form-name="Booking details"><input name="name"><input name="email" type="email" required><button>Save My Details</button></form><iframe src="https://crm.example.test/book/${calendar}?embed=1"></iframe>`;
    const book = await as((tx) => createHtmlPage(tx, scope, { title: "Booking", slug: "booking", html }));
    const formId = book.forms[0]!.formId!;
    const thanks = await as((tx) => createHtmlPage(tx, scope, { title: "Booked", slug: "booking-thank-you", html: "<h1>Your call is confirmed</h1>" }));
    const first = await as((tx) => addFunnelStep(tx, scope, funnelId, { kind: "existing_page", pageId: book.id, name: "Booking", afterStepId: null }));
    await as((tx) => addFunnelStep(tx, scope, funnelId, { kind: "existing_page", pageId: thanks.id, name: "Thank you", afterStepId: first.id }));
    await as((tx) => publishFunnel(tx, subAccountId, funnelId, { allowPlaceholders: true }));

    // The funnel doesn't point the form at the next step: it shows its thank-you message.
    expect((await as((tx) => getForm(tx, subAccountId, formId)))!.settings.redirectUrl ?? null).toBeNull();
    // The calendar (booking.js takes over from the frame) goes to the thank-you page.
    const thankYou = `https://crm.example.test/p/${subAccountId}/booking-thank-you`;
    expect((await anon((tx) => getPublishedPage(tx, subAccountId, "booking")))!.afterBooking).toBe(thankYou);

    // A form someone pointed at that step anyway (the live test's form): it stays on the page when sent from there.
    const from = `https://crm.example.test/p/${subAccountId}/booking?tier=Starter`;
    expect(await anon((tx) => formSkipsBooking(tx, from, `${thankYou}?asr_c=abc`))).toBe(true);
    // On the app's address an HTML page runs in its sandboxed /site frame, which is the address the form reports.
    expect(await anon((tx) => formSkipsBooking(tx, `https://crm.example.test/site/${subAccountId}/booking?tier=Starter`, thankYou))).toBe(true);
    // Elsewhere it still goes where it was told.
    expect(await anon((tx) => formSkipsBooking(tx, from, "https://other.example/thanks"))).toBe(false);
    expect(await anon((tx) => formSkipsBooking(tx, `https://crm.example.test/p/${subAccountId}/booking-thank-you`, thankYou))).toBe(false);
    expect(await anon((tx) => formSkipsBooking(tx, "not a link", thankYou))).toBe(false);

    // On the account's own domain, with the redirect on that domain.
    await t.admin.execute(sql`insert into domains (agency_id, sub_account_id, hostname, status) values (${agencyId}, ${subAccountId}, 'book.growco.test', 'active')`);
    expect(await anon((tx) => formSkipsBooking(tx, "https://book.growco.test/booking?tier=Starter", "https://book.growco.test/booking-thank-you"))).toBe(true);
    expect(await anon((tx) => formSkipsBooking(tx, "https://book.growco.test/booking", "https://book.growco.test/other-page"))).toBe(false);
    expect(await anon((tx) => formSkipsBooking(tx, "https://unknown.example/booking", "https://unknown.example/booking-thank-you"))).toBe(false);

    // The calendar now goes on to the thank-you page on that domain, also from the app's address; a form there that was
    // pointed at the step (on either address) still stays on the booking page.
    const onDomain = "https://book.growco.test/booking-thank-you";
    expect((await anon((tx) => getPublishedPage(tx, subAccountId, "booking")))!.afterBooking).toBe(onDomain);
    expect(await anon((tx) => formSkipsBooking(tx, from, thankYou))).toBe(true);
    expect(await anon((tx) => formSkipsBooking(tx, from, `${onDomain}?asr_c=abc`))).toBe(true);
    expect(await anon((tx) => formSkipsBooking(tx, "https://book.growco.test/booking", thankYou))).toBe(true);
    expect(await anon((tx) => formSkipsBooking(tx, from, "https://book.growco.test/other-page"))).toBe(false);
    expect(await anon((tx) => formSkipsBooking(tx, from, "https://unknown.example/booking-thank-you"))).toBe(false);

    // Sent from the booking page, the form's redirect to that step is dropped (the calendar goes on once booked);
    // sent from anywhere else it still goes there.
    await t.admin.update(forms).set({ settings: sql`${forms.settings} || ${JSON.stringify({ redirectUrl: thankYou })}::jsonb` }).where(eq(forms.id, formId));
    const mx = { resolveMx: async () => [{ exchange: "mx.example.com", priority: 10 }] };
    const stay = await anon((tx) => submitHeadlessForm(tx, formId, { name: "Asha Iyer", email: "asha@example.com" }, { page: from }, mx));
    expect(stay.redirectUrl).toBeNull();
    const elsewhere = await anon((tx) => submitHeadlessForm(tx, formId, { name: "Asha Iyer", email: "asha@example.com" }, { page: "https://other.example/landing" }, mx));
    expect(elsewhere.redirectUrl).toMatch(new RegExp(`^${thankYou}`));

    // Re-wiring the funnel clears a redirect to one of its own pages on a booking step.
    await as((tx) => syncFunnelFormRedirects(tx, subAccountId, funnelId));
    expect((await as((tx) => getForm(tx, subAccountId, formId)))!.settings.redirectUrl ?? null).toBeNull();
  });
});

describe("pageShowsCalendar", () => {
  it("counts booking sections, booking forms and booking pages in a frame, not pop-ups", () => {
    const id = "031e77e3-854f-4519-a5af-2d7933605bca";
    expect(pageShowsCalendar({ html: `<iframe title="Book" src="https://crm.example.test/book/${id}?embed=1"></iframe>` })).toBe(true);
    expect(pageShowsCalendar({ html: `<form data-asr-booking="${id}"><div data-asr-slots></div></form>` })).toBe(true);
    expect(pageShowsCalendar({ html: `<a href="https://crm.example.test/book/${id}">Book</a><iframe src="https://www.youtube.com/embed/x"></iframe>` })).toBe(false);
    const booking = { ...blankSection("booking"), id: "s1" };
    expect(pageShowsCalendar({ sections: [{ ...booking, calendarId: id }] })).toBe(true);
    expect(pageShowsCalendar({ sections: [{ ...booking, calendarId: null }] })).toBe(false);
    expect(pageShowsCalendar(null)).toBe(false);
  });
});
