import { beforeEach, describe, expect, it, vi } from "vitest";

// Files on a contact over MCP, with the core data functions and Storage replaced: the person's own checks run first,
// files are checked by their bytes, and a refused row removes the stored file again.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const C1 = "33333333-2222-4333-8444-555555555551";
const FILE = "44444444-2222-4333-8444-555555555555";
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF");
const calls: { name: string; args: unknown[] }[] = [];
let canAdd = true;
let addFails = false;
const row = (extra: Record<string, unknown> = {}) => ({
  id: FILE, contactId: C1, path: `${SUB}/${C1}/f/brief.pdf`, name: "brief.pdf", sizeBytes: PDF.length, mimeType: "application/pdf",
  createdAt: new Date("2026-12-15T05:00:00Z"), uploadedByName: "Asha", ...extra,
});
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    assertStorageRoom: async () => undefined,
    getContact: async (_tx: unknown, _s: string, id: string) => (id === C1 ? { id: C1 } : null),
    listContactFiles: async (...args: unknown[]) => {
      calls.push({ name: "listContactFiles", args });
      return [row()];
    },
    getContactFile: async (_tx: unknown, _s: string, id: string) => (id === FILE ? row() : null),
    canAddContactFile: async (...args: unknown[]) => {
      calls.push({ name: "canAddContactFile", args });
      return canAdd;
    },
    addContactFile: async (...args: unknown[]) => {
      calls.push({ name: "addContactFile", args });
      if (addFails) throw new Error("new row violates row-level security policy");
      const input = args[2] as { name: string; sizeBytes: number; mimeType: string; path: string };
      return row({ ...input, uploadedByName: "Asha" });
    },
    deleteContactFile: async (_tx: unknown, _s: string, id: string) => (id === FILE ? { path: row().path, contactId: C1 } : null),
  };
});

const { contactFileTools } = await import("../src/lib/mcp/tools-contact-files");

function setup(modules = ["contacts"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  const store = {
    put: async (...args: unknown[]) => void calls.push({ name: "put", args }),
    signedUrl: async (...args: unknown[]) => {
      calls.push({ name: "signedUrl", args });
      return "https://storage.example.test/signed";
    },
    remove: async (...args: unknown[]) => void calls.push({ name: "remove", args }),
  };
  const open = async (url: string) => {
    calls.push({ name: "download", args: [url] });
    return { name: "Proposal", mime: "", size: null, body: (async function* () {
      yield new Uint8Array(PDF);
    })(), cancel: () => undefined };
  };
  contactFileTools(tool, ctx as never, { store: () => store, storage: "supabase", r2: null, open });
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  canAdd = true;
  addFails = false;
});

describe("MCP contact files", () => {
  it("lists a contact's files with a link to each in the app", async () => {
    const res = (await setup()("list_contact_files")({ sub_account_id: SUB, contact_id: C1 })) as { files: Record<string, unknown>[] };
    expect(res.files[0]).toMatchObject({ id: FILE, name: "brief.pdf", type: "application/pdf", added_by: "Asha", url: `https://crm.example.test/s/${SUB}/contacts/${C1}/files/${FILE}` });
    await expect(setup()("list_contact_files")({ sub_account_id: SUB, contact_id: FILE })).rejects.toThrow(/No contact/);
    await expect(setup(["automations"])("list_contact_files")({ sub_account_id: SUB, contact_id: C1 })).rejects.toThrow();
  });

  it("gives a 10-minute link only after the person's own read found the file", async () => {
    const res = (await setup()("get_contact_file")({ sub_account_id: SUB, file_id: FILE })) as Record<string, unknown>;
    expect(res).toMatchObject({ link: "https://storage.example.test/signed", link_expires_in_seconds: 600 });
    // PDFs open in the browser, so no download name.
    expect(called("signedUrl")[0]!.args).toEqual([row().path, 600, undefined]);
    await expect(setup()("get_contact_file")({ sub_account_id: SUB, file_id: C1 })).rejects.toThrow(/No file/);
    expect(called("signedUrl")).toHaveLength(1);
  });

  it("stores a file checked by its bytes in the contact's folder, and records it as the person", async () => {
    const res = (await setup()("upload_contact_file")({ sub_account_id: SUB, contact_id: C1, url: "https://example.com/p" })) as Record<string, unknown>;
    expect(res).toMatchObject({ name: "Proposal.pdf", type: "application/pdf", size_bytes: PDF.length });
    const [path, data, type] = called("put")[0]!.args as [string, Buffer, string];
    expect(path).toMatch(new RegExp(`^${SUB}/${C1}/[0-9a-f-]{36}/Proposal\\.pdf$`));
    expect(data.equals(PDF)).toBe(true);
    expect(type).toBe("application/pdf");
    expect(called("addContactFile")[0]!.args[2]).toMatchObject({ contactId: C1, path, name: "Proposal.pdf", mimeType: "application/pdf" });
    // base64 too, with a name of the caller's choosing.
    await setup()("upload_contact_file")({ sub_account_id: SUB, contact_id: C1, base64: PDF.toString("base64"), name: "Signed contract" });
    expect((called("addContactFile")[1]!.args[2] as { name: string }).name).toBe("Signed contract.pdf");
  });

  it("refuses before storing anything when the person can't add files, or the file is a program or claims to be what it isn't", async () => {
    canAdd = false;
    await expect(setup()("upload_contact_file")({ sub_account_id: SUB, contact_id: C1, url: "https://example.com/p" })).rejects.toThrow(/can't add files/);
    expect(called("download")).toHaveLength(0);
    canAdd = true;
    await expect(setup()("upload_contact_file")({ sub_account_id: SUB, contact_id: C1, base64: Buffer.from("MZ").toString("base64"), name: "setup.exe" })).rejects.toThrow(/Programs and installers/);
    await expect(setup()("upload_contact_file")({ sub_account_id: SUB, contact_id: C1, base64: Buffer.from("<html></html>").toString("base64"), name: "contract.pdf" })).rejects.toThrow();
    await expect(setup()("upload_contact_file")({ sub_account_id: SUB, contact_id: C1 })).rejects.toThrow(/either url or base64/);
    expect(called("put")).toHaveLength(0);
  });

  it("removes the stored file again when recording it is refused", async () => {
    addFails = true;
    await expect(setup()("upload_contact_file")({ sub_account_id: SUB, contact_id: C1, url: "https://example.com/p" })).rejects.toThrow();
    const stored = called("put")[0]!.args[0];
    expect(called("remove")[0]!.args[0]).toEqual([stored]);
  });

  it("deletes the row as the person, then the file", async () => {
    expect(await setup()("delete_contact_file")({ sub_account_id: SUB, file_id: FILE })).toEqual({ ok: true });
    expect(called("remove")[0]!.args[0]).toEqual([row().path]);
    await expect(setup()("delete_contact_file")({ sub_account_id: SUB, file_id: C1 })).rejects.toThrow(/No file/);
    expect(called("remove")).toHaveLength(1);
  });
});
