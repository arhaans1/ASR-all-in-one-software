import { appointments, contacts, orders, subscriptions, webinarRegistrations, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableSlots,
  bookAppointment,
  captureRequestTracking,
  clickTriggerLink,
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createCalendar,
  createProduct,
  createSubAccount,
  createTriggerLink,
  createWebinar,
  getBusyTimes,
  getCalendar,
  getPublicCalendar,
  joinWebinar,
  joinWebinarByEmail,
  linkClickTracking,
  registerForWebinar,
  saveConversionTracking,
  startCheckout,
  triggerLinkToken,
  updateCalendar,
  updateWebinar,
  verifyRoomToken,
  visitTracking,
  type TrackingValues,
} from "../src";

// T5: webinar registrations, bookings, checkouts and trigger-link clicks keep the visitor's tracking
// and give the contact the same write rules as forms (migration 0167).
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const CHROME = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const T0 = Date.parse("2026-12-01T09:00:00Z");
const DAY = 86_400_000;

/** A browser that keeps the proxy's cookies, visits pages and sends a conversion. */
function browser(ip: string) {
  const jar: Record<string, string> = {};
  const headers = (ua = CHROME) => new Headers({ "x-forwarded-for": ip, "user-agent": ua });
  return {
    jar,
    headers,
    visit(url: string, nowMs: number) {
      for (const c of visitTracking({ url, cookie: (n) => jar[n], host: new URL(url).host, nowMs }).set) jar[c.name] = c.value;
    },
    capture(nowMs: number, body: unknown = {}): TrackingValues {
      return captureRequestTracking({ headers: headers(), cookie: (n) => jar[n], body, nowMs });
    },
  };
}
const fieldsOf = async (email: string) => (await t.admin.select({ cf: contacts.customFields }).from(contacts).where(eq(contacts.email, email)))[0]?.cf as Record<string, string> | undefined;

/** A fake Razorpay: payment links, paid once listed in `paid`. */
function fakeRazorpay() {
  const paid = new Set<string>();
  let n = 0;
  const f = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/payment_links") && init?.method === "POST") {
      const id = `plink_t5_${++n}`;
      return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
    }
    const id = url.match(/payment_links\/(plink_t5_\d+)/)?.[1];
    if (id) return Response.json({ id, status: paid.has(id) ? "paid" : "created", payments: paid.has(id) ? [{ payment_id: `pay_${id}`, status: "captured" }] : null });
    return Response.json({ items: [] });
  }) as unknown as typeof fetch;
  return { paid, f };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("webinar registrations", () => {
  it("keep the visit's tracking on the registration and fill the contact's Tracking details", async () => {
    const id = await as((tx) => createWebinar(tx, { agencyId, subAccountId, userId: owner }, "Free masterclass"));
    const startsAt = new Date(Date.now() + 3 * DAY);
    startsAt.setSeconds(0, 0);
    await as((tx) =>
      updateWebinar(tx, subAccountId, id, { title: "Free masterclass", description: "", kind: "live", status: "published", videoUrl: "https://youtu.be/dQw4w9WgXcQ", joinUrl: "", durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: startsAt.toISOString(), dailyTimes: [], replayHours: 24, tags: [] }),
    );
    const b = browser("203.0.113.61");
    b.visit(`https://lc.example.com/w/${id}?utm_source=fb&utm_campaign=masterclass&utm_ad_id=77&fbclid=Web1`, T0);
    const tracking = b.capture(T0 + 1000, { event_id: "evt-webinar-0001" });
    const token = await server((tx) => registerForWebinar(tx, id, { name: "Riya Sen", email: "riya@example.com", phone: "", sessionAt: startsAt.toISOString() }, "https://app.test", tracking));
    const [reg] = await t.admin.select({ tracking: webinarRegistrations.tracking }).from(webinarRegistrations).where(eq(webinarRegistrations.id, verifyRoomToken(token)!));
    expect(reg!.tracking).toMatchObject({ utm_source: "fb", utm_ad_id: "77", fbc: `fb.1.${T0}.Web1`, ip_address: "203.0.113.61", event_id: "evt-webinar-0001" });
    expect(await fieldsOf("riya@example.com")).toMatchObject({ utm_campaign: "masterclass", first_utm_campaign: "masterclass", fbclid: "Web1", user_agent: CHROME, event_id: "evt-webinar-0001" });
  });
});

