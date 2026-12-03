import { memberships, messages, messagingChannels, subAccountMembers, withAnon, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createSubAccount,
  DEFAULT_REVIEW_MESSAGE,
  getReviewSettings,
  listReviewRequests,
  openReviewRequest,
  rateReviewRequest,
  reviewMessage,
  reviewSiteLink,
  reviewStats,
  saveReviewSettings,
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
    expect(await anon((tx) => openReviewRequest(tx, token!))).toEqual({ business: "Lets Conceive", first_name: "Priya", rating: null, has_feedback: false, has_review_url: true });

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

  it("fill in the message", () => {
    expect(reviewMessage(DEFAULT_REVIEW_MESSAGE, { firstName: "", business: "Clinic", link: "https://x.test/rate/a" })).toBe(
      "Hi there, thank you for choosing Clinic! Could you spare 30 seconds to tell us how we did? https://x.test/rate/a",
    );
  });
});
