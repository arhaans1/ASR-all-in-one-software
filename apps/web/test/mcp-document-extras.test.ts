import { beforeEach, describe, expect, it, vi } from "vitest";

// Deleting draft documents, the Signers card and taking back a recorded payment, with the core functions replaced:
// documents of other accounts are refused, links appear once the document is out, and sends go through deliverMessage.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const DOC = "22222222-2222-4333-8444-555555555555";
const SIGNER = "33333333-2222-4333-8444-555555555555";
const CONTACT = "44444444-2222-4333-8444-555555555555";
const OTHER = "55555555-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
const rec =
  (name: string, out?: unknown) =>
  async (...args: unknown[]) => {
    calls.push({ name, args });
    return out;
  };
let status = "draft";
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getDocument: async (_tx: unknown, _s: string, id: string) => (id === DOC ? { id: DOC, status, client: { name: "Asha" }, placeOfSupply: "29" } : null),
    deleteDocument: rec("deleteDocument"),
    listDocumentSigners: async () => [{ id: SIGNER, contactId: CONTACT, name: "Ravi", email: "r@example.test", phone: null, signedAt: null, signerName: null, signature: null }],
    addDocumentSigner: rec("addDocumentSigner", SIGNER),
    removeDocumentSigner: rec("removeDocumentSigner"),
    sendToSigner: rec("sendToSigner", { link: "https://crm.example.test/doc/t", queued: { id: "m1" } }),
    deliverMessage: rec("deliverMessage", "sent"),
    removeDocumentPayment: rec("removeDocumentPayment"),
    clearDocumentPayment: rec("clearDocumentPayment"),
    refreshDocumentClient: rec("refreshDocumentClient"),
    signerLink: (origin: string, id: string) => `${origin}/doc/tok-${id}`,
  };
});

const { documentExtraTools } = await import("../src/lib/mcp/tools-document-extras");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    audience: async () => ({ links: "https://crm.example.test", pages: null, app: "https://crm.example.test", own: false }),
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({ service: true }),
    account: async () => ({ level: "admin", modules: ["payments"], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  documentExtraTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  status = "draft";
});

describe("MCP document extras", () => {
  it("deletes drafts only, of this account", async () => {
    await setup()("delete_document")({ document_id: DOC });
    expect(called("deleteDocument")[0]!.args.slice(1)).toEqual([SUB, DOC]);
    await expect(setup()("delete_document")({ document_id: OTHER })).rejects.toThrow(/No document/);
    status = "sent";
    await expect(setup()("delete_document")({ document_id: DOC })).rejects.toThrow(/void_document/);
  });

  it("lists signers with their links once the document is out", async () => {
    const draft = (await setup()("list_document_signers")({ document_id: DOC })) as { link: string | null }[];
    expect(draft[0]!.link).toBeNull();
    status = "sent";
    const sent = (await setup()("list_document_signers")({ document_id: DOC })) as { link: string }[];
    expect(sent[0]!.link).toMatch(/^https:\/\/crm\.example\.test\/doc\//);
  });

  it("adds and removes signers", async () => {
    await setup()("add_document_signer")({ document_id: DOC, contact_id: CONTACT });
    expect(called("addDocumentSigner")[0]!.args.slice(1)).toEqual([{ agencyId: "a", subAccountId: SUB }, DOC, CONTACT]);
    await setup()("remove_document_signer")({ document_id: DOC, signer_id: SIGNER });
    expect(called("removeDocumentSigner")[0]!.args.slice(1)).toEqual([SUB, DOC, SIGNER]);
    await expect(setup()("remove_document_signer")({ document_id: DOC, signer_id: OTHER })).rejects.toThrow(/No signer/);
  });

  it("sends a signer their link and delivers it as the service", async () => {
    expect(await setup()("send_document_to_signer")({ document_id: DOC, signer_id: SIGNER, channel: "email" })).toEqual({ link: "https://crm.example.test/doc/t", status: "sent" });
    expect(called("deliverMessage")[0]!.args).toEqual([{ service: true }, { id: "m1" }]);
  });

  it("removes a recorded payment", async () => {
    await setup()("remove_document_payment")({ document_id: DOC, payment_id: OTHER });
    expect(called("removeDocumentPayment")[0]!.args.slice(1)).toEqual([SUB, DOC, OTHER]);
  });

  it("clears an old-style payment and refreshes the client, for this account's documents only", async () => {
    await setup()("clear_document_payment")({ document_id: DOC });
    expect(called("clearDocumentPayment")[0]!.args.slice(1)).toEqual([SUB, DOC]);
    expect(await setup()("refresh_document_client")({ document_id: DOC })).toEqual({ ok: true, client: { name: "Asha" }, placeOfSupply: "29" });
    expect(called("refreshDocumentClient")[0]!.args.slice(1)).toEqual([SUB, DOC]);
    await expect(setup()("clear_document_payment")({ document_id: OTHER })).rejects.toThrow(/No document/);
    await expect(setup()("refresh_document_client")({ document_id: OTHER })).rejects.toThrow(/No document/);
    expect(called("clearDocumentPayment")).toHaveLength(1);
    expect(called("refreshDocumentClient")).toHaveLength(1);
  });
});
