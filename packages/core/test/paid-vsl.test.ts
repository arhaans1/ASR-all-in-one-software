import { appointments, calendars, contactNotes, contacts, formSubmissions, orders, pages, paymentAccounts, products, vslWatchProgress, withService, withUser, workflowEnrollments, workflowEvents, workflows, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCalendar,
  createSubAccount,
  deleteFunnelWithParts,
  followupSteps,
  formatWatchDelay,
  funnelGateway,
  funnelGatewayWarning,
  getFunnel,
  instantiateFunnelTemplate,
  openVslWatch,
  paidVslLeads,
  paidVslOverview,
  paidVslPayments,
  paidVslWatchProgress,
  parseWatchDelay,
  priceAmount,
  publishFunnel,
  recordVslWatch,
  runDueWorkflows,
  setPaidVslFollowup,
  thankYouRef,
  unpublishFunnel,
  updatePaidVsl,
  verifyVslWatchToken,
  vslWatchLink,
  vslWatchPreview,
  vslWatchToken,
  watchDelayInput,
} from "../src";

// Paid VSL call booking end to end against a real database: what the template makes, the admin functions the MCP tools
// use (overview, update, follow-up, leads, payments, watch progress, delete) and the locked video's access and beats.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let funnelId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const step = async (key: string) => (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!.steps.find((s) => s.key === key)!;
const pageRow = async (id: string) => (await t.admin.select().from(pages).where(eq(pages.id, id)))[0]!;
const sections = (c: unknown) => (c as { sections: Record<string, unknown>[] }).sections;
async function contact(firstName: string, email: string) {
  const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName, email, phone: `+9198${Math.floor(Math.random() * 1e8)}` }).returning({ id: contacts.id });
  return c!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach Co" }));
  funnelId = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "paid_vsl_call", name: "Strategy VSL", settings: { price: "₹99", videoUrl: "https://youtu.be/dQw4w9WgXcQ", bookAfterMinutes: 2 } }))).id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("priceAmount", () => {
  it("reads rupees from a price label", () => {
    expect(priceAmount("₹99")).toBe(99);
    expect(priceAmount("Rs. 1,499")).toBe(1499);
    expect(priceAmount("free")).toBeNull();
    expect(priceAmount("0")).toBeNull();
  });
});

describe("the template", () => {
  it("makes its own archived product that sends buyers to the watch page, and links the watch page's button to the booking page", async () => {
    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    expect(f.status).toBe("draft");
    const [p] = await t.admin.select().from(products).where(eq(products.id, f.assets.productId!));
    expect(p).toMatchObject({ amount: 9900, currency: "INR", provider: "razorpay", status: "archived" });
    const watch = await step("watch");
    const booking = await step("booking");
    expect(p!.redirectUrl).toBe(`https://crm.example.test/p/${subAccountId}/${watch.slug}`);
    expect(f.settings.offerProductId).toBe(p!.id);
    expect(f.settings.offerLink).toBe(`https://crm.example.test/pay/${p!.id}`);
    const player = sections((await pageRow(watch.pageId!)).content).find((s) => s.type === "vsl_watch")!;
    expect(player).toMatchObject({ ctaHref: `/p/${subAccountId}/${booking.slug}`, unlockTag: "fn-pvsl-watched", unlockMinutes: null });
  });

  it("the overview shows the settings, page content, form, pipeline stages and the abandoned-payment reminders", async () => {
    const o = await as((tx) => paidVslOverview(tx, subAccountId, funnelId));
    expect(o.settings).toMatchObject({ price: "₹99", videoUrl: "https://youtu.be/dQw4w9WgXcQ", bookAfterMinutes: 2, calendarId: null });
    expect(o.payment.product).toMatchObject({ amount: 99, status: "archived" });
    expect(o.payment.razorpay).toEqual({ connected: false });
    expect(o.payment.gateway).toEqual({ provider: "razorpay", name: "Razorpay", connected: false });
    expect(o.landing?.hero?.ctaLabel).toContain("Watch now");
    expect(o.landing?.popup).toMatchObject({ heading: expect.stringContaining("Watch the full video") });
    expect(o.form?.fields.map((x) => x.kind)).toEqual(expect.arrayContaining(["email"]));
    expect(o.watch?.player).toMatchObject({ effectiveUnlockMinutes: 2, ctaLabel: "Book your call" });
    expect(o.pipeline?.stages.map((s) => [s.key, s.name])).toEqual([["registered", "Registered"], ["paid", "Paid"], ["watched", "Watched"], ["booked", "Booked"]]);
    expect(o.followup?.reminders.map((r) => r.afterMinutes)).toEqual([15, 120, 1440, 4320]);
    expect(o.followup?.status).toBe("draft");
  });

  it("refuses other funnel types", async () => {
    const other = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "Webinar", settings: {} }));
    await expect(as((tx) => paidVslOverview(tx, subAccountId, other.id))).rejects.toThrow("isn't a Paid VSL call booking funnel");
  });
});

