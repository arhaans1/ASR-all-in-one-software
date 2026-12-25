import { withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";
import { createAgency, createContact, createSubAccount, DOCUMENT_BLOCKS, documentSnapshot, renderDocumentPdf } from "@asr/core";

// The document tools' look (docs/DOCUMENTS.md "Styles") and visual blocks, against a real database.
vi.mock("server-only", () => ({}));
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const { documentTools } = await import("../src/lib/mcp/tools-documents");

type Tool = { description: string; input: z.ZodRawShape; run: (a: Record<string, unknown>) => Promise<unknown> };
const tools = new Map<string, Tool>();
let t: TestDb;
let sub: string;
let contactId: string;
/** Calls a tool the way the server does: its arguments checked first. */
const call = async <T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) => {
  const tool = tools.get(name)!;
  return (await tool.run(z.object(tool.input).parse({ sub_account_id: sub, ...args }))) as T;
};

beforeAll(async () => {
  t = await createTestDb();
  const owner = await t.createUser("owner@example.com");
  const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
  const agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media Pro" }));
  const scope = { agencyId, subAccountId: sub, userId: owner };
  contactId = (await as((tx) => createContact(tx, scope, { firstName: "Ishita", lastName: "Kaul", email: "ishita@client.test", phone: "+919811100011" }))).id;
  const tool = ((name: string, description: string, input: z.ZodRawShape, run: Tool["run"]) => void tools.set(name, { description, input, run })) as never;
  documentTools(tool, { userId: owner, origin: "https://crm.example.com", as, service: (fn: (tx: UserTx) => Promise<unknown>) => withService(t.admin, fn), account: async () => ({ scope }) } as never);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("MCP: how documents look", () => {
  it("explains every visual block where the text is written", () => {
    for (const name of ["create_document", "create_document_template"]) for (const b of DOCUMENT_BLOCKS) expect((tools.get(name)!.input.body as z.ZodType).description).toContain(`:::${b}`);
    for (const name of ["update_document", "update_document_template"]) expect((tools.get(name)!.input.body as z.ZodType).description).toContain(":::steps");
    for (const name of ["create_document", "update_document", "create_document_template", "update_document_template", "update_document_settings"])
      for (const f of ["style", "accent_color", "subtitle", "header_location"]) expect((tools.get(name)!.input[f] as z.ZodType).description).toBeTruthy();
  });

  it("account, document and template looks are set, read back and end up in the client's copy", async () => {
    await call("update_document_settings", { accent_color: "#D45B43", header_location: "Mumbai" });
    expect(await call("get_document_settings")).toMatchObject({ style: null, accentColor: "#d45b43", headerLocation: "Mumbai", subtitle: "for {{contact.name}}" });

    const body = ":::meta\nPrepared for: {{contact.name}}\n:::\n\n## How it works\n\n:::steps\n### Ads\n### Calls {highlight}\n:::";
    const { id } = await call<{ id: string }>("create_document", { kind: "proposal", contact_id: contactId, title: "CAM Funnel Proposal", gst_mode: "non_gst", lines: [{ name: "Funnel", qty: 1, unit_price: 150000 }], body });
    expect(await call("get_document", { document_id: id })).toMatchObject({ style: "editorial", accentColor: "#d45b43", headerLocation: "Mumbai", subtitle: "for {{contact.name}}", look: { style: null, accentColor: null, headerLocation: null } });
    await call("update_document", { document_id: id, style: "classic", accent_color: "0f766e", subtitle: "Growth plan for **{{contact.first_name}}**", header_location: "Pune" });
    expect(await call("get_document", { document_id: id })).toMatchObject({ body, look: { style: "classic", accentColor: "#0f766e", headerLocation: "Pune" } });
    await call("update_document", { document_id: id, style: null, accent_color: null });
    await call("send_document", { document_id: id, channel: "link" });
    const doc = (await withService(t.admin, (tx) => documentSnapshot(tx, id)))!;
    expect(doc).toMatchObject({ style: "editorial", accentColor: "#d45b43", headerLocation: "Pune", subtitle: "Growth plan for **Ishita**" });
    expect(doc.body).toContain("Prepared for: Ishita Kaul");
    expect((await renderDocumentPdf(doc)).subarray(0, 5).toString()).toBe("%PDF-");

    const template = { name: "CAM", title: "CAM Funnel Proposal", gst_mode: "non_gst", style: "classic", accent_color: "#112233", subtitle: "for {{contact.company_name}}", header_location: "Goa", body };
    const made = await call<{ id: string }>("create_document_template", { kind: "proposal", ...template });
    const [listed] = await call<Record<string, unknown>[]>("list_document_templates");
    expect(listed).toMatchObject({ style: "classic", accentColor: "#112233", subtitle: "for {{contact.company_name}}", headerLocation: "Goa" });
    await call("update_document_template", { template_id: made.id, ...template, accent_color: "#445566" });
    const from = await call<{ id: string }>("create_document", { kind: "proposal", template_id: made.id, contact_id: contactId, style: "editorial" });
    expect(await call("get_document", { document_id: from.id })).toMatchObject({ look: { style: "editorial", accentColor: "#445566", headerLocation: "Goa" } });
  });

  it("refuses a style or colour it doesn't know", async () => {
    await expect(call("update_document_settings", { style: "fancy" })).rejects.toThrow();
    await expect(call("update_document_settings", { accent_color: "red" })).rejects.toThrow(/#D45B43/);
  });
});