describe("the tracked webinar join link (/w/join)", () => {
  it("saves the visit on a registration that has none yet (made by an automation), once, and updates the contact", async () => {
    const id = await as((tx) => createWebinar(tx, { agencyId, subAccountId, userId: owner }, "Join test"));
    const startsAt = new Date(Date.now() + 2 * DAY);
    startsAt.setSeconds(0, 0);
    await as((tx) =>
      updateWebinar(tx, subAccountId, id, { title: "Join test", description: "", kind: "live", status: "published", videoUrl: "https://youtu.be/dQw4w9WgXcQ", joinUrl: "", durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: startsAt.toISOString(), dailyTimes: [], replayHours: 24, tags: [] }),
    );
    // Registered without a visit (as an automation's "Register for webinar" step does).
    const token = await server((tx) => registerForWebinar(tx, id, { name: "Joy Das", email: "joy@example.com", phone: "", sessionAt: startsAt.toISOString() }, "https://app.test", {}));
    const regId = verifyRoomToken(token)!;
    const snap = async () => (await t.admin.select({ tracking: webinarRegistrations.tracking }).from(webinarRegistrations).where(eq(webinarRegistrations.id, regId)))[0]!.tracking;
    expect(await snap()).toEqual({});

    const b = browser("203.0.113.71");
    b.visit(`https://lc.example.com/w/join/${id}?t=${token}&utm_source=wa&utm_campaign=reminder`, T0);
    expect(await server((tx) => joinWebinar(tx, id, token, b.capture(T0 + 500, { event_id: "evt-join-0001" })))).toMatchObject({ state: "early" });
    expect(await snap()).toMatchObject({ utm_source: "wa", utm_campaign: "reminder", ip_address: "203.0.113.71", event_id: "evt-join-0001" });
    expect(await fieldsOf("joy@example.com")).toMatchObject({ utm_source: "wa", first_utm_source: "wa", ip_address: "203.0.113.71" });

    // A second join from another link keeps the first snapshot; the contact's latest touch moves.
    b.visit(`https://lc.example.com/w/join/${id}?t=${token}&utm_source=email`, T0 + DAY);
    await server((tx) => joinWebinar(tx, id, token, b.capture(T0 + DAY + 500)));
    expect(await snap()).toMatchObject({ utm_source: "wa" });
    expect(await fieldsOf("joy@example.com")).toMatchObject({ utm_source: "email", first_utm_source: "wa" });

    // The email step registers and saves the visit too.
    const c = browser("203.0.113.72");
    c.visit(`https://lc.example.com/w/join/${id}?utm_source=ig&fbclid=Join2`, T0);
    const r = await server((tx) => joinWebinarByEmail(tx, id, { email: "mia@example.com", name: "Mia K" }, c.capture(T0 + 500)));
    expect("token" in r).toBe(true);
    const [reg] = await t.admin.select({ tracking: webinarRegistrations.tracking }).from(webinarRegistrations).where(eq(webinarRegistrations.id, verifyRoomToken((r as { token: string }).token)!));
    expect(reg!.tracking).toMatchObject({ utm_source: "ig", fbc: `fb.1.${T0}.Join2` });
    expect(await fieldsOf("mia@example.com")).toMatchObject({ fbclid: "Join2", ip_address: "203.0.113.72" });
  });
});