describe("updatePaidVsl", () => {
  it("changes the price (the product follows), the player, landing hero, pop-up, form button and stage names", async () => {
    const res = await as((tx) =>
      updatePaidVsl(tx, scope(), funnelId, {
        price: "₹149",
        landing: { heading: "Get more clients", ctaLabel: "Watch for ₹149" },
        popup: { heading: "One small step", submitLabel: "Pay ₹149 and watch" },
        player: { unlockMinutes: 1, ctaLabel: "Book my call", lockedText: "Buy first" },
        stageNames: { watched: "Watched VSL" },
      }),
    );
    expect(res).toEqual({ changed: ["settings", "landing", "popup", "form", "player", "stages"], live: false, automations: { updated: [], notUpdated: [] } });
    const o = await as((tx) => paidVslOverview(tx, subAccountId, funnelId));
    expect(o.payment.product?.amount).toBe(149);
    expect(o.landing?.hero).toMatchObject({ heading: "Get more clients", ctaLabel: "Watch for ₹149" });
    expect(o.landing?.popup).toMatchObject({ heading: "One small step" });
    expect(o.form?.submitLabel).toBe("Pay ₹149 and watch");
    // The player's minutes are the funnel's "Book your call" setting (one source of truth): the section keeps none.
    expect(o.settings).toMatchObject({ bookAfterMinutes: 1 });
    expect(o.watch?.player).toMatchObject({ unlockMinutes: null, effectiveUnlockMinutes: 1, ctaLabel: "Book my call", lockedText: "Buy first" });
    expect(o.pipeline?.stages.find((s) => s.key === "watched")?.name).toBe("Watched VSL");
  });

  it("sets the line under the video (unlockNote): its own text with {time}, hidden with \"\", the default again with null", async () => {
    const note = async (unlockNote: string | null) => {
      await as((tx) => updatePaidVsl(tx, scope(), funnelId, { player: { unlockNote } }));
      return (await as((tx) => paidVslOverview(tx, subAccountId, funnelId))).watch?.player;
    };
    expect(await note("Your call link unlocks in {time}")).toMatchObject({ unlockNote: "Your call link unlocks in {time}", unlockNoteShown: "Your call link unlocks in {time}" });
    expect(await note("")).toMatchObject({ unlockNote: "", unlockNoteShown: null });
    expect(await note(null)).toMatchObject({ unlockNote: null, unlockNoteShown: "Keep watching: the button to book your call appears in {time}." });
  });

  it("warns the owner while the checkout's gateway isn't connected: on the funnel and when publishing", async () => {
    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    expect(await as((tx) => funnelGateway(tx, subAccountId, f.assets.productId))).toEqual({ provider: "razorpay", connected: [], unsuitable: [], currency: "INR" });
    expect(await as((tx) => funnelGatewayWarning(tx, subAccountId, f.assets.productId))).toBe("Connect a payment gateway (Razorpay, Stripe, PayU, Cashfree, Instamojo: Payments → Connect) before going live. Until then the checkout says the product isn't available.");
    expect(await as((tx) => funnelGatewayWarning(tx, subAccountId, null))).toBeNull();
    // Another gateway connected: pick it or connect this one.
    const sub3 = await as((tx) => createSubAccount(tx, { agencyId, name: "Stripe Co" }));
    const f3 = (await as((tx) => instantiateFunnelTemplate(tx, { agencyId, subAccountId: sub3, userId: owner }, { type: "paid_vsl_call", name: "VSL", settings: {} })))!;
    const p3 = (await as((tx) => getFunnel(tx, sub3, f3.id)))!.assets.productId;
    await t.admin.insert(paymentAccounts).values({ agencyId, subAccountId: sub3, provider: "stripe", publicKey: "pk_test_x", encryptedSecret: "x", keyHint: "…x" });
    expect(await as((tx) => funnelGatewayWarning(tx, sub3, p3))).toBe("The checkout uses Razorpay, which isn't connected. Pick a connected gateway in the funnel settings, or connect Razorpay (Payments → Connect), before going live.");
    // Publishing moves the funnel's product to the gateway that is connected, so nothing is left to warn about.
    const published = await as((tx) => publishFunnel(tx, sub3, f3.id, { allowPlaceholders: true }));
    expect(published.warning).toBeNull();
    expect(await as((tx) => funnelGateway(tx, sub3, p3))).toEqual({ provider: "stripe", connected: ["stripe"], unsuitable: [], currency: "INR" });
    expect((await as((tx) => getFunnel(tx, sub3, f3.id)))!.status).toBe("published");
    await as((tx) => updatePaidVsl(tx, { agencyId, subAccountId: sub3, userId: owner }, f3.id, { gateway: "stripe" }));
    expect(await as((tx) => funnelGatewayWarning(tx, sub3, p3))).toBeNull();
    await as((tx) => unpublishFunnel(tx, sub3, f3.id));
  });

  it("the product uses the connected gateway (PayU when it's the only one); gateway switches it, only to a connected one", async () => {
    const sub2 = await as((tx) => createSubAccount(tx, { agencyId, name: "PayU Co" }));
    const scope2 = { agencyId, subAccountId: sub2, userId: owner };
    await t.admin.insert(paymentAccounts).values({ agencyId, subAccountId: sub2, provider: "payu", publicKey: "gtKFFx", encryptedSecret: "x", keyHint: "…Fx" });
    const f2 = (await as((tx) => instantiateFunnelTemplate(tx, scope2, { type: "paid_vsl_call", name: "PayU VSL", settings: { price: "₹99" } }))).id;
    const o = await as((tx) => paidVslOverview(tx, sub2, f2));
    expect(o.payment.product).toMatchObject({ provider: "payu", currency: "INR", amount: 99 });
    expect(o.payment.gateway).toEqual({ provider: "payu", name: "PayU", connected: true, mode: "test", keyHint: "…Fx", webhook: false });
    await expect(as((tx) => updatePaidVsl(tx, scope2, f2, { gateway: "razorpay" }))).rejects.toThrow("Connect Razorpay first");
    await t.admin.insert(paymentAccounts).values({ agencyId, subAccountId: sub2, provider: "razorpay", publicKey: "rzp_test_x", encryptedSecret: "x", keyHint: "…x" });
    expect(await as((tx) => updatePaidVsl(tx, scope2, f2, { gateway: "razorpay" }))).toEqual({ changed: ["gateway"], live: false, automations: { updated: [], notUpdated: [] } });
    expect((await as((tx) => paidVslOverview(tx, sub2, f2))).payment.gateway).toMatchObject({ provider: "razorpay", connected: true });
    await as((tx) => updatePaidVsl(tx, scope2, f2, { gateway: "payu" }));
    expect((await as((tx) => paidVslOverview(tx, sub2, f2))).payment.product?.provider).toBe("payu");
    // With both connected, a new funnel takes Razorpay first.
    const f3 = (await as((tx) => instantiateFunnelTemplate(tx, scope2, { type: "paid_vsl_call", name: "Both VSL", settings: {} }))).id;
    expect((await as((tx) => paidVslOverview(tx, sub2, f3))).payment.gateway.provider).toBe("razorpay");
  });

  it("keeps settings that aren't passed (video link, WhatsApp channel)", async () => {
    await as((tx) => updatePaidVsl(tx, scope(), funnelId, { videoUrl: "https://vimeo.com/42", whatsappChannel: "none" }));
    await as((tx) => updatePaidVsl(tx, scope(), funnelId, { bookAfterMinutes: 3 }));
    const o = await as((tx) => paidVslOverview(tx, subAccountId, funnelId));
    expect(o.settings).toMatchObject({ videoUrl: "https://vimeo.com/42", whatsappChannel: "none", bookAfterMinutes: 3 });
    await as((tx) => updatePaidVsl(tx, scope(), funnelId, { whatsappChannel: "qr", bookAfterMinutes: 1 }));
  });

  it("qualifying questions need a calendar; with one, the calendar gets them and the booking page shows it", async () => {
    const q = [{ id: "budget", label: "Monthly budget?", kind: "choice" as const, required: true, options: ["< ₹50k", "₹50k+"] }];
    await expect(as((tx) => updatePaidVsl(tx, scope(), funnelId, { qualifyingQuestions: q }))).rejects.toThrow("Pick the booking calendar first");
    const calendarId = await as((tx) => createCalendar(tx, scope(), "Strategy call"));
    await as((tx) => updatePaidVsl(tx, scope(), funnelId, { calendarId, qualifyingQuestions: q }));
    const [cal] = await t.admin.select().from(calendars).where(eq(calendars.id, calendarId));
    expect(cal!.bookingQuestions).toEqual([{ ...q[0], options: q[0]!.options }]);
    const booking = sections((await pageRow((await step("booking")).pageId!)).content).find((s) => s.type === "booking")!;
    expect(booking.calendarId).toBe(calendarId);
    const o = await as((tx) => paidVslOverview(tx, subAccountId, funnelId));
    expect(o.booking.calendar).toMatchObject({ id: calendarId, questions: [{ id: "budget" }] });
  });

  it("refuses unknown keys and bad values", async () => {
    await expect(as((tx) => updatePaidVsl(tx, scope(), funnelId, { bookAfterMinutes: 601 }))).rejects.toThrow();
    await expect(as((tx) => updatePaidVsl(tx, scope(), funnelId, { nope: 1 } as never))).rejects.toThrow();
  });
});

