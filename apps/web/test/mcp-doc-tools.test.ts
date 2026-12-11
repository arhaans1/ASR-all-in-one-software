import { createAgency, createSubAccount } from "@asr/core";
import { mediaFolders, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { comment, docx, image, para, run as wordRun } from "../../../packages/core/test/docx-fixture";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";

// The Docs MCP tools against a real database, as real people (row-level security applies): create from Markdown,
// read back as Markdown, update / append with a revision check, versions, bin and restore, and who may do what.
vi.mock("server-only", () => ({}));
const { docTools } = await import("../src/lib/mcp/tools-docs");

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  // A team member with Docs: docs.view and docs.edit (delete is sensitive). Made view-only below by a deny override.
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: viewer, role: "user", modules: ["docs"] });
});
afterAll(async () => {
  await t?.cleanup();
});

/** Storage as the MCP endpoint uses it (server key), in memory: the docs bucket's files and the doc-images bucket's. */
function fakeStorage(files: Map<string, Buffer>, images = new Map<string, Buffer>()) {
  return () => ({
    put: async (path: string, data: Buffer) => void files.set(path, data),
    remove: async (path: string) => void files.delete(path),
    putImage: async (path: string, data: Buffer) => (images.set(path, data), `https://files.example.test/doc-images/${path}`),
    removeImages: async (paths: string[]) => paths.forEach((p) => images.delete(p)),
    removeDocImages: async (sub: string, docId: string) => [...images.keys()].filter((p) => p.startsWith(`${sub}/${docId}/`)).forEach((p) => images.delete(p)),
  });
}

function setup(userId: string, permissions: string[], level = "admin", deps: Parameters<typeof docTools>[2] = { storage: () => null }) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId,
    origin: "https://crm.example.test",
    as: <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn),
    service: () => Promise.reject(new Error("not used")),
    account: async () => ({ level, modules: ["docs"], permissions, features: {}, scope: { agencyId, subAccountId, userId } }),
  };
  docTools(tool, ctx as never, deps);
  return (name: string) => tools.get(name)!;
}

