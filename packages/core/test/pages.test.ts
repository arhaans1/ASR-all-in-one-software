import { platformAdmins, subAccountMembers, withAnon, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { leadChecksOff } from "./lead-checks-off";
import {
  addPopupForm,
  blankSection,
  getForm,
  parsePageContent,
  submitForm,
  timeLeft,
  createAgency,
  createAiClient,
  createCustomValue,
  createPage,
  createSubAccount,
  decryptSecret,
  emptyPage,
  encryptSecret,
  generatePage,
  getAgencyUsage,
  getPage,
  getPublishedPage,
  listAiCredentials,
  listPages,
  prepareAiRequest,
  publishPage,
  recordAiUsage,
  rewriteSection,
  safeHref,
  safeImageUrl,
  saveAiCredential,
  savePageContent,
  setAgencyPlan,
  unpublishPage,
  type AiClient,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

let t: TestDb;
let owner: string;
let builder: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

/** A stand-in model that returns canned output and records what it was asked. */
function fakeAi(output: unknown): AiClient & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    provider: "anthropic",
    model: "fake",
    prompts,
    async generate({ prompt, schema }) {
      prompts.push(prompt);
      return { data: schema.parse(output), inputTokens: 1200, outputTokens: 800 };
    },
  };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  builder = await t.createUser("builder@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: builder, role: "user", modules: ["funnels"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("keys", () => {
  it("encrypts with AES-GCM and detects tampering", () => {
    const sealed = encryptSecret("sk-ant-secret-123");
    expect(sealed).not.toContain("secret");
    expect(decryptSecret(sealed)).toBe("sk-ant-secret-123");
    const parts = sealed.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptSecret(parts.join("."))).toThrow();
  });

  it("only managers save keys; the UI sees just a hint", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await expect(
      as(builder, (tx) => saveAiCredential(tx, { ...scope, userId: builder }, { provider: "anthropic", model: "claude-opus-5-5", apiKey: "sk-ant-api03-aaaaaaaaaaaaaaaaaaaaWXYZ" })),
    ).rejects.toThrow("Only admins");
    await as(owner, (tx) => saveAiCredential(tx, scope, { provider: "anthropic", model: "claude-opus-5-5", apiKey: "sk-ant-api03-aaaaaaaaaaaaaaaaaaaaWXYZ" }));
    expect(await as(owner, (tx) => listAiCredentials(tx, subAccountId))).toMatchObject([{ provider: "anthropic", keyHint: "WXYZ" }]);
  });
});