describe("setPaidVslFollowup", () => {
  it("replaces the reminders (keeping the first tag / stage steps) and can't turn it on while a draft", async () => {
    const out = await as((tx) =>
      setPaidVslFollowup(tx, subAccountId, funnelId, {
        reminders: [
          { afterMinutes: 30, emailSubject: "Finish your payment", emailBody: "Hi {{contact.first_name}}, {{funnel.offer_link}}", whatsappText: "Pay here {{funnel.offer_link}}" },
          { afterMinutes: 1440, emailSubject: "Last chance", emailBody: "Still {{funnel.price}}" },
        ],
      }),
    );
    expect(out.reminders).toEqual([
      { afterMinutes: 30, emailSubject: "Finish your payment", emailBody: "Hi {{contact.first_name}}, {{funnel.offer_link}}", whatsappText: "Pay here {{funnel.offer_link}}" },
      { afterMinutes: 1440, emailSubject: "Last chance", emailBody: "Still {{funnel.price}}", whatsappText: null },
    ]);
    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    const [wf] = await t.admin.select().from(workflows).where(eq(workflows.id, f.assets.workflows!.registered!));
    const types = (wf!.steps as { type: string }[]).map((s) => s.type);
    expect(types.slice(0, 2)).toEqual(["add_tag", "move_opportunity"]);
    expect(types.slice(2)).toEqual(["wait", "send_email", "send_whatsapp", "wait", "wait", "send_email"]);
    await expect(as((tx) => setPaidVslFollowup(tx, subAccountId, funnelId, { enabled: true }))).rejects.toThrow("Publish the funnel first");
    await expect(as((tx) => setPaidVslFollowup(tx, subAccountId, funnelId, { reminders: [{ afterMinutes: 60, emailBody: "x" }] }))).rejects.toThrow();
    await expect(as((tx) => setPaidVslFollowup(tx, subAccountId, funnelId, { reminders: [{ afterMinutes: 60, whatsappText: "a" }, { afterMinutes: 30, whatsappText: "b" }] }))).rejects.toThrow();
  });

  it("waits use whole days or hours where they can, and WhatsApp only goes out on the QR channel", () => {
    const steps = followupSteps([], [{ afterMinutes: 90, whatsappText: "a" }, { afterMinutes: 150, whatsappText: "b" }, { afterMinutes: 1590, emailSubject: "s", emailBody: "c" }, { afterMinutes: 4560, emailSubject: "t", emailBody: "d" }], "none");
    expect(steps).toEqual([
      { id: "w1-wait-1", type: "wait", amount: 90, unit: "minutes" },
      { id: "w1-wait-2", type: "wait", amount: 1, unit: "hours" },
      { id: "w1-wait-3", type: "wait", amount: 1, unit: "days" },
      { id: "w1-email-3", type: "send_email", subject: "s", body: "c" },
      { id: "w1-wait-4-d", type: "wait", amount: 2, unit: "days" },
      { id: "w1-wait-4-h", type: "wait", amount: 1, unit: "hours" },
      { id: "w1-wait-4-m", type: "wait", amount: 30, unit: "minutes" },
      { id: "w1-email-4", type: "send_email", subject: "t", body: "d" },
    ]);
  });
});

