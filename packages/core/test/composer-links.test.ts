import { calendars, forms, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  composerLinkChoices,
  composerLinkUrl,
  createAgency,
  createCalendar,
  createContact,
  createForm,
  createProduct,
  createSubAccount,
  createTriggerLink,
  verifyTriggerLinkToken,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let chatOnly: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let contactId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const ORIGIN = "https://app.example.com";

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  chatOnly = await t.createUser("inbox@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  // A team member with Conversations only: no calendars, forms, products or automations.
  await t.admin.insert(subAccountMembers).values([{ subAccountId, agencyId, userId: chatOnly, role: "user", modules: ["conversations", "contacts"] }]);
  contactId = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("insert link", () => {
  it("offers live booking pages, forms, checkouts and trigger links, and gives each its address", async () => {
    const cal = await as(owner, (tx) => createCalendar(tx, scope(), "Consultation"));
    const paused = await as(owner, (tx) => createCalendar(tx, scope(), "Old calendar"));
    await t.admin.update(calendars).set({ status: "paused" }).where(eq(calendars.id, paused));
    const form = await as(owner, (tx) => createForm(tx, scope(), "Free guide"));
    const product = await as(owner, (tx) =>
      createProduct(tx, { agencyId, subAccountId }, { name: "Course", price: 1999, description: null, tags: [], successMessage: null, redirectUrl: null, currency: "INR", provider: "razorpay" }),
    );
    const link = await as(owner, (tx) => createTriggerLink(tx, scope(), { name: "Pricing page", destinationUrl: "https://smile.example.com/pricing" }));
    const linkId = link.id;

    const choices = await as(owner, (tx) => composerLinkChoices(tx, subAccountId));
    expect(choices.map((c) => `${c.kind}:${c.name}`)).toEqual(["trigger_link:Pricing page", "calendar:Consultation", "form:Free guide", "product:Course"]);

    const url = (kind: string, id: string, contact: string | null = contactId, user = owner) => as(user, (tx) => composerLinkUrl(tx, subAccountId, { kind, id, contactId: contact }, `${ORIGIN}/`));
    expect(await url("calendar", cal)).toBe(`${ORIGIN}/book/${cal}`);
    expect(await url("form", form)).toBe(`${ORIGIN}/f/${form}`);
    expect(await url("product", String(product))).toBe(`${ORIGIN}/pay/${product}`);

    // The trigger link is this contact's own tracked copy.
    const tracked = await url("trigger_link", linkId);
    expect(tracked.startsWith(`${ORIGIN}/l/`)).toBe(true);
    expect(verifyTriggerLinkToken(tracked.slice(`${ORIGIN}/l/`.length))).toEqual({ linkId, contactId });
    // No contact (or one from elsewhere): the plain link.
    const plain = await url("trigger_link", linkId, "00000000-0000-4000-8000-000000000000");
    expect(verifyTriggerLinkToken(plain.slice(`${ORIGIN}/l/`.length))).toEqual({ linkId, contactId: null });

    // Paused, missing or unknown kinds aren't offered.
    await expect(url("calendar", paused)).rejects.toThrow(/isn't available/);
    await expect(url("form", "not-a-uuid")).rejects.toThrow(/isn't available/);
    await expect(url("spreadsheet", form)).rejects.toThrow(/isn't available/);
    await t.admin.update(forms).set({ status: "paused" }).where(eq(forms.id, form));
    await expect(url("form", form)).rejects.toThrow(/isn't available/);
  });

  it("only offers what the person can see", async () => {
    const chat = await as(chatOnly, (tx) => composerLinkChoices(tx, subAccountId));
    expect(chat.filter((c) => c.kind === "calendar" || c.kind === "product")).toEqual([]);
    expect(await as(outsider, (tx) => composerLinkChoices(tx, subAccountId))).toEqual([]);
    const [cal] = await t.admin.select({ id: calendars.id }).from(calendars).where(eq(calendars.subAccountId, subAccountId));
    await expect(as(outsider, (tx) => composerLinkUrl(tx, subAccountId, { kind: "calendar", id: cal!.id, contactId }, ORIGIN))).rejects.toThrow(/isn't available/);
  });
});
