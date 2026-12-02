import { withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
  createAgency,
  createBroadcast,
  createContact,
  createSubAccount,
  createWorkflow,
  emailDesignSchema,
  fillDesign,
  getBroadcast,
  inlineHtml,
  renderEmailHtml,
  renderEmailText,
  runBroadcasts,
  runDueWorkflows,
  saveBroadcast,
  saveEmailSettings,
  saveWorkflow,
  setWorkflowStatus,
  startBroadcast,
  type EmailDesign,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });

const design: EmailDesign = emailDesignSchema.parse({
  brandColor: "#e11d48",
  preheader: "Diwali offer inside",
  blocks: [
    { id: "h", type: "heading", text: "Hi {{contact.first_name | there}} <3", size: "large", align: "center" },
    { id: "t", type: "text", text: "**20% off** whitening.\nSee [our prices](https://smile.example.com/prices) or https://smile.example.com.", align: "left" },
    { id: "b", type: "button", label: "Book now", url: "https://smile.example.com/book?c={{contact.first_name}}", align: "center" },
    { id: "bad", type: "button", label: "Evil", url: "{{contact.first_name}}", align: "center" },
    { id: "i", type: "image", src: "https://smile.example.com/banner.png", alt: "Smiling patient", link: "https://smile.example.com", width: 80, align: "center" },
    { id: "d", type: "divider" },
    { id: "s", type: "spacer", height: 16 },
  ],
});

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await as(owner, (tx) => connectEmailChannel(tx, { agencyId, subAccountId, userId: owner }, { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  await as(owner, (tx) => saveEmailSettings(tx, subAccountId, { provider: "custom_smtp", physicalAddress: "12 MG Road, Pune" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("designed emails", () => {
  it("render to escaped, email-safe HTML and a readable text version", () => {
    const filled = fillDesign(design, (s) => s.replace(/\{\{\s*contact\.first_name[^}]*\}\}/g, "Asha"));
    const html = renderEmailHtml(filled, (s) => s, { subject: "Offer", footerHtml: "Footer here" });
    expect(html).toContain("Hi Asha &lt;3"); // escaped
    expect(html).toContain('<strong>20% off</strong> whitening.<br>');
    expect(html).toContain('<a href="https://smile.example.com/prices" style="color:#e11d48;text-decoration:underline">our prices</a>');
    expect(html).toContain('href="https://smile.example.com/book?c=Asha"');
    expect(html).not.toContain("Evil"); // a button whose link isn't a real URL is left out
    expect(html).toContain('<img src="https://smile.example.com/banner.png" alt="Smiling patient"');
    expect(html).toContain("Diwali offer inside");
    expect(html).toContain("Footer here");
    expect(html).toMatch(/background:#e11d48/);
    expect(inlineHtml('<script>x</script> [a](javascript:alert(1))', "#000")).not.toContain("<script>");
    expect(renderEmailText(filled)).toBe(
      "Hi Asha <3\n\n20% off whitening.\nSee our prices (https://smile.example.com/prices) or https://smile.example.com.\n\nBook now: https://smile.example.com/book?c=Asha\n\nSmiling patient: https://smile.example.com\n\n—",
    );
    expect(() => emailDesignSchema.parse({ blocks: [{ id: "x", type: "button", label: "x", url: "javascript:alert(1)" }] })).toThrow();
  });

  it("broadcasts send the design as HTML per contact, with the address and unsubscribe link in the HTML footer", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await as(owner, (tx) => createContact(tx, scope, { firstName: "Asha", email: "asha@example.com", tags: ["vip"] }));
    const id = await as(owner, (tx) => createBroadcast(tx, scope, "Diwali"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, { name: "Diwali", subject: "Diwali smiles, {{contact.first_name}}", body: "", design, audience: { tags: ["vip"], excludeTags: [] } }));
    const saved = (await as(owner, (tx) => getBroadcast(tx, subAccountId, id)))!;
    expect(saved.body).toContain("Book now: https://smile.example.com/book?c={{contact.first_name}}"); // text version kept with the draft
    await as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://crm.example.test", null));
    expect(await runBroadcasts(run, { transport })).toMatchObject({ sent: 1 });
    const m = mails.at(-1)!;
    expect(m.subject).toBe("Diwali smiles, Asha");
    expect(m.html).toContain("Hi Asha &lt;3");
    expect(m.html).toContain('href="https://smile.example.com/book?c=Asha"');
    expect(m.html).toMatch(/Smile Dental, 12 MG Road, Pune<br>Don't want these emails\? <a href="https:\/\/crm\.example\.test\/u\/[^"]+"/);
    expect(m.text).toMatch(/^Hi Asha <3[\s\S]+Don't want these emails\? Unsubscribe: https:\/\/crm\.example\.test\/u\/\S+$/);
    expect(m.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");

    // Switching back to plain text clears the design.
    const plain = await as(owner, (tx) => createBroadcast(tx, scope, "Plain"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, plain, { name: "Plain", subject: "x", body: "Hello", design: null, audience: { tags: [], excludeTags: [] } }));
    expect((await as(owner, (tx) => getBroadcast(tx, subAccountId, plain)))).toMatchObject({ body: "Hello", design: null });
  });

  it("automation emails can be designed too", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "Welcome"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, { name: "Welcome", trigger: { type: "tag_added", tag: "new" }, steps: [{ id: "e", type: "send_email", subject: "Welcome {{contact.first_name}}", body: renderEmailText(design), design }] }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await as(owner, (tx) => createContact(tx, scope, { firstName: "Ravi", email: "ravi@example.com", tags: ["new"] }));
    await runDueWorkflows(run, { transport });
    const m = mails.at(-1)!;
    expect(m).toMatchObject({ to: "ravi@example.com", subject: "Welcome Ravi" });
    expect(m.html).toContain("Hi Ravi &lt;3");
    expect(m.html).toContain("Unsubscribe</a>");
  });
});
