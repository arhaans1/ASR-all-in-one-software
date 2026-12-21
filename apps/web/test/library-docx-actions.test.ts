import { UserFacingError } from "@asr/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { docx, para, run } from "../../../packages/core/test/docx-fixture";

// The Library's Word preview and "Open in Docs" (docs/ONBOARDING-REVAMP.md §4 "Word files"), with the session, the
// file store and the doc import replaced: the file is read only after the person's own read of its row, the real
// converter makes the preview, and "Open in Docs" needs Docs edit rights and keeps the file's folder.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const SUB = "11111111-2222-4333-8444-555555555555";
const FOLDER = "22222222-2222-4333-8444-555555555555";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
type Row = { id: string; name: string; mime: string; sizeBytes: number; bucket: string; storage: string; path: string; folderId: string | null };
const state: { file: Row | null; bytes: Uint8Array | null; docsEdit: boolean; reads: string[]; imports: unknown[] } = { file: null, bytes: null, docsEdit: true, reads: [], imports: [] };

vi.mock("@asr/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/core")>()),
  getLibraryFile: async (tx: { as: string }, sub: string, id: string) => (state.reads.push(`${tx.as}:${sub}:${id}`), state.file),
}));
vi.mock("@/lib/session", () => ({
  asUser: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({ as: "user" }),
  requireMediaLibrary: async () => ({ agency: { id: "agency" }, userId: "me" }),
}));
vi.mock("@/lib/library-storage", () => ({
  readFile: async (kind: string, storage: string, path: string) => (state.reads.push(`read:${kind}:${storage}:${path}`), state.bytes),
}));
vi.mock("@/app/s/[subAccountId]/docs/access", () => ({
  access: async (sub: string) => {
    if (!state.docsEdit) throw new UserFacingError("You can view docs here but not edit them.");
    return { agencyId: "agency", subAccountId: sub, userId: "me" };
  },
}));
vi.mock("@/lib/docs-import", () => ({
  importWordFile: async (scope: unknown, got: { data: Buffer; name: string; source: string }, folderId: string | null) => {
    state.imports.push({ scope, name: got.name, source: got.source, bytes: got.data.length, folderId });
    return "33333333-2222-4333-8444-555555555555";
  },
}));

const { previewDocxAction, openInDocsAction } = await import("../src/app/library-docx-actions");

const wordFile = async () =>
  docx({
    body: [
      para(run("Welcome pack"), "Heading1"),
      para(`${run("Read ")}${run("this", "<w:b/>")}${run(" first.")}`),
      `<w:tbl><w:tr><w:tc>${para(run("Week"))}</w:tc><w:tc>${para(run("Topic"))}</w:tc></w:tr></w:tbl>`,
      // Sanitized away: no scripts reach the preview.
      para(run("&lt;script&gt;alert(1)&lt;/script&gt;")),
    ].join(""),
  });

function file(over: Partial<Row> = {}): Row {
  return { id: "f1", name: "Welcome pack.docx", mime: DOCX, sizeBytes: 20_000, bucket: "library", storage: "supabase", path: `${SUB}/docs/welcome.docx`, folderId: FOLDER, ...over };
}

describe("Library Word files", () => {
  beforeEach(async () => {
    state.file = file();
    state.bytes = new Uint8Array(await wordFile());
    state.docsEdit = true;
    state.reads = [];
    state.imports = [];
  });

  it("previews a .docx as sanitized HTML, reading it only after the person's own read of the row", async () => {
    const res = await previewDocxAction(SUB, "f1");
    expect("error" in res).toBe(false);
    const html = (res as { data: { html: string } }).data.html;
    expect(html).toContain("<h1>Welcome pack</h1>");
    expect(html).toContain("<strong>this</strong>");
    expect(html).toContain("<table>");
    expect(html).not.toMatch(/<script/i);
    expect(state.reads).toEqual([`user:${SUB}:f1`, `read:library:supabase:${SUB}/docs/welcome.docx`]);
  });

  it("previews by name when the type is generic, and refuses other files", async () => {
    state.file = file({ mime: "application/octet-stream" });
    expect("error" in (await previewDocxAction(SUB, "f1"))).toBe(false);
    state.file = file({ name: "deck.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
    expect(await previewDocxAction(SUB, "f1")).toEqual({ error: "Only Word files (.docx) can be shown or opened in Docs." });
    state.file = null;
    expect(await previewDocxAction(SUB, "f1")).toEqual({ error: "That file isn't in this Library." });
  });

  it("says clearly when a file is too big, damaged, or an old .doc, without reading big files", async () => {
    state.file = file({ sizeBytes: 11 * 1024 * 1024 });
    expect(await previewDocxAction(SUB, "f1")).toEqual({ error: "This Word file is over 10 MB, too big to show here." });
    expect(state.reads).toEqual([`user:${SUB}:f1`]);
    state.file = file();
    state.bytes = new Uint8Array(Buffer.from("PK\u0003\u0004 not really a zip"));
    expect(await previewDocxAction(SUB, "f1")).toEqual({ error: "This Word file couldn't be shown here. It may be damaged." });
    state.bytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]);
    expect(await previewDocxAction(SUB, "f1")).toEqual({ error: "This is an old Word file (.doc), which can't be shown here." });
    state.bytes = null;
    expect(await previewDocxAction(SUB, "f1")).toEqual({ error: "Couldn't read this file. Please try again." });
  });

  it("opens a .docx in Docs in the same folder and says where the doc is", async () => {
    const res = await openInDocsAction(SUB, "f1");
    expect(res).toEqual({ ok: true, data: { id: "33333333-2222-4333-8444-555555555555", url: `/s/${SUB}/docs/33333333-2222-4333-8444-555555555555` } });
    expect(state.imports).toEqual([{ scope: { agencyId: "agency", subAccountId: SUB, userId: "me" }, name: "Welcome pack.docx", source: "docx", bytes: state.bytes!.length, folderId: FOLDER }]);
  });

  it("keeps unfiled files unfiled and gives a generic name its .docx", async () => {
    state.file = file({ folderId: null, name: "Notes", mime: DOCX });
    await openInDocsAction(SUB, "f1");
    expect(state.imports).toMatchObject([{ name: "Notes.docx", folderId: null }]);
  });

  it("needs Docs edit rights, and refuses other files, before reading anything", async () => {
    state.docsEdit = false;
    expect(await openInDocsAction(SUB, "f1")).toEqual({ error: "You can view docs here but not edit them." });
    expect(state.reads).toEqual([]);
    state.docsEdit = true;
    state.file = file({ name: "sheet.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    expect(await openInDocsAction(SUB, "f1")).toEqual({ error: "Only Word files (.docx) can be shown or opened in Docs." });
    expect(state.imports).toEqual([]);
  });
});