describe("bookings", () => {
  it("keep the tracking on the appointment; a later booking from another ad updates the latest touch, not the first", async () => {
    const calendarId = await as((tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Consultation"));
    const cal = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
    const allDay = { start: "00:00", end: "23:45" };
    await as((tx) =>
      updateCalendar(tx, subAccountId, calendarId, { ...cal, minNoticeMinutes: 0, bufferMinutes: 0, slotIntervalMinutes: 15, weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] } }),
    );
    const pub = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const busy = await visitor((tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 10 * DAY)));
    const open = [...availableSlots(pub, busy).values()].flat();
    // As the booking route does: book (visitor), then save the tracking (server).
    const book = async (at: Date, tracking: TrackingValues) => {
      const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: at.toISOString(), name: "Meera Rao", email: "meera@example.com", phone: "", notes: "" }));
      await server((tx) => saveConversionTracking(tx, "appointment", appointmentId, tracking));
      return appointmentId;
    };
    const b = browser("203.0.113.62");
    b.visit(`https://lc.example.com/book/${calendarId}?utm_source=fb&utm_campaign=ivf&utm_term=clinic`, T0);
    const first = await book(open[2]!, b.capture(T0 + 1000));
    b.visit(`https://lc.example.com/book/${calendarId}?utm_source=google&utm_campaign=brand&gclid=Cj0x`, T0 + 2 * DAY);
    const second = await book(open[40]!, b.capture(T0 + 2 * DAY + 1000));

    const rows = await t.admin.select({ id: appointments.id, tracking: appointments.tracking }).from(appointments).where(eq(appointments.calendarId, calendarId));
    expect(rows.find((r) => r.id === first)!.tracking).toMatchObject({ utm_source: "fb", utm_term: "clinic" });
    expect(rows.find((r) => r.id === second)!.tracking).toMatchObject({ utm_source: "google", gclid: "Cj0x", first_utm_source: "fb" });
    const cf = (await fieldsOf("meera@example.com"))!;
    expect(cf).toMatchObject({ utm_source: "google", utm_campaign: "brand", gclid: "Cj0x", first_utm_source: "fb", first_utm_campaign: "ivf", first_utm_term: "clinic", ip_address: "203.0.113.62" });
    expect(cf.utm_term).toBeUndefined(); // the touch is replaced as a whole

    // The snapshot is written once: saving again doesn't change the appointment.
    await server((tx) => saveConversionTracking(tx, "appointment", first, { utm_source: "changed" }));
    expect((await t.admin.select({ tracking: appointments.tracking }).from(appointments).where(eq(appointments.id, first)))[0]!.tracking.utm_source).toBe("fb");
  });
});

describe("checkouts", () => {
  it("one-time orders keep the tracking; the buyer's contact gets it when the payment is confirmed", async () => {
    await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1" }, async () => {}));
    const productId = await as((tx) =>
      createProduct(tx, { agencyId, subAccountId }, { name: "IVF guide", description: null, price: 499, currency: "INR", provider: "razorpay", tags: [], successMessage: null, redirectUrl: null }),
    );
    const rzp = fakeRazorpay();
    const b = browser("2401:4900:1c1a::9");
    b.visit(`https://lc.example.com/pay/${productId}?utm_source=ig&utm_campaign=guide&fbclid=Pay1`, T0);
    const tracking = b.capture(T0 + 1000);
    const { orderId } = await server((tx) => startCheckout(tx, productId, { name: "Asha Iyer", email: "asha@buyer.test", phone: "", tracking }, "https://app.test", rzp.f));
    const [o] = await t.admin.select({ tracking: orders.tracking, contactId: orders.contactId, providerRef: orders.providerRef }).from(orders).where(eq(orders.id, orderId));
    expect(o!.tracking).toMatchObject({ utm_source: "ig", fbc: `fb.1.${T0}.Pay1`, ip_address: "2401:4900:1c1a::9" });
    expect(o!.contactId).toBeNull();
    expect(await fieldsOf("asha@buyer.test")).toBeUndefined(); // not a contact until they pay

    rzp.paid.add(o!.providerRef);
    expect(await server((tx) => confirmOrder(tx, orderId, rzp.f))).toMatchObject({ status: "paid" });
    expect(await fieldsOf("asha@buyer.test")).toMatchObject({ utm_source: "ig", first_utm_campaign: "guide", fbc: `fb.1.${T0}.Pay1`, ip_address: "2401:4900:1c1a::9", user_agent: CHROME });
  });

  it("subscriptions: the contact gets the checkout's tracking once the first charge links one", async () => {
    const id = randomUUID();
    await t.admin.insert(subscriptions).values({ id, agencyId, subAccountId, productName: "Membership", provider: "razorpay", providerRef: `sub_${id.slice(0, 8)}`, billing: "subscription", amount: 99900, currency: "INR", interval: "month", intervalCount: 1 });
    await server((tx) => saveConversionTracking(tx, "subscription", id, { utm_source: "fb", utm_campaign: "members", event_id: "evt-sub-000001" }));
    expect((await t.admin.select({ tracking: subscriptions.tracking }).from(subscriptions).where(eq(subscriptions.id, id)))[0]!.tracking).toEqual({ utm_source: "fb", utm_campaign: "members", event_id: "evt-sub-000001" });
    const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Dev", email: "dev@buyer.test" }).returning({ id: contacts.id });
    await t.admin.update(subscriptions).set({ contactId: c!.id }).where(eq(subscriptions.id, id));
    expect(await fieldsOf("dev@buyer.test")).toEqual({ utm_source: "fb", utm_campaign: "members", event_id: "evt-sub-000001" });
  });
});