describe("MCP doc tools", () => {
  it("pushes landing page copy in as an editable doc and reads it back as Markdown", async () => {
    const run = setup(owner, ["docs.view", "docs.edit", "docs.delete"]);
    const md = "# Smile Dental: new patient offer\n\nGet a **free check-up** this month.\n\n- [ ] Book online\n- [x] Call us\n\n| Plan | Price |\n| --- | --- |\n| Basic | ₹699 |";
    const made = (await run("create_doc")({ content: md })) as Record<string, unknown>;
    expect(made).toMatchObject({ created: true, title: "Smile Dental: new patient offer", revision: 1, source: "markdown", createdBy: "owner" });
    expect(made.url).toBe(`https://crm.example.test/s/${subAccountId}/docs/${made.id}`);
    const read = (await run("get_doc")({ doc_id: made.id })) as Record<string, unknown>;
    expect(read.content).toBe(md);
    expect(((await run("get_doc")({ doc_id: made.id, format: "html" })) as { content: string }).content).toContain('<ul data-type="taskList">');

    // Same title again: the doc is updated, not duplicated; a version of the old content is kept.
    const again = (await run("create_doc")({ title: "Smile Dental: new patient offer", content: "Updated copy." })) as Record<string, unknown>;
    expect(again).toMatchObject({ created: false, id: made.id, revision: 2 });
    expect(((await run("list_docs")({})) as { docs: unknown[] }).docs).toHaveLength(1);
    expect(((await run("create_doc")({ title: "Smile Dental: new patient offer", content: "x", on_existing: "new" })) as { created: boolean }).created).toBe(true);
  });

  it("appends, refuses stale revisions, keeps and restores versions, bins and restores", async () => {
    const run = setup(owner, ["docs.view", "docs.edit", "docs.delete"]);
    const made = (await run("create_doc")({ title: "FAQ", content: "<p>Q1</p>", format: "html" })) as { id: string };
    await run("update_doc")({ doc_id: made.id, content: "## More\n\nQ2", mode: "append" });
    expect(((await run("get_doc")({ doc_id: made.id })) as { content: string }).content).toBe("Q1\n\n## More\n\nQ2");
    await expect(run("update_doc")({ doc_id: made.id, content: "x", base_revision: 1 })).rejects.toThrow("Someone changed this doc since revision 1");
    await run("save_doc_version")({ doc_id: made.id, name: "Before rewrite" });
    await run("update_doc")({ doc_id: made.id, title: "FAQ v2", content: "All new", base_revision: 2 });
    const versions = ((await run("list_doc_versions")({ doc_id: made.id })) as { versions: { id: string; label: string | null }[] }).versions;
    const named = versions.find((v) => v.label === "Before rewrite")!;
    const restored = (await run("restore_doc_version")({ doc_id: made.id, version_id: named.id })) as Record<string, unknown>;
    expect(restored.title).toBe("FAQ");
    expect(((await run("get_doc")({ doc_id: made.id, format: "text" })) as { content: string }).content).toBe("Q1\nMore\nQ2");
    // Moving to a Library folder: only a folder of this account; null takes it out of folders.
    const [box] = await t.admin.insert(mediaFolders).values({ agencyId, subAccountId, name: "Copy" }).returning();
    await run("update_doc")({ doc_id: made.id, folder_id: box!.id });
    expect(((await run("list_docs")({ folder_id: box!.id })) as { docs: { id: string }[] }).docs.map((d) => d.id)).toEqual([made.id]);
    await expect(run("update_doc")({ doc_id: made.id, folder_id: "00000000-0000-4000-8000-000000000000" })).rejects.toThrow("That Library folder doesn't exist");
    await run("update_doc")({ doc_id: made.id, folder_id: null });
    expect(((await run("list_docs")({ folder_id: box!.id })) as { docs: unknown[] }).docs).toEqual([]);
    expect(await run("delete_doc")({ doc_id: made.id })).toEqual({ inBin: true, id: made.id });
    expect(((await run("list_docs")({ in_bin: true })) as { docs: { id: string }[] }).docs.map((d) => d.id)).toContain(made.id);
    expect(await run("restore_doc")({ doc_id: made.id })).toMatchObject({ inBin: false });
    await run("delete_doc")({ doc_id: made.id });
    expect(await run("delete_doc")({ doc_id: made.id, forever: true })).toEqual({ deleted: true, id: made.id });
  });

  it("people who can only read can't write, and only docs.delete bins", async () => {
    const view = setup(viewer, ["docs.view"], "user");
    await expect(view("create_doc")({ content: "x" })).rejects.toThrow("You can read docs in this client account but not write them.");
    const editor = setup(viewer, ["docs.view", "docs.edit"], "user");
    const made = (await editor("create_doc")({ title: "Member notes", content: "hi" })) as { id: string; createdBy: string };
    expect(made.createdBy).toBe("viewer");
    await expect(editor("delete_doc")({ doc_id: made.id })).rejects.toThrow("Only people who can delete docs can do that.");
  });

  it("comments: on quoted text (highlighted) or the whole doc, replies, resolve, edit, delete; survive a Markdown rewrite", async () => {
    const run = setup(owner, ["docs.view", "docs.edit", "docs.delete"]);
    const member = setup(viewer, ["docs.view", "docs.edit"], "user");
    const doc = (await run("create_doc")({ title: "Offer copy", content: "# Offer\n\nGet a **free check-up** this month." })) as { id: string };
    const c = (await run("add_doc_comment")({ doc_id: doc.id, body: "Free for everyone?", quote: "free check-up" })) as Record<string, unknown>;
    expect(c).toMatchObject({ added: true, quote: "free check-up", textStillInDoc: true, by: "owner", resolved: false });
    expect(((await run("get_doc")({ doc_id: doc.id, format: "html" })) as { content: string }).content).toContain(`<strong><span data-comment="${c.id}">free check-up</span></strong>`);
    await expect(run("add_doc_comment")({ doc_id: doc.id, body: "x", quote: "not in the doc" })).rejects.toThrow("isn't in the doc");
    const whole = (await member("add_doc_comment")({ doc_id: doc.id, body: "Looks good" })) as { id: string; onWholeDoc: boolean };
    expect(whole.onWholeDoc).toBe(true);

    const replied = (await member("reply_doc_comment")({ comment_id: c.id, body: "New patients only" })) as { thread: { replies: { body: string; by: string }[] } };
    expect(replied.thread.replies).toEqual([expect.objectContaining({ body: "New patients only", by: "viewer" })]);
    expect(((await run("resolve_doc_comment")({ comment_id: c.id })) as { thread: { resolved: boolean; resolvedBy: string } }).thread).toMatchObject({ resolved: true, resolvedBy: "owner" });
    expect(((await run("list_doc_comments")({ doc_id: doc.id, include_resolved: false })) as { threads: { id: string }[] }).threads.map((t) => t.id)).toEqual([whole.id]);
    await run("resolve_doc_comment")({ comment_id: c.id, resolved: false });
    await expect(run("edit_doc_comment")({ comment_id: whole.id, body: "Hijack" })).rejects.toThrow("only edit your own");
    expect(((await member("edit_doc_comment")({ comment_id: whole.id, body: "Looks great" })) as { thread: { body: string; edited: boolean } }).thread).toMatchObject({ body: "Looks great", edited: true });

    // The copy is rewritten in Markdown (no highlights): the comment finds its text again.
    await run("update_doc")({ doc_id: doc.id, content: "# Offer\n\nBook a free check-up today." });
    const threads = ((await run("list_doc_comments")({ doc_id: doc.id })) as { threads: { id: string; textStillInDoc: boolean | null }[] }).threads;
    expect(threads.find((t) => t.id === c.id)!.textStillInDoc).toBe(true);
    // The member can't delete the owner's thread; the owner (docs.delete) deletes the member's.
    await expect(member("delete_doc_comment")({ comment_id: c.id })).rejects.toThrow("only delete your own");
    expect(await run("delete_doc_comment")({ comment_id: whole.id })).toMatchObject({ deleted: true, threadDeleted: true });
    expect(await run("delete_doc_comment")({ comment_id: c.id })).toMatchObject({ deleted: true });
    expect(((await run("get_doc")({ doc_id: doc.id, format: "html" })) as { content: string }).content).toBe("<h1>Offer</h1><p>Book a free check-up today.</p>");
    // Comments off: nobody adds more; a member can't switch them.
    await expect(setup(viewer, ["docs.view"], "user")("set_doc_commenting")({ doc_id: doc.id, allow: true })).rejects.toThrow("can read docs");
    await run("set_doc_commenting")({ doc_id: doc.id, allow: false });
    await expect(member("add_doc_comment")({ doc_id: doc.id, body: "More" })).rejects.toThrow("Comments are off");
  });

  it("imports Word files and Google Docs (link or base64) with their comments, keeps the file, and deletes it with the doc", async () => {
    const files = new Map<string, Buffer>();
    const storage = fakeStorage(files);
    const downloads: string[] = [];
    const file = await docx({
      title: "Launch plan",
      body: para(wordRun("Week 1", "<w:b/>")) + para(`<w:commentRangeStart w:id="0"/>${wordRun("Run the webinar")}<w:commentRangeEnd w:id="0"/>`),
      comments: comment("0", "Asha", "Which date?", "C0"),
    });
    const download = async (url: string) => (downloads.push(url), { data: file, name: "Launch plan.docx" });
    const run = setup(owner, ["docs.view", "docs.edit", "docs.delete"], "admin", { storage, download });

    const fromGoogle = (await run("import_docx")({ url: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit" })) as Record<string, unknown>;
    expect(downloads).toEqual(["https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/export?format=docx"]);
    expect(fromGoogle).toMatchObject({ created: true, title: "Launch plan", source: "google_doc", commentsImported: 1, warnings: [] });
    const kept = fromGoogle.originalFile as { name: string; downloadUrl: string };
    expect(kept).toEqual({ name: "Launch plan.docx", downloadUrl: `https://crm.example.test/s/${subAccountId}/docs/${fromGoogle.id}/original` });
    expect([...files.keys()]).toEqual([expect.stringMatching(new RegExp(`^${subAccountId}/[0-9a-f-]{36}/Launch-plan\\.docx$`))]);
    expect(((await run("get_doc")({ doc_id: fromGoogle.id })) as { content: string }).content).toBe("**Week 1**\n\nRun the webinar");
    const comments = (await run("list_doc_comments")({ doc_id: fromGoogle.id })) as { threads: { body: string; quote: string; textStillInDoc: boolean }[] };
    expect(comments.threads).toMatchObject([{ body: "Asha (Google Docs): Which date?", quote: "Run the webinar", textStillInDoc: true }]);

    // base64 with a title; without file storage the doc still comes in (with a warning).
    const plain = setup(owner, ["docs.view", "docs.edit"]);
    const b64 = (await plain("import_docx")({ base64: file.toString("base64"), title: "Plan copy", file_name: "plan.docx" })) as Record<string, unknown>;
    expect(b64).toMatchObject({ title: "Plan copy", source: "docx", originalFile: null, warnings: ["The Word file wasn't kept (file storage isn't set up on this server)."] });
    await expect(plain("import_docx")({ base64: Buffer.from("not a doc").toString("base64") })).rejects.toThrow("isn't a Word document");
    await expect(plain("import_docx")({})).rejects.toThrow("either url or base64");
    await expect(setup(viewer, ["docs.view"], "user")("import_docx")({ base64: file.toString("base64") })).rejects.toThrow("can read docs");

    // Deleting the doc for good removes the kept file.
    await run("delete_doc")({ doc_id: fromGoogle.id });
    await run("delete_doc")({ doc_id: fromGoogle.id, forever: true });
    expect(files.size).toBe(0);
  });

  it("stores images (data: in the content, and in Word files) as image files, and removes them with the doc", async () => {
    const files = new Map<string, Buffer>();
    const images = new Map<string, Buffer>();
    const run = setup(owner, ["docs.view", "docs.edit", "docs.delete"], "admin", { storage: fakeStorage(files, images) });
    const png = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#0a7" } }).png().toBuffer();
    const dataUrl = `data:image/png;base64,${png.toString("base64")}`;
    const folder = (id: string) => new RegExp(`^https://files\\.example\\.test/doc-images/${subAccountId}/${id}/[0-9a-f-]{36}\\.webp$`);
    const srcs = async (id: string) => [...((await run("get_doc")({ doc_id: id, format: "html" })) as { content: string }).content.matchAll(/src="([^"]+)"/g)].map((m) => m[1]!);

    // Markdown with the same image twice: stored once, both point at it.
    const made = (await run("create_doc")({ title: "With images", content: `# With images\n\n![Logo](${dataUrl})\n\n![Again](${dataUrl})` })) as { id: string; source: string };
    expect(made.source).toBe("markdown");
    expect(images.size).toBe(1);
    const [first, second] = await srcs(made.id);
    expect(first).toMatch(folder(made.id));
    expect(second).toBe(first);
    expect((await sharp([...images.values()][0]!).metadata()).format).toBe("webp");

    // update_doc (append) stores new ones in the same doc's folder; not a doc of this account: refused.
    await run("update_doc")({ doc_id: made.id, content: `<p><img src="${dataUrl}" alt="x"></p>`, format: "html", mode: "append" });
    expect(images.size).toBe(2);
    expect((await srcs(made.id)).every((src) => folder(made.id).test(src))).toBe(true);
    await expect(run("update_doc")({ doc_id: "00000000-0000-4000-8000-000000000000", content: `![x](${dataUrl})` })).rejects.toThrow("No doc with that id");
    expect(images.size).toBe(2);

    // A Word file's images go to the new doc's folder; nothing stays inside the doc.
    const file = await docx({ body: para(wordRun("Logo below")) + para(image("rIdI")), png });
    const imported = (await run("import_docx")({ base64: file.toString("base64"), file_name: "Logo.docx" })) as { id: string };
    expect(await srcs(imported.id)).toEqual([expect.stringMatching(folder(imported.id))]);
    expect(images.size).toBe(3);

    // Someone who can't write docs stores nothing.
    await expect(setup(viewer, ["docs.view"], "user", { storage: fakeStorage(files, images) })("create_doc")({ content: `![x](${dataUrl})` })).rejects.toThrow("can read docs");
    expect(images.size).toBe(3);

    // Deleting for good removes the doc's images (and only its own).
    await run("delete_doc")({ doc_id: made.id });
    await run("delete_doc")({ doc_id: made.id, forever: true });
    expect([...images.keys()].every((p) => p.startsWith(`${subAccountId}/${imported.id}/`))).toBe(true);
    expect(images.size).toBe(1);
  });

  it("exports a doc as Word, PDF or Markdown", async () => {
    const run = setup(owner, ["docs.view", "docs.edit"], "admin", { storage: () => null, download: () => Promise.reject(new Error("offline")) });
    const doc = (await run("create_doc")({ title: "Export me", content: "# Export me\n\nPrice: **₹699**" })) as { id: string };
    const word = (await run("export_doc")({ doc_id: doc.id, format: "docx" })) as Record<string, string | number>;
    expect(word).toMatchObject({ fileName: "Export me.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", downloadUrl: `https://crm.example.test/s/${subAccountId}/docs/${doc.id}/export?format=docx` });
    expect(Buffer.from(word.base64 as string, "base64").subarray(0, 2).toString()).toBe("PK");
    const pdf = (await run("export_doc")({ doc_id: doc.id, format: "pdf" })) as Record<string, string | number>;
    expect([pdf.fileName, Buffer.from(pdf.base64 as string, "base64").subarray(0, 5).toString()]).toEqual(["Export me.pdf", "%PDF-"]);
    expect(((await run("export_doc")({ doc_id: doc.id, format: "markdown" })) as { content: string }).content).toBe("# Export me\n\nPrice: **₹699**");
    // Anyone who can read the doc can export it.
    expect(((await setup(viewer, ["docs.view"], "user")("export_doc")({ doc_id: doc.id, format: "pdf" })) as { fileName: string }).fileName).toBe("Export me.pdf");
  });
});