describe("AI page building", () => {
  const aiPage = {
    title: "Teeth whitening offer",
    theme: { primaryColor: "#0ea5e9", style: "light", font: "sans" },
    seo: { title: "Teeth whitening in Pune", description: "Brighter smile in one visit." },
    sections: [
      { type: "hero", eyebrow: null, heading: "A brighter smile in one visit", subheading: "Safe whitening by dentists.", ctaLabel: "Book now", ctaHref: "#contact", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" },
      { type: "cta", heading: "Ready?", subheading: null, ctaLabel: "Call us", ctaHref: "tel:+919800000000" },
    ],
  };

  it("a page builder generates, edits, rewrites and publishes a page with the client's key", async () => {
    await as(owner, (tx) => createCustomValue(tx, { agencyId, subAccountId }, { name: "Phone", value: "+91 98000 00000" }));
    const scope = { agencyId, subAccountId };
    const { credential, brand } = await as(builder, (tx) => prepareAiRequest(tx, scope));
    expect(credential).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", apiKey: "sk-ant-api03-aaaaaaaaaaaaaaaaaaaaWXYZ" });
    expect(createAiClient(credential).provider).toBe("anthropic");

    const ai = fakeAi(aiPage);
    const generated = await generatePage(ai, brand, "Landing page for teeth whitening");
    expect(ai.prompts[0]).toContain("Smile Dental");
    expect(ai.prompts[0]).toContain("Phone: +91 98000 00000");
    expect(generated.content.sections).toHaveLength(2);
    expect(generated.content.sections[0]!.id).toMatch(/^[0-9a-f]{8}$/);
    await as(builder, (tx) => recordAiUsage(tx, scope, { provider: "anthropic", model: "fake", inputTokens: 1200, outputTokens: 800, feature: "page" }));

    const page = await as(builder, (tx) => createPage(tx, { ...scope, userId: builder }, { title: generated.title, content: generated.content }));
    expect(page.slug).toBe("teeth-whitening-offer");
    const second = await as(builder, (tx) => createPage(tx, { ...scope, userId: builder }, { title: generated.title, content: emptyPage() }));
    expect(second.slug).toBe("teeth-whitening-offer-2");

    const heroId = generated.content.sections[0]!.id;
    const rewrite = fakeAi({ section: { ...aiPage.sections[0], heading: "Whiter teeth, today" } });
    const { section } = await rewriteSection(rewrite, brand, generated.content, heroId, "punchier");
    expect(section).toMatchObject({ id: heroId, heading: "Whiter teeth, today" });

    const edited = { ...generated.content, sections: [section, ...generated.content.sections.slice(1), { ...blankSection("faq"), id: "faq1" }] };
    await as(builder, (tx) => savePageContent(tx, subAccountId, page.id, edited));
    await expect(as(builder, (tx) => savePageContent(tx, subAccountId, page.id, { ...edited, sections: [{ type: "nope", id: "x" }] }))).rejects.toThrow();

    const visit = () => withAnon(t.admin, (tx) => getPublishedPage(tx, subAccountId, page.slug));
    expect(await visit()).toBeNull();
    await as(builder, (tx) => publishPage(tx, subAccountId, page.id));
    const live = await visit();
    expect(live).toMatchObject({ businessName: "Smile Dental", title: "Teeth whitening offer" });
    expect(live!.content.sections.map((s) => s.type)).toEqual(["hero", "cta", "faq"]);
    // The editor shows "Live", not "Update live page", right after publishing.
    expect((await as(builder, (tx) => getPage(tx, subAccountId, page.id)))!.liveInSync).toBe(true);

    // Draft edits don't change the live page until published again.
    await as(builder, (tx) => savePageContent(tx, subAccountId, page.id, generated.content));
    expect((await visit())!.content.sections).toHaveLength(3);
    const list = await as(builder, (tx) => listPages(tx, subAccountId));
    expect(list.find((p) => p.id === page.id)).toMatchObject({ hasUnpublishedChanges: true });
    expect((await as(builder, (tx) => getPage(tx, subAccountId, page.id)))!.liveInSync).toBe(false);
    await as(builder, (tx) => unpublishPage(tx, subAccountId, page.id));
    expect(await visit()).toBeNull();
    expect((await as(owner, (tx) => getPage(tx, subAccountId, page.id)))!.content.sections).toHaveLength(2);

    expect((await as(owner, (tx) => getAgencyUsage(tx, agencyId))).metered).toMatchObject({ ai_requests: 1, ai_tokens: 2000 });
  });

  it("stops at the plan's monthly AI limit, and asks for a key first", async () => {
    const admin = await t.createUser("admin@example.com");
    await t.admin.insert(platformAdmins).values({ userId: admin });
    await as(admin, (tx) => setAgencyPlan(tx, agencyId, "free"));
    const scope = { agencyId, subAccountId };
    for (let i = 0; i < 199; i++) await as(builder, (tx) => recordAiUsage(tx, scope, { provider: "x", model: "x", inputTokens: 0, outputTokens: 0, feature: "t" }));
    await expect(as(builder, (tx) => prepareAiRequest(tx, scope))).rejects.toThrow("ai requests limit");
    await as(admin, (tx) => setAgencyPlan(tx, agencyId, "unlimited"));

    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "No key yet" }));
    await expect(as(owner, (tx) => prepareAiRequest(tx, { agencyId, subAccountId: other }))).rejects.toThrow("Add your AI key");
  });
});

