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
  linkMissing,
  STARTER_EMAIL_TEMPLATES,
  getWorkflow,
  sanitizeEmailHtml,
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

  it("a button or image still on the bare https:// placeholder is left out (the starter designs' buttons until their link is added)", () => {
    const welcome = STARTER_EMAIL_TEMPLATES.find((t) => t.key === "welcome")!.design;
    const html = renderEmailHtml(welcome, (s) => s, { subject: "Welcome" });
    expect(html).not.toContain("Get started");
    expect(html).not.toContain('href="https://"');
    expect(renderEmailText(welcome)).not.toContain("Get started");
    const linked = { ...welcome, blocks: welcome.blocks.map((b) => (b.type === "button" ? { ...b, url: "https://smile.example.com/start" } : b)) };
    expect(renderEmailHtml(linked, (s) => s, { subject: "Welcome" })).toContain('href="https://smile.example.com/start"');
    const image = { ...welcome, blocks: [{ id: "i", type: "image" as const, src: "https://", alt: "Banner", link: "", width: 100, align: "center" as const }] };
    expect(renderEmailHtml(image, (s) => s, { subject: "x" })).not.toContain("<img");
    expect([linkMissing("https://"), linkMissing(" "), linkMissing("https://a.in"), linkMissing("{{trigger_link.book}}"), linkMissing("tel:+919845012345")]).toEqual([true, true, false, false, false]);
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
    expect(m.html).toMatch(/Smile Dental<br>12 MG Road, Pune[\s\S]*Don't want these emails\? <a href="https:\/\/crm\.example\.test\/u\/[^"]+"/);
    expect(m.text).toMatch(/^Hi Asha <3[\s\S]+Don't want these emails\?\nUnsubscribe: https:\/\/crm\.example\.test\/u\/\S+$/);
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
  it("custom HTML broadcasts: cleaned when saved, merge tags filled (escaped), preheader and unsubscribe footer added", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await as(owner, (tx) => createContact(tx, scope, { firstName: "Meera <b>", email: "meera@example.com", tags: ["html"] }));
    const html = `<!DOCTYPE html><html><head><style>.x{color:red} @import url(evil.css); .y{background:url(javascript:alert(1))}</style></head>
      <body><table width="600" cellpadding="0"><tr><td style="color:#333;behavior:url(x.htc)" onclick="steal()">Hello {{contact.first_name | there}}</td></tr>
      <tr><td><a href="https://smile.example.com/?n={{contact.first_name}}" target="_blank">Book</a> <a href="javascript:alert(1)">bad</a></td></tr></table>
      <script>alert(1)</script><iframe src="https://evil.example"></iframe><img src="https://smile.example.com/a.png" alt="Logo"></body></html>`;
    const id = await as(owner, (tx) => createBroadcast(tx, scope, "HTML"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, { name: "HTML", subject: "Hi", body: "", design: { version: 1, kind: "html", html, preheader: "Inside: {{contact.first_name}}" }, audience: { tags: ["html"], excludeTags: [] } }));
    const saved = (await as(owner, (tx) => getBroadcast(tx, subAccountId, id)))!;
    const stored = saved.design && "html" in saved.design ? saved.design.html : "";
    expect(stored).not.toMatch(/script|onclick|iframe|javascript:|@import|behavior/i);
    expect(stored).toContain('<table width="600" cellpadding="0">');
    expect(stored).toContain("{{contact.first_name | there}}");
    expect(saved.body).toContain("Book (https://smile.example.com/?n={{contact.first_name}})");
    await as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://crm.example.test", null));
    expect(await runBroadcasts(run, { transport })).toMatchObject({ sent: 1 });
    const m = mails.at(-1)!;
    expect(m.html).toMatch(/^<!doctype html>/);
    expect(m.html).toContain("Hello Meera &lt;b&gt;");
    expect(m.html).toContain('href="https://smile.example.com/?n=Meera &lt;b&gt;"');
    expect(m.html).toContain('rel="noopener noreferrer"');
    expect(m.html).toMatch(/<body[^>]*><div style="display:none[^"]*">Inside: Meera &lt;b&gt;<\/div>/);
    expect(m.html).toMatch(/Don't want these emails\? <a href="https:\/\/crm\.example\.test\/u\/[^"]+"[\s\S]*<\/body><\/html>$/);
    expect(m.text).toMatch(/^Hello Meera <b>\n+Book \(https:\/\/smile\.example\.com\/\?n=Meera <b>\) bad\n+Logo[\s\S]+Unsubscribe: https:\/\/crm\.example\.test\/u\/\S+$/);
  });

  it("custom HTML automation steps are cleaned when the workflow is saved", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "HTML flow"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "HTML flow",
        trigger: { type: "tag_added", tag: "htmlflow" },
        steps: [{ id: "e", type: "send_email", subject: "Hey {{contact.first_name}}", body: "x", design: { version: 1, kind: "html", html: "<p onmouseover='x()'>Hi {{contact.first_name}}</p><script>x()</script>", preheader: "" } }],
      }),
    );
    const step = (await as(owner, (tx) => getWorkflow(tx, subAccountId, wf)))!.steps[0] as { body: string; design: { html: string } };
    expect(step.design.html).toBe("<p>Hi {{contact.first_name}}</p>");
    expect(step.body).toBe("Hi {{contact.first_name}}");
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await as(owner, (tx) => createContact(tx, scope, { firstName: "Kiran", email: "kiran@example.com", tags: ["htmlflow"] }));
    await runDueWorkflows(run, { transport });
    const m = mails.at(-1)!;
    expect(m).toMatchObject({ to: "kiran@example.com", subject: "Hey Kiran" });
    expect(m.html).toContain("<body style=\"margin:0;padding:0\"><p>Hi Kiran</p>");
    expect(m.html).toContain("Unsubscribe</a>");
  });
});