describe("published: access, beats, unlock, leads, payments", () => {
  let watchPage: string;
  let buyer: string;
  let orderId: string;

  beforeAll(async () => {
    await as((tx) => publishFunnel(tx, subAccountId, funnelId, { allowPlaceholders: true }));
    watchPage = (await step("watch")).pageId!;
    buyer = await contact("Asha", "asha@example.com");
    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    await t.admin.insert(formSubmissions).values({ agencyId, subAccountId, formId: f.assets.forms!.registration!, contactId: buyer });
    orderId = randomUUID();
    await t.admin.insert(orders).values({ id: orderId, agencyId, subAccountId, productId: f.assets.productId!, productName: "Strategy VSL: video access", contactId: buyer, amount: 14900, currency: "INR", provider: "razorpay", providerRef: `order_${orderId.slice(0, 8)}`, status: "paid", paidAt: new Date(), customer: { name: "Asha", email: "asha@example.com" } });
  });

  it("publishing puts the product on sale and turns the follow-up on; page edits then go live at once", async () => {
    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    const [p] = await t.admin.select({ status: products.status }).from(products).where(eq(products.id, f.assets.productId!));
    expect(p!.status).toBe("active");
    expect((await as((tx) => paidVslOverview(tx, subAccountId, funnelId))).followup?.status).toBe("active");
    const res = await as((tx) => updatePaidVsl(tx, scope(), funnelId, { player: { heading: "Watch now" } }));
    expect(res.live).toBe(true);
    expect(sections((await pageRow(watchPage)).publishedContent).find((s) => s.type === "vsl_watch")!.heading).toBe("Watch now");
    expect((await as((tx) => setPaidVslFollowup(tx, subAccountId, funnelId, { enabled: false }))).status).toBe("paused");
    expect((await as((tx) => setPaidVslFollowup(tx, subAccountId, funnelId, { enabled: true }))).status).toBe("active");
  });

  it("opens for the buyer's thank-you reference or their own watch link, not for others", async () => {
    const token = vslWatchToken(watchPage, buyer);
    expect(verifyVslWatchToken(watchPage, token)).toBe(buyer);
    expect(verifyVslWatchToken(watchPage, `${buyer}.forged`)).toBeNull();
    expect(vslWatchLink("https://crm.example.test", subAccountId, "x-watch", watchPage, buyer)).toBe(`https://crm.example.test/p/${subAccountId}/x-watch?v=${encodeURIComponent(token)}`);
    expect(await openVslWatch(run, watchPage, { watch: token })).toMatchObject({ firstName: "Asha", watched: 0, unlockSeconds: 60, unlocked: false });
    expect(await openVslWatch(run, watchPage, { thankYou: thankYouRef("o", orderId) })).toMatchObject({ token, firstName: "Asha" });
    // A paid order for another product doesn't open it.
    const otherOrder = randomUUID();
    await t.admin.insert(orders).values({ id: otherOrder, agencyId, subAccountId, productId: null, productName: "Other", contactId: buyer, amount: 100, currency: "INR", provider: "razorpay", providerRef: "o2", status: "paid", customer: {} });
    expect(await openVslWatch(run, watchPage, { thankYou: thankYouRef("o", otherOrder) })).toBeNull();
    expect(await openVslWatch(run, watchPage, { watch: null, thankYou: null })).toBeNull();
  });

  it("beats are capped by the time since the last one; unlocking tags the contact, adds a note and starts the watched automation", async () => {
    const token = vslWatchToken(watchPage, buyer);
    const first = await recordVslWatch(run, { pageId: watchPage, token, seconds: 600, position: 40 });
    expect(first!.watched).toBeLessThanOrEqual(36);
    expect(first!.unlocked).toBe(false);
    expect(await recordVslWatch(run, { pageId: watchPage, token: "bad", seconds: 10, position: 1 })).toBeNull();
    await t.admin.update(vslWatchProgress).set({ lastBeatAt: new Date(Date.now() - 120_000) }).where(eq(vslWatchProgress.contactId, buyer));
    const second = await recordVslWatch(run, { pageId: watchPage, token, seconds: 60, position: 100 });
    expect(second!.unlocked).toBe(true);
    const [c] = await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, buyer));
    expect(c!.tags).toContain("fn-pvsl-watched");
    const notes = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, buyer));
    expect(notes.some((n) => n.body.includes('"Book your call" button is unlocked'))).toBe(true);
    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    const enrolled = await t.admin.select().from(workflowEnrollments).where(and(eq(workflowEnrollments.contactId, buyer), eq(workflowEnrollments.workflowId, f.assets.workflows!.watched!)));
    expect(enrolled).toHaveLength(1);
    expect(await openVslWatch(run, watchPage, { watch: token })).toMatchObject({ unlocked: true, position: 100 });
  });

  it("watch progress, leads (with stages) and payments read back as the account's admin", async () => {
    const lead = await contact("Ravi", "ravi@example.com");
    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    await t.admin.insert(formSubmissions).values({ agencyId, subAccountId, formId: f.assets.forms!.registration!, contactId: lead });
    const progress = await as((tx) => paidVslWatchProgress(tx, subAccountId, funnelId, {}));
    expect(progress.watchers).toEqual([expect.objectContaining({ contactId: buyer, name: "Asha", positionSeconds: 100, unlocked: true })]);
    expect((await as((tx) => paidVslWatchProgress(tx, subAccountId, funnelId, { contactId: lead }))).watchers).toEqual([]);

    let leads = await as((tx) => paidVslLeads(tx, subAccountId, funnelId, {}));
    expect(leads.counts).toEqual({ registered: 1, paid: 0, watched: 1, booked: 0 });
    expect(leads.leads.find((l) => l.contactId === buyer)).toMatchObject({ stage: "watched", paid: { orderId, amount: 149 }, watch: { positionSeconds: 100 } });
    await t.admin.insert(appointments).values({ agencyId, subAccountId, calendarId: f.settings.calendarId, contactId: buyer, startsAt: new Date(Date.now() + 86_400_000), endsAt: new Date(Date.now() + 88_200_000) });
    leads = await as((tx) => paidVslLeads(tx, subAccountId, funnelId, { stage: "booked" }));
    expect(leads.leads.map((l) => l.contactId)).toEqual([buyer]);
    expect((await as((tx) => paidVslLeads(tx, subAccountId, funnelId, { stage: "registered" }))).leads.map((l) => l.name)).toEqual(["Ravi"]);

    const pay = await as((tx) => paidVslPayments(tx, subAccountId, funnelId, {}));
    expect(pay).toMatchObject({ paidCount: 1, totalPaid: 149 });
    expect(pay.payments[0]).toMatchObject({ orderId, status: "paid", amount: 149, provider: "razorpay" });
    expect((await as((tx) => paidVslPayments(tx, subAccountId, funnelId, { status: "failed" }))).payments).toEqual([]);
  });

  it("the Book button delay takes seconds: 0.5 or 0:30 is 30 s, counted on the server and shown as m:ss", async () => {
    expect([parseWatchDelay("0.5"), parseWatchDelay("0:30"), parseWatchDelay("1:30"), parseWatchDelay("10"), parseWatchDelay(" 2 "), parseWatchDelay(".25")]).toEqual([0.5, 0.5, 1.5, 10, 2, 0.25]);
    expect([parseWatchDelay("1:75"), parseWatchDelay("abc"), parseWatchDelay("-1"), parseWatchDelay("601"), parseWatchDelay("")]).toEqual([null, null, null, null, null]);
    expect([formatWatchDelay(0.5), formatWatchDelay(1.5), formatWatchDelay(10), formatWatchDelay(0)]).toEqual(["30 sec", "1:30 min", "10 min", "0 sec"]);
    expect([watchDelayInput(0.5), watchDelayInput(1.5), watchDelayInput(10)]).toEqual(["0:30", "1:30", "10"]);
    await as((tx) => updatePaidVsl(tx, scope(), funnelId, { bookAfterMinutes: 0.5, player: { unlockMinutes: null } }));
    const o = await as((tx) => paidVslOverview(tx, subAccountId, funnelId));
    expect(o.settings).toMatchObject({ bookAfterMinutes: 0.5, bookAfter: "30 sec" });
    expect((await as((tx) => getFunnel(tx, subAccountId, funnelId)))!.checklist.find((c) => c.key === "minutes")!.label).toBe('"Book your call" appears after 30 sec of watching');
    const late = await contact("Kiran", "kiran@example.com");
    const token = vslWatchToken(watchPage, late);
    expect(await openVslWatch(run, watchPage, { watch: token })).toMatchObject({ unlockSeconds: 30, unlocked: false });
    // The first beat (a new row starts 30 s back) counts in full: 30 s watched unlocks it.
    expect(await recordVslWatch(run, { pageId: watchPage, token, seconds: 30, position: 30 })).toMatchObject({ watched: 30, unlockSeconds: 30, unlocked: true });
    const notes = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, late));
    expect(notes.map((n) => n.body)).toContain('Watched the video for 30 s: the "Book your call" button is unlocked');
    await as((tx) => updatePaidVsl(tx, scope(), funnelId, { bookAfterMinutes: 1 }));
  });

  it("the owner's preview plays the draft watch page with the funnel's video and delay, saving nothing", async () => {
    const page = (await pageRow(watchPage)).content as Parameters<typeof vslWatchPreview>[3];
    const preview = await as((tx) => vslWatchPreview(tx, subAccountId, watchPage, page));
    expect(preview!.unlockSeconds).toBe(60);
    expect(preview!.content.sections.find((s) => s.type === "vsl_watch")).toMatchObject({ videoUrl: "https://vimeo.com/42" });
    // Not a watch page: nothing to preview.
    const landing = (await step("sales")).pageId!;
    const landingContent = (await pageRow(landing)).content as typeof page;
    expect(await as((tx) => vslWatchPreview(tx, subAccountId, landing, landingContent))).toBeNull();
  });

  it("W1 (payment not finished) skips or stops only for a payment of the funnel's own product", async () => {
    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    const productId = f.assets.productId!;
    const w1 = f.assets.workflows!.registered!;
    const [other] = await t.admin.insert(products).values({ agencyId, subAccountId, name: "Another course", amount: 49900, currency: "INR", provider: "razorpay" }).returning({ id: products.id });
    const pay = async (contactId: string, product: string) => {
      const id = randomUUID();
      await t.admin.insert(orders).values({ id, agencyId, subAccountId, productId: product, productName: "x", contactId, amount: 9900, currency: "INR", provider: "razorpay", providerRef: `order_${id.slice(0, 8)}`, status: "pending", customer: {} });
      await t.admin.update(orders).set({ status: "paid", paidAt: new Date() }).where(eq(orders.id, id)); // fires "order paid"
    };
    const register = (contactId: string) => t.admin.insert(formSubmissions).values({ agencyId, subAccountId, formId: f.assets.forms!.registration!, contactId });
    const runOf = async (contactId: string) => (await t.admin.select().from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, w1), eq(workflowEnrollments.contactId, contactId))))[0];
    const tags = async (contactId: string) => (await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, contactId)))[0]!.tags;

    // Paid for the funnel's product (the test phone), then registers again: W1 ends before its first step.
    const [buyer] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Repeat", email: "repeat@example.com", phone: "+919833778712" }).returning({ id: contacts.id });
    await pay(buyer!.id, productId);
    await register(buyer!.id);
    // Bought a different product of the account, then registers: W1 still runs.
    const otherBuyer = await contact("Mira", "mira@example.com");
    await pay(otherBuyer, other!.id);
    await register(otherBuyer);
    await runDueWorkflows(run, {});
    expect(await runOf(buyer!.id)).toMatchObject({ status: "completed", currentStep: 0 });
    expect(await tags(buyer!.id)).not.toContain("fn-pvsl-registered");
    const events = await t.admin.select({ kind: workflowEvents.kind, detail: workflowEvents.detail }).from(workflowEvents).where(and(eq(workflowEvents.workflowId, w1), eq(workflowEvents.contactId, buyer!.id)));
    expect(events).toContainEqual({ kind: "goal", detail: "Goal reached: already paid" });
    expect(await runOf(otherBuyer)).toMatchObject({ status: "active" });
    expect(await tags(otherBuyer)).toContain("fn-pvsl-registered");

    // During the wait: another product's payment doesn't stop it; the funnel's product does.
    await pay(otherBuyer, other!.id);
    expect(await runOf(otherBuyer)).toMatchObject({ status: "active" });
    await t.admin.update(workflowEnrollments).set({ nextRunAt: new Date(Date.now() - 1000) }).where(eq(workflowEnrollments.workflowId, w1));
    await runDueWorkflows(run, {});
    expect(await runOf(otherBuyer)).toMatchObject({ status: "active" });
    await pay(otherBuyer, productId);
    expect(await runOf(otherBuyer)).toMatchObject({ status: "completed" });
  });

  it("someone in another agency sees none of it", async () => {
    const stranger = await t.createUser("stranger@example.com");
    const asStranger = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: stranger }, fn);
    await expect(asStranger((tx) => paidVslOverview(tx, subAccountId, funnelId))).rejects.toThrow("No funnel with that id.");
    expect(await asStranger((tx) => tx.select().from(vslWatchProgress))).toEqual([]);
  });

  it("delete: refused while published; afterwards with its parts, the product is archived and orders stay", async () => {
    await expect(as((tx) => deleteFunnelWithParts(tx, subAccountId, funnelId, { parts: true }))).rejects.toThrow("Unpublish the funnel first.");
    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    await as((tx) => unpublishFunnel(tx, subAccountId, funnelId));
    const out = await as((tx) => deleteFunnelWithParts(tx, subAccountId, funnelId, { parts: true }));
    expect(out).toMatchObject({ deleted: true, removed: { automations: f.assets.workflowIds!.length, forms: 1, pages: 4, productArchived: true } });
    expect(await as((tx) => getFunnel(tx, subAccountId, funnelId))).toBeNull();
    expect(await t.admin.select().from(pages).where(eq(pages.id, watchPage))).toEqual([]);
    expect(await t.admin.select({ id: orders.id }).from(orders).where(eq(orders.id, orderId))).toHaveLength(1);
  });
});
