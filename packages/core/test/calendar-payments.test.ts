import { withAnon, withService, withUser, type UserTx } from "@asr/db";
import { appointments, contactNotes, products } from "@asr/db/schema";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  bookAppointment,
  bookingPrice,
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createCalendar,
  createProduct,
  createSubAccount,
  getCalendar,
  orderBooking,
  runBookingHolds,
  startBookingCheckout,
  startBookingPayment,
  syncPaidBooking,
  updateCalendar,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
let productId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const allDay = { start: "00:00", end: "23:59" };

let seq = 0;
/** A fake Razorpay: payment links that are paid when asked. */
const fakeRzp = (async (url: string) => {
  if (url.endsWith("/v1/payment_links")) return Response.json({ id: `plink_c${++seq}`, short_url: `https://rzp.io/i/c${seq}` });
  const link = url.match(/payment_links\/(plink_\w+)$/)?.[1];
  if (link) return Response.json({ id: link, status: "paid", payments: [{ payment_id: `pay_${link}`, status: "captured" }] });
  return Response.json({});
}) as unknown as typeof fetch;
const downRzp = (async () => new Response("unavailable", { status: 503 })) as unknown as typeof fetch;

const slot = (hoursAhead: number) => {
  const d = new Date(Date.now() + 2 * 86_400_000 + hoursAhead * 3_600_000);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
};
const hold = async (startsAt: string, email = "neha@buyer.test") =>
  ({ id: (await visitor((tx) => bookAppointment(tx, calendarId, { startsAt, name: "Neha Shah", email, phone: "", notes: "" }))).appointmentId });
const status = async (id: string) => (await t.admin.select({ s: appointments.status }).from(appointments).where(eq(appointments.id, id)))[0]!.s;
const checkout = (appointmentId: string, f: typeof fetch) =>
  startBookingCheckout(service, { appointmentId, productId, customer: { name: "Neha Shah", email: "neha@buyer.test", phone: "" }, origin: "https://app.test", cancelUrl: `https://app.test/book/${calendarId}` }, f);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach Neel" }));
  await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec" }, async () => {}));
  productId = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { name: "Strategy call", price: 999, description: null, tags: [], successMessage: null, redirectUrl: null, currency: "INR", provider: "razorpay" }));
  calendarId = await as((tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Strategy call"));
  const cal = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
  const week = { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] };
  await as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, timezone: "UTC", minNoticeMinutes: 0, bufferMinutes: 0, weeklyHours: week, productId }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("paid bookings", () => {
  it("only an active one-time product can be picked, and the price shows on the booking page", async () => {
    const cal = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
    expect(cal.productId).toBe(productId);
    expect(await service((tx) => bookingPrice(tx, calendarId))).toEqual({ productId, amount: 99900, currency: "INR" });
    const old = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { name: "Old offer", price: 10, description: null, tags: [], successMessage: null, redirectUrl: null, currency: "INR", provider: "razorpay" }));
    await t.admin.update(products).set({ status: "archived" }).where(eq(products.id, old));
    await expect(as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, productId: old }))).rejects.toThrow("Pick an active product");
    // Leaving productId out keeps it.
    const { productId: _drop, ...rest } = cal;
    await as((tx) => updateCalendar(tx, subAccountId, calendarId, rest));
    expect((await as((tx) => getCalendar(tx, subAccountId, calendarId)))!.productId).toBe(productId);
  });

  it("the visitor's time is held, they pay, and the payment confirms the booking", async () => {
    const { id } = await hold(slot(1));
    expect(await status(id)).toBe("pending_payment");
    const url = await checkout(id, fakeRzp);
    expect(url).toMatch(/^https:\/\/rzp\.io\/i\/c\d+$/);
    const [row] = await t.admin.select().from(appointments).where(eq(appointments.id, id));
    expect(row!.orderId).toBeTruthy();
    expect(await service((tx) => orderBooking(tx, row!.orderId!))).toBeNull(); // not paid yet

    await service((tx) => confirmOrder(tx, row!.orderId!, fakeRzp));
    expect(await status(id)).toBe("booked");
    expect(await service((tx) => syncPaidBooking(tx, row!.orderId!, fakeRzp))).toBe(id); // no calendar connected: nothing to push
    const notes = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, row!.contactId!));
    expect(notes.some((n) => n.body.includes("booking confirmed"))).toBe(true);
  });

  it("a page that can open Razorpay's window gets its order; no window (order refused): the payment page", async () => {
    const pay = async (at: string, f: typeof fetch) =>
      startBookingPayment(service, { appointmentId: (await hold(at, `pop${Date.parse(at)}@buyer.test`)).id, productId, customer: { name: "Neha Shah", email: "neha@buyer.test", phone: "+919876543210" }, origin: "https://app.test", cancelUrl: `https://app.test/book/${calendarId}`, popup: true }, f);
    const withOrders = (async (url: string, init?: RequestInit) => (url.endsWith("/v1/orders") ? Response.json({ id: "order_book1", status: "created" }) : fakeRzp(url, init))) as unknown as typeof fetch;
    const r = await pay(slot(10), withOrders);
    expect(r).toMatchObject({ url: `https://app.test/api/pay/fallback/${r.orderId}`, popup: { gateway: "razorpay", options: { order_id: "order_book1", amount: 99900, name: "Coach Neel", prefill: { contact: "+919876543210" } } } });
    const noOrders = (async (url: string, init?: RequestInit) => (url.endsWith("/v1/orders") ? Response.json({ error: { description: "Not allowed" } }, { status: 400 }) : fakeRzp(url, init))) as unknown as typeof fetch;
    expect(await pay(slot(12), noOrders)).toMatchObject({ popup: null, url: expect.stringMatching(/^https:\/\/rzp\.io\/i\//) });
  });

  it("a held time can't be booked by someone else; a checkout that can't start frees it straight away", async () => {
    const at = slot(3);
    const { id } = await hold(at);
    await expect(hold(at, "someone@else.test")).rejects.toThrow();
    await expect(checkout(id, downRzp)).rejects.toThrow();
    expect(await status(id)).toBe("cancelled");
    const again = await hold(at, "someone@else.test");
    expect(await status(again.id)).toBe("pending_payment");
  });

  it("holds not paid within 30 minutes are given back by the tick", async () => {
    const at = slot(5);
    const { id } = await hold(at);
    expect(await runBookingHolds(service)).toBe(0);
    await t.admin.update(appointments).set({ createdAt: new Date(Date.now() - 31 * 60_000) }).where(eq(appointments.id, id));
    expect(await runBookingHolds(service)).toBeGreaterThanOrEqual(1);
    expect(await status(id)).toBe("cancelled");
    await hold(at, "late@buyer.test"); // free again
  });

  it("bookings are refused when payment isn't working, rather than booked free", async () => {
    await t.admin.update(products).set({ status: "archived" }).where(eq(products.id, productId));
    await expect(hold(slot(8))).rejects.toThrow("Online payment for this calendar isn't working");
    expect(await service((tx) => bookingPrice(tx, calendarId))).toBeNull();
  });
});
