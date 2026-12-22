import { withAnon, withService, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  BOOKING_SCRIPT,
  bookingAnswersByName,
  bookingFormSnippet,
  checkTimeZone,
  contactLinkPerson,
  contactLinkToken,
  nextStepMeta,
  createAgency,
  createFormFromSpec,
  createSubAccount,
  questionInputName,
  slotDays,
  submitHeadlessForm,
  updateFormFromSpec,
  usesBookingScript,
  verifyContactLinkToken,
  withContactLink,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const SUB = "11111111-2222-4333-8444-555555555555";
const CONTACT = "22222222-2222-4333-8444-555555555555";

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.APP_URL = "https://crm.example.test";
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Grow Co" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("contact links", () => {
  it("sign the account and contact, and turn away anything changed or expired", () => {
    const now = Date.UTC(2026, 11, 13);
    const token = contactLinkToken(CONTACT, SUB, now);
    expect(token.startsWith(`${SUB}.${CONTACT}.`)).toBe(true);
    expect(verifyContactLinkToken(token, now)).toEqual({ subAccountId: SUB, contactId: CONTACT });
    expect(verifyContactLinkToken(token.replace(CONTACT, "33333333-2222-4333-8444-555555555555"), now)).toBeNull();
    expect(verifyContactLinkToken(token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"), now)).toBeNull();
    expect(verifyContactLinkToken(token, now + 31 * 86_400_000)).toBeNull();
    expect(verifyContactLinkToken(undefined)).toBeNull();
    expect(verifyContactLinkToken("x".repeat(200))).toBeNull();
  });

  it("are added to this account's pages only", async () => {
    await anon(async (tx) => {
      expect(await withContactLink(tx, "/thanks?x=1#top", CONTACT, SUB)).toMatch(new RegExp(`^/thanks\\?x=1&asr_c=${SUB}\\.${CONTACT}\\.[^#]+#top$`));
      expect(await withContactLink(tx, "https://crm.example.test/p/abc/thanks", CONTACT, SUB)).toContain("asr_c=");
      expect(await withContactLink(tx, "https://wa.me/919999999999", CONTACT, SUB)).toBe("https://wa.me/919999999999");
      expect(await withContactLink(tx, "//evil.example/x", CONTACT, SUB)).toBe("//evil.example/x");
      expect(await withContactLink(tx, "https://crm.example.test/x", null, SUB)).toBe("https://crm.example.test/x");
    });
  });

  it("ride on a form's redirect to the next page, and name the contact there", async () => {
    const form = await as((tx) => createFormFromSpec(tx, { agencyId, subAccountId, userId: owner }, { name: "Optin", fields: [{ kind: "first_name", label: "First name" }, { kind: "email", label: "Email", required: true }] }));
    await as((tx) => updateFormFromSpec(tx, subAccountId, form.id, { settings: { redirectUrl: "https://crm.example.test/p/x/thank-you", validateLeads: false } }));
    // Off by default: the redirect stays exactly as set.
    const plain = await anon((tx) => submitHeadlessForm(tx, form.id, { first_name: "Asha", email: "asha@example.com" }, {}));
    expect(plain.redirectUrl).toBe("https://crm.example.test/p/x/thank-you");
    await as((tx) => updateFormFromSpec(tx, subAccountId, form.id, { settings: { contactLink: true } }));
    const res = await anon((tx) => submitHeadlessForm(tx, form.id, { first_name: "Asha", email: "asha@example.com" }, {}));
    const url = new URL(res.redirectUrl!);
    const link = verifyContactLinkToken(url.searchParams.get("asr_c"));
    expect(link).toEqual({ subAccountId, contactId: res.contactId });
    const person = await withService(t.admin, (tx) => contactLinkPerson(tx, link!.contactId, link!.subAccountId));
    expect(person).toMatchObject({ firstName: "Asha", email: "asha@example.com" });
    // Another account's id finds nothing.
    expect(await withService(t.admin, (tx) => contactLinkPerson(tx, link!.contactId, SUB))).toBeNull();
    // Visitors can't call it themselves.
    await expect(anon((tx) => contactLinkPerson(tx, link!.contactId, subAccountId))).rejects.toThrow();
  });
});

describe("booking from your own design", () => {
  const cal = {
    kind: "single" as const,
    timezone: "Asia/Kolkata",
    weeklyHours: { mon: [{ start: "10:00", end: "11:00" }], tue: [{ start: "10:00", end: "11:00" }] },
    dateHours: {},
    blockedDates: [],
    durationMinutes: 30,
    slotIntervalMinutes: 30,
    bufferMinutes: 0,
    minNoticeMinutes: 0,
    maxDaysAhead: 7,
    seatsPerSlot: 1,
    busy: [["2026-12-14T04:30:00.000Z", "2026-12-14T05:00:00.000Z"]] as [string, string][],
    team: [],
  };

  it("lists the open times by the visitor's dates", () => {
    // Sunday 13 Dec 2026, 09:00 in India: Monday 10:00 is booked, 10:30 is open; Tuesday both.
    const now = new Date("2026-12-13T03:30:00.000Z");
    expect(slotDays(cal as never, "Asia/Kolkata", { now })).toEqual([
      { date: "2026-12-14", times: ["2026-12-14T05:00:00.000Z"] },
      { date: "2026-12-15", times: ["2026-12-15T04:30:00.000Z", "2026-12-15T05:00:00.000Z"] },
    ]);
    // In Los Angeles those times fall on the evening before.
    expect(slotDays(cal as never, "America/Los_Angeles", { now }).map((d) => d.date)).toEqual(["2026-12-13", "2026-12-14"]);
    expect(slotDays(cal as never, "Asia/Kolkata", { now, days: 1 })).toHaveLength(1);
    expect(checkTimeZone("Asia/Kolkata")).toBe("Asia/Kolkata");
    expect(checkTimeZone("Mars/Base")).toBeNull();
  });

  it("reads answers by question id or label, and writes a starting form", () => {
    const qs = [
      { id: "q1", label: "What's your budget?", kind: "choice" as const, required: true, options: ["Under 1L", "1L+"] },
      { id: "q2", label: "Anything else", kind: "long" as const, required: false, options: [] },
    ];
    expect(questionInputName(qs[0]!)).toBe("whats_your_budget");
    expect(bookingAnswersByName(qs, { whats_your_budget: "1L+", q2: "Call after 5", other: "x" })).toEqual({ q1: "1L+", q2: "Call after 5" });
    const html = bookingFormSnippet({ id: "cal-1", bookingQuestions: qs }, "https://crm.example.test");
    expect(html).toContain('<form data-asr-booking="cal-1">');
    expect(html).toContain('<script src="https://crm.example.test/booking.js" defer></script>');
    expect(html).toContain('<select name="whats_your_budget" required>');
    expect(html).toContain('<textarea name="anything_else">');
    expect(html).not.toContain("duration_minutes");
    // Lengths to choose from: a select of the lengths, the calendar's own chosen first.
    const lengths = bookingFormSnippet({ id: "cal-1", bookingQuestions: [], durationMinutes: 60, durationOptions: [90, 30] }, "https://crm.example.test");
    expect(lengths).toContain('<select name="duration_minutes"><option value="30">30 min</option><option value="60" selected>60 min</option><option value="90">90 min</option></select>');
    expect(BOOKING_SCRIPT).toContain("&duration=");
  });

  it("ships a script that parses and is added only where it's used", () => {
    expect(() => new Function(BOOKING_SCRIPT)).not.toThrow();
    expect(usesBookingScript('<form data-asr-booking="x">')).toBe(true);
    expect(usesBookingScript('<h1>Hi <span data-asr-contact="first_name">there</span></h1>')).toBe(true);
    expect(usesBookingScript('<script src="https://crm.example.test/booking.js"></script><form data-asr-booking="x">')).toBe(false);
    expect(usesBookingScript("<h1>Hi</h1>")).toBe(false);
  });
});

describe("nextStepMeta (a funnel step's booking forms go on to its next step)", () => {
  it("carries an app or relative address, escaped, and nothing else", () => {
    expect(nextStepMeta("https://crm.example.test/p/s1/thanks?a=1&b=2")).toBe('<meta name="asr-next-step" content="https://crm.example.test/p/s1/thanks?a=1&amp;b=2">');
    expect(nextStepMeta('/p/s1/x"><script>')).toBe('<meta name="asr-next-step" content="/p/s1/x&quot;&gt;&lt;script&gt;">');
    for (const bad of [null, undefined, "", "javascript:alert(1)", "//evil.example.com/x", "data:text/html,x"]) expect(nextStepMeta(bad)).toBe("");
  });

  it("booking.js uses it only when the form has no data-asr-redirect", () => {
    expect(BOOKING_SCRIPT).toContain(`var next=f.getAttribute('data-asr-redirect');if(!next){var ns=d.querySelector('meta[name="asr-next-step"]')`);
  });

  it("marks one of the account's own pages, which gets the contact link on the account's other address too", () => {
    expect(nextStepMeta("https://lp.example-coach.test/booked", true)).toBe('<meta name="asr-next-step" content="https://lp.example-coach.test/booked" data-asr-own>');
    expect(nextStepMeta("https://pay.example.com/o", false)).toBe('<meta name="asr-next-step" content="https://pay.example.com/o">');
    // booking.js's step after a booking in a frame (onward), run on its own.
    const src = /function onward\(next,m,own\)\{[\s\S]*?return u\.href\}/.exec(BOOKING_SCRIPT)![0];
    // (A and L: the frame on the isolated pages host and the page's own address, docs/FUNNELS.md "The pages host".)
    const onward = (href: string, tok: string, next: string, own: boolean, frame: { url: string; out(h: string): string } | null = null) =>
      new Function("location", "tok", "A", "L", `${src}; return onward;`)(new URL(href), tok, frame, new URL(frame?.url ?? href))(next, { start: "", end: "" }, own) as string;
    const app = "https://crm.example.test/p/s1/book";
    // On the app's address, a next step on the account's domain: there, with the contact link when it's the account's page.
    expect(onward(app, "tok1", "https://lp.example-coach.test/booked", true)).toBe("https://lp.example-coach.test/booked?asr_c=tok1");
    expect(onward(app, "tok1", "https://pay.example.com/o", false)).toBe("https://pay.example.com/o");
    expect(onward(app, "tok1", "http://lp.example-coach.test/booked", true)).toBe("http://lp.example-coach.test/booked");
    // On the domain: the same page, and an app address moved onto the domain.
    expect(onward("https://lp.example-coach.test/book", "tok1", "https://lp.example-coach.test/booked", true)).toBe("https://lp.example-coach.test/booked?asr_c=tok1");
    expect(onward("https://lp.example-coach.test/book", "", "https://crm.example.test/p/00000000-0000-4000-8000-000000000001/booked", true)).toBe("https://lp.example-coach.test/booked");
    // On the pages host: a page of the app keeps its app address, and still knows the visitor.
    const frame = { url: app, out: (h: string) => new URL(h, "https://crm.example.test/p/s1/").href };
    const booked = "https://crm.example.test/p/00000000-0000-4000-8000-000000000001/booked";
    expect(onward("https://pages.cdn.test/site/s1/book", "tok1", booked, true, frame)).toBe(`${booked}?asr_c=tok1`);
    expect(onward("https://pages.cdn.test/site/s1/book", "tok1", "https://pay.example.com/o", false, frame)).toBe("https://pay.example.com/o");
  });
});