describe("custom HTML cleaning", () => {
  it("keeps email layout and drops anything that can run code", () => {
    const out = sanitizeEmailHtml(
      `<table bgcolor="#fff" cellspacing="0" onload="x()"><tr><td valign="top" style="padding:8px;-moz-binding:url(x)">A</td></tr></table>` +
        `<a href="vbscript:x">v</a><a href="mailto:hi@x.in">m</a><img src="data:image/png;base64,AAA"><img src="javascript:x"><form action="/x"><input name="a"></form>` +
        `<svg><script>x()</script></svg><div style="background:url('javascript:alert(1)');width:\\65 xpression(alert(1))">d</div><font color="red" face="Arial">f</font>`,
    );
    expect(out).toContain('<table bgcolor="#fff" cellspacing="0"><tr><td valign="top" style="padding:8px">A</td></tr></table>');
    expect(out).toContain("<a>v</a>");
    expect(out).toContain('<a href="mailto:hi@x.in">m</a>');
    expect(out).not.toMatch(/<img|<form|<input|<svg|script|javascript|xpression\(|onload/i);
    expect(out).toContain('<font color="red" face="Arial">f</font>');
  });

  it("full documents keep a doctype; fragments stay fragments", () => {
    expect(sanitizeEmailHtml("<html><body><p>x</p></body></html>")).toBe("<!doctype html>\n<html><body><p>x</p></body></html>");
    expect(sanitizeEmailHtml("<p>x</p>")).toBe("<p>x</p>");
  });

  it("the text version reads like the email", () => {
    const text = renderEmailText({
      version: 1,
      kind: "html",
      preheader: "",
      html: "<html><head><title>T</title><style>p{}</style></head><body><h1>Big &amp; bold</h1><p>Line one<br>line two</p><ul><li>One</li><li>Two</li></ul><a href='https://x.in'>https://x.in</a><!-- hidden --></body></html>",
    });
    expect(text).toBe("Big & bold\n\nLine one\nline two\n\n- One\n- Two\nhttps://x.in");
  });
});
