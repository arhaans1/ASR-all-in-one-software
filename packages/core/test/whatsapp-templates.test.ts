import { subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  checkWhatsAppBusinessAccount,
  connectWhatsAppChannel,
  createAgency,
  createBroadcast,
  createContact,
  createSubAccount,
  deleteTemplate,
  deleteTemplateAtMeta,
  deliverMessage,
  getTemplate,
  handleWhatsAppWebhook,
  listChannels,
  listTemplates,
  openConversation,
  queueMessage,
  refreshTemplates,
  runBroadcasts,
  saveBroadcast,
  saveTemplateDraft,
  setWhatsAppBusinessAccount,
  startBroadcast,
  submitTemplate,
  templateChoice,
  templateComponents,
  templateInput,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const calls: { method: string; url: string; body: Record<string, unknown> | null }[] = [];
const metaTemplates = [
  { id: "900", name: "enquiry_thanks", language: "en", status: "PENDING", category: "UTILITY", components: [{ type: "BODY", text: "Hi {{1}}, thanks for your enquiry about {{2}}." }] },
  { id: "901", name: "made_in_meta", language: "hi", status: "APPROVED", category: "MARKETING", components: [{ type: "HEADER", format: "TEXT", text: "Offer" }, { type: "BODY", text: "Namaste {{1}}!" }, { type: "BUTTONS", buttons: [{ type: "URL", text: "Book", url: "https://x.in/b/{{1}}" }] }] },
];
const fakeMeta = (async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
  if (url.includes("fields=display_phone_number")) return Response.json({ display_phone_number: "+91 90000 22222" });
  if (url.includes("/123456789012?fields=id,name")) return Response.json({ id: "123456789012", name: "Smile Dental WABA" });
  if (url.includes("/999999999?fields=id,name")) return Response.json({ error: { message: "Unsupported get request" } }, { status: 400 });
  if (url.endsWith("/123456789012/message_templates") && method === "POST") return Response.json({ id: "900", status: "PENDING", category: "UTILITY" });
  if (url.includes("/123456789012/message_templates?fields=")) return Response.json({ data: metaTemplates });
  if (url.includes("/123456789012/message_templates?name=") && method === "DELETE") return Response.json({ success: true });
  if (url.endsWith("/messages")) return Response.json({ messages: [{ id: `wamid.t${calls.length}` }] });
  return Response.json({ error: { message: "unexpected " + url } }, { status: 400 });
}) as unknown as typeof fetch;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts", "conversations"] });
  await as(owner, (tx) => connectWhatsAppChannel(tx, { agencyId, subAccountId, userId: owner }, { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "app_secret_123456" }, fakeMeta));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("WhatsApp templates", () => {
  const scope = () => ({ agencyId, subAccountId, userId: owner });
  const draft = { name: "enquiry_thanks", language: "en", category: "UTILITY" as const, body: "Hi {{1}}, thanks for your enquiry about {{2}}.", bodyExamples: ["Priya", "teeth whitening"], footer: "Smile Dental", buttons: [{ type: "QUICK_REPLY" as const, text: "Call me back" }] };

  it("checks the template rules and builds Meta's components", () => {
    expect(templateInput.safeParse({ ...draft, name: "Enquiry Thanks" }).success).toBe(false);
    expect(templateInput.safeParse({ ...draft, body: "Hi {{2}}, about {{1}}." }).error?.issues[0]?.message).toMatch(/in order/);
    expect(templateInput.safeParse({ ...draft, bodyExamples: ["Priya"] }).error?.issues[0]?.message).toMatch(/sample value/);
    expect(templateInput.safeParse({ ...draft, body: "{{1}} thanks", bodyExamples: ["x"] }).error?.issues[0]?.message).toMatch(/start or end/);
    expect(templateInput.safeParse({ ...draft, buttons: [{ type: "URL", text: "Open", url: "https://x.in/{{1}}" }] }).error?.issues[0]?.message).toMatch(/sample link/);
    const c = templateComponents(templateInput.parse({ ...draft, headerText: "Hello {{1}}", headerExample: "Priya", buttons: [{ type: "URL", text: "Open", url: "https://x.in/{{1}}", example: "https://x.in/abc" }] }));
    expect(c).toEqual([
      { type: "HEADER", format: "TEXT", text: "Hello {{1}}", example: { header_text: ["Priya"] } },
      { type: "BODY", text: draft.body, example: { body_text: [["Priya", "teeth whitening"]] } },
      { type: "FOOTER", text: "Smile Dental" },
      { type: "BUTTONS", buttons: [{ type: "URL", text: "Open", url: "https://x.in/{{1}}", example: ["https://x.in/abc"] }] },
    ]);
  });

  it("admins write drafts and submit them; Meta's review comes back by webhook; Refresh brings in Meta-made templates", async () => {
    await expect(as(staff, (tx) => saveTemplateDraft(tx, { ...scope(), userId: staff }, null, draft))).rejects.toThrow("Only admins");
    const id = await as(owner, (tx) => saveTemplateDraft(tx, scope(), null, draft));
    await expect(as(owner, (tx) => saveTemplateDraft(tx, scope(), null, draft))).rejects.toThrow("already a template");
    expect((await as(staff, (tx) => listTemplates(tx, subAccountId)))[0]).toMatchObject({ name: "enquiry_thanks", status: "draft" });

    // The account id is needed (and checked with Meta) before submitting.
    const tpl = (await as(owner, (tx) => getTemplate(tx, subAccountId, id)))!;
    await expect(server((tx) => submitTemplate(tx, tpl, fakeMeta))).rejects.toThrow("Business Account ID");
    await expect(as(owner, (tx) => setWhatsAppBusinessAccount(tx, (w) => server((s) => checkWhatsAppBusinessAccount(s, subAccountId, w, fakeMeta)), subAccountId, "999999999"))).rejects.toThrow("Meta said");
    expect(await as(owner, (tx) => setWhatsAppBusinessAccount(tx, (w) => server((s) => checkWhatsAppBusinessAccount(s, subAccountId, w, fakeMeta)), subAccountId, "123456789012"))).toBe("Smile Dental WABA");
    expect((await as(owner, (tx) => listChannels(tx, subAccountId))).find((c) => c.kind === "whatsapp")!.settings).toMatchObject({ phoneNumberId: "1234567890", wabaId: "123456789012" });

    expect(await server((tx) => submitTemplate(tx, tpl, fakeMeta))).toBe("pending");
    expect(calls.at(-1)).toMatchObject({ method: "POST", body: { name: "enquiry_thanks", language: "en", category: "UTILITY", components: [{ type: "BODY" }, { type: "FOOTER" }, { type: "BUTTONS" }] } });
    expect(await as(owner, (tx) => getTemplate(tx, subAccountId, id))).toMatchObject({ status: "pending", metaId: "900" });
    // Submitted templates can't be edited, and users can't fake a status.
    await expect(as(owner, (tx) => saveTemplateDraft(tx, scope(), id, { ...draft, footer: "x" }))).rejects.toThrow("Only drafts");

    // Rejected by webhook (signed), then approved after a fix.
    const [wa] = (await as(owner, (tx) => listChannels(tx, subAccountId))).filter((c) => c.kind === "whatsapp");
    const hook = (event: string, reason: string | null) => {
      const body = JSON.stringify({ entry: [{ id: "123456789012", changes: [{ field: "message_template_status_update", value: { event, message_template_id: 900, message_template_name: "enquiry_thanks", message_template_language: "en", reason } }] }] });
      return server((tx) => handleWhatsAppWebhook(tx, wa!.id, body, `sha256=${createHmac("sha256", "app_secret_123456").update(body).digest("hex")}`));
    };
    expect(await hook("REJECTED", "INVALID_FORMAT")).toBe(true);
    expect(await as(owner, (tx) => getTemplate(tx, subAccountId, id))).toMatchObject({ status: "rejected", rejectionReason: "INVALID_FORMAT" });
    await as(owner, (tx) => saveTemplateDraft(tx, scope(), id, { ...draft, footer: "Smile Dental, Pune" }));
    const fixed = (await as(owner, (tx) => getTemplate(tx, subAccountId, id)))!;
    expect(await server((tx) => submitTemplate(tx, fixed, fakeMeta))).toBe("pending");
    await hook("APPROVED", "NONE");
    expect(await as(owner, (tx) => getTemplate(tx, subAccountId, id))).toMatchObject({ status: "approved", rejectionReason: null });

    // Refresh: the Meta-made template arrives; ours keeps its status from Meta's list.
    metaTemplates[0]!.status = "APPROVED";
    expect(await server((tx) => refreshTemplates(tx, subAccountId, fakeMeta))).toBe(2);
    const list = await as(owner, (tx) => listTemplates(tx, subAccountId, { approvedOnly: true }));
    expect(list.map((x) => `${x.name}/${x.language}`)).toEqual(["enquiry_thanks/en", "made_in_meta/hi"]);
    expect(templateChoice(list[1]!)).toMatchObject({ headerText: "Offer", variables: 1, headerVariable: false, urlButtons: [{ index: 0, text: "Book", url: "https://x.in/b/{{1}}" }] });
  });

  it("the inbox sends an approved template outside the 24-hour window", async () => {
    const contact = await as(owner, (tx) => createContact(tx, scope(), { firstName: "Priya", phone: "+91 98111 22233" }));
    const convId = await as(staff, (tx) => openConversation(tx, { agencyId, subAccountId }, contact.id));
    await expect(as(staff, (tx) => queueMessage(tx, { ...scope(), userId: staff }, convId, { channel: "whatsapp", body: "Hello?" }))).rejects.toThrow("approved template");
    const [tpl] = await as(staff, (tx) => listTemplates(tx, subAccountId, { approvedOnly: true }));
    await expect(as(staff, (tx) => queueMessage(tx, { ...scope(), userId: staff }, convId, { channel: "whatsapp", template: { id: tpl!.id, params: ["Priya"] } }))).rejects.toThrow("every variable");
    const q = await as(staff, (tx) => queueMessage(tx, { ...scope(), userId: staff }, convId, { channel: "whatsapp", template: { id: tpl!.id, params: ["Priya", "braces"] } }));
    // Refresh synced the content from Meta's copy (no footer there).
    expect(q).toMatchObject({ body: "Hi Priya, thanks for your enquiry about braces.", template: { name: "enquiry_thanks", language: "en", params: ["Priya", "braces"] } });
    expect(await server((tx) => deliverMessage(tx, q!, { fetch: fakeMeta }))).toBe("sent");
    expect(calls.at(-1)!.body).toMatchObject({ type: "template", to: "919811122233", template: { name: "enquiry_thanks", language: { code: "en" }, components: [{ type: "body", parameters: [{ text: "Priya" }, { text: "braces" }] }] } });
  });

  it("broadcasts send an approved template to everyone with a phone number", async () => {
    await as(owner, (tx) => createContact(tx, scope(), { firstName: "Ravi", phone: "+91 98222 33344", tags: ["vip"] }));
    await as(owner, (tx) => createContact(tx, scope(), { firstName: "NoPhone", email: "np@example.com", tags: ["vip"] }));
    const id = await as(owner, (tx) => createBroadcast(tx, scope(), "Diwali offer"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, { name: "Diwali offer", channel: "whatsapp", template: null, subject: "", body: "", audience: { tags: ["vip"], excludeTags: [] } }));
    await expect(as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://app.test", null))).rejects.toThrow("approved template");
    await as(owner, (tx) =>
      saveBroadcast(tx, subAccountId, id, { name: "Diwali offer", channel: "whatsapp", template: { name: "made_in_meta", language: "hi", params: ["{{contact.first_name}}"], header: "", urlButtons: [{ index: 0, param: "diwali" }] }, subject: "", body: "", audience: { tags: ["vip"], excludeTags: [] } }),
    );
    expect(await as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://app.test", null))).toBe(1);
    expect(await runBroadcasts((fn) => server(fn), { fetch: fakeMeta })).toMatchObject({ claimed: 1, sent: 1 });
    expect(calls.at(-1)!.body).toMatchObject({ to: "919822233344", template: { name: "made_in_meta", language: { code: "hi" }, components: [{ type: "body", parameters: [{ text: "Ravi" }] }, { type: "button", sub_type: "url", index: "0", parameters: [{ text: "diwali" }] }] } });
  });

  it("deletes at Meta and here", async () => {
    const [tpl] = await as(owner, (tx) => listTemplates(tx, subAccountId));
    await server((tx) => deleteTemplateAtMeta(tx, tpl!, fakeMeta));
    expect(calls.at(-1)).toMatchObject({ method: "DELETE" });
    expect(calls.at(-1)!.url).toContain("name=enquiry_thanks&hsm_id=900");
    await expect(as(staff, (tx) => deleteTemplate(tx, subAccountId, tpl!.id))).rejects.toThrow("Only admins");
    await as(owner, (tx) => deleteTemplate(tx, subAccountId, tpl!.id));
    expect(await as(owner, (tx) => listTemplates(tx, subAccountId))).toHaveLength(1);
  });
});
