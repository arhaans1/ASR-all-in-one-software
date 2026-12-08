import { memberships, messages, messagingChannels, subAccountMembers, withAnon, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  bulkReviewRequests,
  createAgency,
  createContact,
  createSubAccount,
  DEFAULT_REVIEW_MESSAGE,
  getReviewSettings,
  listReviewRequests,
  openReviewRequest,
  publicReviews,
  rateReviewRequest,
  reviewMessage,
  reviewSiteLink,
  reviewStats,
  saveReviewSettings,
  saveReviewTestimonial,
  setReviewShown,
  sendReviewRequest,
} from "../src";

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;
let priya: string;
let asha: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn as never) as Promise<T>;
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });
const ORIGIN = "https://crm.example.com";
const REVIEW_URL = "https://g.page/r/abc123/review";

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  // A team member who can open Reputation but not send or change settings.
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: viewer, role: "user", modules: ["reputation", "contacts"] });
  const [m] = await t.admin.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, viewer), eq(memberships.subAccountId, subAccountId)));
  for (const key of ["reputation.send", "reputation.manage"]) {
    await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect) values (${m!.id}, ${key}, 'deny') on conflict (membership_id, permission_key) do update set effect = 'deny'`);
  }
  priya = (await as((tx) => createContact(tx, scope(), { firstName: "Priya", lastName: "Sharma", email: "priya@example.com", phone: "+919800000001" }))).id;
  asha = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com", phone: "+919800000002" }))).id;
  await t.admin.insert(messagingChannels).values({ agencyId, subAccountId, kind: "whatsapp_qr", address: "+919800000000", encryptedSecret: "x" });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("review requests", () => {
  it("need a review link, go out through the contact's conversation, and only once a week", async () => {
    expect(await as((tx) => getReviewSettings(tx, subAccountId))).toMatchObject({ reviewUrl: "", message: DEFAULT_REVIEW_MESSAGE, saved: false });
    await expect(as((tx) => sendReviewRequest(tx, scope(), { contactId: priya, channel: "whatsapp_qr", origin: ORIGIN }))).rejects.toThrow("review link");

    await expect(as((tx) => saveReviewSettings(tx, scope(), { reviewUrl: "javascript:alert(1)", message: "", emailSubject: "" }))).rejects.toThrow("https://");
    await expect(as((tx) => saveReviewSettings(tx, scope(), { reviewUrl: REVIEW_URL, message: "Rate us please", emailSubject: "" }))).rejects.toThrow("{{link}}");
    await expect(as((tx) => saveReviewSettings(tx, scope(), { reviewUrl: REVIEW_URL, message: "", emailSubject: "" }), viewer)).rejects.toThrow("Change review settings");
    await as((tx) => saveReviewSettings(tx, scope(), { reviewUrl: REVIEW_URL, message: "Hi {{first_name}}, rate {{business}}: {{link}}", emailSubject: "" }));
    expect(await as((tx) => getReviewSettings(tx, subAccountId))).toMatchObject({ reviewUrl: REVIEW_URL, saved: true });

    await expect(as((tx) => sendReviewRequest(tx, scope(viewer), { contactId: priya, channel: "whatsapp_qr", origin: ORIGIN }), viewer)).rejects.toThrow("Send review requests");
    const { requestId, queued } = await as((tx) => sendReviewRequest(tx, scope(), { contactId: priya, channel: "whatsapp_qr", origin: ORIGIN }));
    expect(queued).toMatchObject({ channel: "whatsapp_qr", to: "+919800000001" });
    expect(queued!.body).toMatch(/^Hi Priya, rate Lets Conceive: https:\/\/crm\.example\.com\/rate\/[A-Za-z0-9_-]{24}$/);
    const saved = await t.admin.select({ body: messages.body }).from(messages).where(eq(messages.id, queued!.messageId));
    expect(saved[0]!.body).toBe(queued!.body);
    // The same contact can't be asked again this week, and a failed send leaves no request behind.
    await expect(as((tx) => sendReviewRequest(tx, scope(), { contactId: priya, channel: "whatsapp_qr", origin: ORIGIN }))).rejects.toThrow("last 7 days");
    await expect(as((tx) => sendReviewRequest(tx, scope(), { contactId: asha, channel: "whatsapp", origin: ORIGIN }))).rejects.toThrow("Connect WhatsApp");
    const list = await as((tx) => listReviewRequests(tx, subAccountId), viewer);
    expect(list.map((r) => [r.id, r.contactName, r.channel])).toEqual([[requestId, "Priya Sharma", "whatsapp_qr"]]);
  });

  it("are answered through the private link: the rating, private feedback and the review site for everyone", async () => {
    const token = (await t.admin.execute<{ token: string }>(sql`select token from reputation_requests where contact_id = ${priya}`))[0]?.token;
    expect(await anon((tx) => openReviewRequest(tx, "not-a-real-token-at-all-xx"))).toBeNull();
    expect(await anon((tx) => openReviewRequest(tx, "<script>"))).toBeNull();
    expect(await anon((tx) => openReviewRequest(tx, token!))).toEqual({ business: "Lets Conceive", first_name: "Priya", rating: null, has_feedback: false, has_review_url: true, has_testimonial: false, public_ok: false });

    await expect(anon((tx) => rateReviewRequest(tx, token!, 9))).rejects.toThrow("1 to 5");
    expect(await anon((tx) => rateReviewRequest(tx, token!, 2, "  The wait was long  "))).toEqual({ rating: 2, has_feedback: true });
    // The first rating and feedback stay.
    expect(await anon((tx) => rateReviewRequest(tx, token!, 5, "Changed my mind"))).toEqual({ rating: 2, has_feedback: true });
    // A low rating is still offered the review site (no review gating).
    expect(await anon((tx) => reviewSiteLink(tx, token!))).toBe(REVIEW_URL);

    const [row] = await as((tx) => listReviewRequests(tx, subAccountId, { contactId: priya }));
    expect(row).toMatchObject({ rating: 2, feedback: "The wait was long" });
    expect(row!.openedAt).toBeInstanceOf(Date);
    expect(row!.reviewClickedAt).toBeInstanceOf(Date);
    expect(await as((tx) => reviewStats(tx, subAccountId))).toEqual({ sent: 1, opened: 1, rated: 1, average: 2, clicked: 1, feedback: 1, stars: [0, 1, 0, 0, 0] });
  });

  it("reviews widget: the customer's words with their permission, shown by the team, read by visitors", async () => {
    const token = (await t.admin.execute<{ token: string }>(sql`select token from reputation_requests where contact_id = ${priya}`))[0]!.token;
    const [row] = await as((tx) => listReviewRequests(tx, subAccountId, { contactId: priya }));
    // Nothing to show until the customer allows it.
    await expect(as((tx) => setReviewShown(tx, subAccountId, row!.id, true))).rejects.toThrow("customer allowed");
    await expect(anon((tx) => saveReviewTestimonial(tx, token, "   ", true))).rejects.toThrow("few words");
    expect(await anon((tx) => saveReviewTestimonial(tx, token, " Kind doctors, long wait. ", true))).toEqual({ has_testimonial: true, public_ok: true });
    expect(await anon((tx) => publicReviews(tx, subAccountId))).toEqual({ business: "Lets Conceive", reviews: [] });
    // Only "Change review settings" shows it.
    await expect(as((tx) => setReviewShown(tx, subAccountId, row!.id, true), viewer)).rejects.toThrow("can't change which reviews");
    await as((tx) => setReviewShown(tx, subAccountId, row!.id, true));
    const pub = await anon((tx) => publicReviews(tx, subAccountId));
    expect(pub!.reviews).toEqual([{ name: "Priya S.", rating: 2, text: "Kind doctors, long wait.", date: expect.stringMatching(/^\d{4}-\d{2}$/) }]);
    expect((await as((tx) => listReviewRequests(tx, subAccountId, { contactId: priya })))[0]).toMatchObject({ testimonial: "Kind doctors, long wait.", publicOk: true });
    await as((tx) => setReviewShown(tx, subAccountId, row!.id, false));
    expect((await anon((tx) => publicReviews(tx, subAccountId)))!.reviews).toEqual([]);
    expect(await anon((tx) => publicReviews(tx, "not-a-uuid"))).toBeNull();
  });

  it("fill in the message", () => {
    expect(reviewMessage(DEFAULT_REVIEW_MESSAGE, { firstName: "", business: "Clinic", link: "https://x.test/rate/a" })).toBe(
      "Hi there, thank you for choosing Clinic! Could you spare 30 seconds to tell us how we did? https://x.test/rate/a",
    );
  });
});

describe("bulk review requests", () => {
  it("ask many contacts at once, skipping those who can't be asked, and stop on problems that apply to everyone", async () => {
    const ravi = (await as((tx) => createContact(tx, scope(), { firstName: "Ravi", phone: "+919800000003" }))).id;
    const noPhone = (await as((tx) => createContact(tx, scope(), { firstName: "Meera", email: "meera@example.com" }))).id;
    const requestsFor = async (id: string) => (await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from reputation_requests where contact_id = ${id}`))[0]!.n;

    // WhatsApp API isn't connected: nothing is saved for anyone.
    await expect(as((tx) => bulkReviewRequests(tx, scope(), { ids: [ravi, noPhone], channel: "whatsapp", origin: ORIGIN }))).rejects.toThrow("Connect WhatsApp");
    expect(await requestsFor(ravi)).toBe(0);
    await expect(as((tx) => bulkReviewRequests(tx, scope(viewer), { ids: [ravi], channel: "whatsapp_qr", origin: ORIGIN }), viewer)).rejects.toThrow("Send review requests");
    await expect(as((tx) => bulkReviewRequests(tx, scope(), { ids: Array.from({ length: 201 }, () => crypto.randomUUID()), channel: "whatsapp_qr", origin: ORIGIN }))).rejects.toThrow("up to 200");

    // Priya was asked this week; Meera has no phone. Ravi and Asha get theirs.
    const r = await as((tx) => bulkReviewRequests(tx, scope(), { ids: [priya, ravi, noPhone, asha], channel: "whatsapp_qr", origin: ORIGIN }));
    expect(r).toMatchObject({ recent: 1, unreachable: 1, outsideWindow: 0 });
    expect(r.queued.map((q) => q.to).sort()).toEqual(["+919800000002", "+919800000003"]);
    expect(r.queued[0]!.body).toContain(`${ORIGIN}/rate/`);
    expect(await requestsFor(ravi)).toBe(1);
    expect(await requestsFor(noPhone)).toBe(0); // the skipped contact leaves no request behind
    expect(await requestsFor(priya)).toBe(1);

    // Email skips people who unsubscribed.
    await t.admin.execute(sql`update contacts set unsubscribed_at = now() where id = ${noPhone}`);
    await t.admin.insert(messagingChannels).values({ agencyId, subAccountId, kind: "email", address: "hello@example.com", encryptedSecret: "x" });
    const e = await as((tx) => bulkReviewRequests(tx, scope(), { ids: [noPhone], channel: "email", origin: ORIGIN }));
    expect(e).toMatchObject({ queued: [], unreachable: 1 });
  });
});