describe("popup form, video and countdown", () => {
  it("creates the opt-in popup for a page; the form tags, normalises the phone and keeps UTM", async () => {
    const { id: pageId } = await as(builder, (tx) => createPage(tx, { agencyId, subAccountId, userId: builder }, { title: "Free class", slug: "free-class", content: emptyPage() }));
    const formId = await as(builder, (tx) => addPopupForm(tx, { agencyId, subAccountId, userId: builder }, pageId));
    const page = await as(builder, (tx) => getPage(tx, subAccountId, pageId));
    expect(page!.content.popup).toEqual({ formId, heading: "Reserve your spot", subheading: "Enter your details below." });
    const form = await as(builder, (tx) => getForm(tx, subAccountId, formId));
    expect(form!.name).toBe("Free class popup");
    expect(form!.fields.map((f) => [f.kind, f.required])).toEqual([
      ["first_name", true], ["phone", true], ["email", true], ["consent", true],
    ]);
    // The funnel sets tags and the thank-you redirect on the form; a visitor submits from the popup.
    await t.admin.execute(sql`update forms set settings = settings || '{"tags":["fn-fw-registered"],"redirectUrl":"https://example.com/thanks"}'::jsonb where id = ${formId}::uuid`);
    await leadChecksOff(t.admin);
    const missing = await withAnon(t.admin, (tx) => submitForm(tx, formId, { name: "Asha", phone: "98765 43210", email: "asha@example.com" }, {})).catch((e: Error) => e);
    expect(missing).toBeInstanceOf(Error); // consent is required
    const res = await withAnon(t.admin, (tx) =>
      submitForm(tx, formId, { name: "Asha", phone: "98765 43210", email: "asha@example.com", consent: "yes" }, {}, {}, { utm_source: "meta", first_utm_source: "meta" }),
    );
    expect(res).toMatchObject({ redirectUrl: "https://example.com/thanks" });
    const [contact] = (await t.admin.execute(sql`select phone, tags, custom_fields from contacts where email = 'asha@example.com'`)) as unknown as { phone: string; tags: string[]; custom_fields: Record<string, string> }[];
    expect(contact).toMatchObject({ phone: "+919876543210", tags: expect.arrayContaining(["fn-fw-registered"]) });
    // UTMs come from the native tracker (no hidden fields needed).
    expect(contact!.custom_fields).toMatchObject({ utm_source: "meta", first_utm_source: "meta" });
  });

  it("parses older pages without a popup, and the new video and countdown sections", () => {
    const old = { theme: { primaryColor: "#123456", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [{ ...blankSection("cta"), id: "a" }] };
    expect(parsePageContent(old).popup).toBeUndefined();
    const withNew = parsePageContent({ ...old, popup: null, sections: [{ ...blankSection("video"), id: "v" }, { ...blankSection("countdown"), id: "c" }] });
    expect(withNew.sections.map((s) => s.type)).toEqual(["video", "countdown"]);
    expect(blankSection("video")).toMatchObject({ ctaHref: "#popup", ctaDelaySeconds: 0, videoUrl: "" });
  });

  it("counts down to a date-time", () => {
    const now = Date.parse("2026-03-14T10:00:00+05:30");
    expect(timeLeft("2026-03-15T12:30:05+05:30", now)).toEqual({ days: 1, hours: 2, minutes: 30, seconds: 5, done: false });
    expect(timeLeft("2026-03-14T09:00:00+05:30", now)).toMatchObject({ days: 0, seconds: 0, done: true });
    expect(timeLeft("", now)).toBeNull();
    expect(timeLeft("next tuesday", now)).toBeNull();
  });
});

describe("link safety", () => {
  it("drops script links and non-https images", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref(" JaVaScRiPt:alert(1)")).toBeNull();
    expect(safeHref("//evil.com")).toBeNull();
    expect(safeHref("#contact")).toBe("#contact");
    expect(safeHref("tel:+91 98000")).toBe("tel:+91 98000");
    expect(safeHref("https://example.com/a")).toBe("https://example.com/a");
    expect(safeImageUrl("http://example.com/a.png")).toBeNull();
    expect(safeImageUrl("data:image/png;base64,xx")).toBeNull();
  });
});

describe("MCP access keys", () => {
  it("creates a secret once, resolves it to the creator, and stops after revoking", async () => {
    const { createApiToken, listApiTokens, resolveApiToken, revokeApiToken } = await import("../src");
    await expect(as(builder, (tx) => createApiToken(tx, { agencyId, subAccountId, userId: builder }, "Mine"))).rejects.toThrow("Only admins");
    const { id, token } = await as(owner, (tx) => createApiToken(tx, { agencyId, subAccountId, userId: owner }, "My Claude"));
    expect(token).toMatch(/^asr_mcp_[\w-]{43}$/);
    const who = await withAnon(t.admin, (tx) => resolveApiToken(tx, token));
    expect(who).toMatchObject({ userId: owner, agencyId, subAccountId });
    expect(await withAnon(t.admin, (tx) => resolveApiToken(tx, token + "x"))).toBeNull();
    expect((await as(owner, (tx) => listApiTokens(tx, subAccountId)))[0]).toMatchObject({ name: "My Claude", ownerName: "owner" });
    await as(owner, (tx) => revokeApiToken(tx, subAccountId, id));
    expect(await withAnon(t.admin, (tx) => resolveApiToken(tx, token))).toBeNull();
    expect(await as(owner, (tx) => listApiTokens(tx, subAccountId))).toEqual([]);
  });
});