describe("trigger-link clicks", () => {
  it("count as a touch for the contact (the destination's UTMs), skip link scanners, and stay in the link's account", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const link = await as((tx) => createTriggerLink(tx, scope, { name: "Book now", destinationUrl: "https://lc.example.com/book?utm_source=email&utm_campaign=reminder" }));
    // (Tracking fields are read-only for people, so this contact's earlier ad visit is set up directly.)
    const [{ id: c }] = (await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Kavya", email: "kavya@example.com", customFields: { utm_source: "fb", first_utm_source: "fb" } }).returning({ id: contacts.id })) as [{ id: string }];
    const b = browser("203.0.113.64");
    const click = (ua = CHROME) =>
      server((tx) => clickTriggerLink(tx, triggerLinkToken(link.id, c), (destination) => linkClickTracking({ headers: b.headers(ua), cookie: (n) => b.jar[n], destination, nowMs: T0 })));

    // Outlook / WhatsApp previews open links too: those clicks don't change attribution.
    expect(await click("Mozilla/5.0 (compatible; WhatsApp/2.23)")).toBe("https://lc.example.com/book?utm_source=email&utm_campaign=reminder");
    expect(await fieldsOf("kavya@example.com")).toEqual({ utm_source: "fb", first_utm_source: "fb" });

    expect(await click()).toBe("https://lc.example.com/book?utm_source=email&utm_campaign=reminder");
    const cf = (await fieldsOf("kavya@example.com"))!;
    expect(cf).toMatchObject({ utm_source: "email", utm_campaign: "reminder", first_utm_source: "fb", ip_address: "203.0.113.64", event_source_url: "https://lc.example.com/book?utm_source=email&utm_campaign=reminder" });
    // No cookies in this browser: no made-up visitor id or Meta browser id is saved.
    expect(cf.visitor_id).toBeUndefined();
    expect(cf.fbp).toBeUndefined();

    // A contact in another client account isn't touched through this link.
    const [other] = await t.admin.insert(contacts).values({ agencyId, subAccountId: otherSub, firstName: "Out", email: "out@example.com" }).returning({ id: contacts.id });
    await server((tx) => saveConversionTracking(tx, "trigger_link", link.id, { utm_source: "x" }, other!.id));
    expect(await fieldsOf("out@example.com")).toEqual({});
  });

  it("linkClickTracking uses the browser's own cookies when it has them", () => {
    const b = browser("203.0.113.65");
    b.visit("https://lc.example.com/p/x/offer?utm_source=fb&fbclid=Own1", T0);
    const v = linkClickTracking({ headers: b.headers(), cookie: (n) => b.jar[n], destination: "https://lc.example.com/book", nowMs: T0 + DAY });
    expect(v).toMatchObject({ utm_source: "fb", fbclid: "Own1", fbc: `fb.1.${T0}.Own1`, visitor_id: b.jar._asr_vid, fbp: b.jar._fbp, event_source_url: "https://lc.example.com/book" });
  });
});

describe("the trusted function", () => {
  it("is only for the server, refuses unknown kinds and oversized payloads", async () => {
    const q = sql`select app.save_conversion_tracking('order', gen_random_uuid(), '{"utm_source":"x"}'::jsonb)`;
    await expect(visitor((tx) => tx.execute(q))).rejects.toThrow();
    await expect(as((tx) => tx.execute(q))).rejects.toThrow();
    await expect(server((tx) => tx.execute(sql`select app.save_conversion_tracking('contact', gen_random_uuid(), '{"utm_source":"x"}'::jsonb)`))).rejects.toThrow();
    await expect(server((tx) => tx.execute(sql`select app.save_conversion_tracking('order', gen_random_uuid(), ${JSON.stringify({ utm_source: "x".repeat(25_000) })}::jsonb)`))).rejects.toThrow();
  });
});
