import { docVersions, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  appendToDoc,
  createAgency,
  createDoc,
  createSubAccount,
  deleteDocForever,
  DocConflictError,
  getDoc,
  listDocs,
  listDocVersions,
  nameCurrentDocVersion,
  restoreDocVersion,
  saveDoc,
  setDocBinned,
} from "../src";

/** docs/DOCS.md */
let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["docs"] });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("docs", () => {
  it("creates a doc from Markdown, named by its first heading, with a first version", async () => {
    const { id } = await as((tx) => createDoc(tx, scope(), { content: "# Landing page copy\n\nHello **world**.", format: "markdown" }));
    const doc = await as((tx) => getDoc(tx, subAccountId, id));
    expect(doc).toMatchObject({ title: "Landing page copy", html: "<h1>Landing page copy</h1><p>Hello <strong>world</strong>.</p>", text: "Landing page copy\nHello world.", revision: 1, source: "markdown", createdByName: "owner", updatedByName: "owner" });
    expect((await as((tx) => listDocVersions(tx, subAccountId, id))).map((v) => v.label)).toEqual(["Created"]);
    expect((await as((tx) => listDocs(tx, subAccountId, { query: "world" }))).map((d) => d.title)).toEqual(["Landing page copy"]);
    expect(await as((tx) => listDocs(tx, subAccountId, { query: "nothing like this" }))).toEqual([]);
  });

  it("saves with a revision check, refuses stale saves, and keeps one snapshot per person per 10 minutes", async () => {
    const { id } = await as((tx) => createDoc(tx, scope(), { title: "Notes" }));
    const a = await as((tx) => saveDoc(tx, scope(), id, { html: "<p>One</p>", baseRevision: 1 }));
    expect(a.revision).toBe(2);
    const b = await as((tx) => saveDoc(tx, scope(), id, { html: "<p>One two</p><script>x</script>", baseRevision: 2 }));
    expect(b.revision).toBe(3);
    expect((await as((tx) => getDoc(tx, subAccountId, id)))!.html).toBe("<p>One two</p>");
    // Same person within 10 minutes: one snapshot following the doc.
    let versions = await as((tx) => listDocVersions(tx, subAccountId, id));
    expect(versions.map((v) => [v.revision, v.createdByName])).toEqual([[3, "owner"]]);
    // A stale save is refused and changes nothing.
    const stale = await as((tx) => saveDoc(tx, scope(), id, { html: "<p>Old</p>", baseRevision: 2 })).catch((e) => e);
    expect(stale).toBeInstanceOf(DocConflictError);
    expect((stale as DocConflictError).revision).toBe(3);
    // Another person: a new snapshot, and they're the last editor. Nothing changed: no new revision.
    await as((tx) => saveDoc(tx, scope(member), id, { html: "<p>One two three</p>", baseRevision: 3 }), member);
    expect(await as((tx) => saveDoc(tx, scope(member), id, { html: "<p>One two three</p>" }), member)).toMatchObject({ revision: 4 });
    expect((await as((tx) => getDoc(tx, subAccountId, id)))!.updatedByName).toBe("member");
    versions = await as((tx) => listDocVersions(tx, subAccountId, id));
    expect(versions.map((v) => [v.revision, v.createdByName])).toEqual([[4, "member"], [3, "owner"]]);
    // An old snapshot (over 10 minutes) isn't followed: the next save starts a new one.
    await t.admin.update(docVersions).set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(docVersions.docId, id));
    await as((tx) => saveDoc(tx, scope(member), id, { title: "Notes v2" }), member);
    expect((await as((tx) => listDocVersions(tx, subAccountId, id))).length).toBe(3);
  });

  it("appends, names and restores versions (a restore can be undone)", async () => {
    const { id } = await as((tx) => createDoc(tx, scope(), { title: "Plan", content: "<p>Start</p>" }));
    await as((tx) => appendToDoc(tx, scope(), id, "## Next\n\n- a", "markdown"));
    expect((await as((tx) => getDoc(tx, subAccountId, id)))!.html).toBe("<p>Start</p><h2>Next</h2><ul><li>a</li></ul>");
    await as((tx) => nameCurrentDocVersion(tx, scope(), id, "Sent to client"));
    await as((tx) => saveDoc(tx, scope(), id, { html: "<p>Rewritten</p>" }));
    const named = (await as((tx) => listDocVersions(tx, subAccountId, id))).find((v) => v.label === "Sent to client")!;
    await as((tx) => restoreDocVersion(tx, scope(), id, named.id));
    expect((await as((tx) => getDoc(tx, subAccountId, id)))!.html).toBe("<p>Start</p><h2>Next</h2><ul><li>a</li></ul>");
    const labels = (await as((tx) => listDocVersions(tx, subAccountId, id))).map((v) => v.label);
    expect(labels[0]).toMatch(/^Restored from /);
    expect(labels).toContain("Before restore");
  });

  it("view-only people can't save; only docs.delete bins and deletes", async () => {
    const { id } = await as((tx) => createDoc(tx, scope(), { title: "Private" }));
    await expect(as((tx) => setDocBinned(tx, scope(member), id, true), member)).rejects.toThrow("Only people who can delete docs and sheets can delete or restore them.");
    await expect(as((tx) => deleteDocForever(tx, subAccountId, id))).rejects.toThrow("Delete the doc first (it moves to Archived), then delete it forever.");
    await as((tx) => setDocBinned(tx, scope(), id, true));
    expect((await as((tx) => listDocs(tx, subAccountId, { bin: true }))).map((d) => d.id)).toEqual([id]);
    await expect(as((tx) => saveDoc(tx, scope(), id, { html: "<p>x</p>" }))).rejects.toThrow("This doc is archived.");
    expect(await as((tx) => deleteDocForever(tx, subAccountId, id))).toEqual({ originalPath: null });
    expect(await as((tx) => getDoc(tx, subAccountId, id))).toBeNull();
    // A member without Docs sees nothing and can't create.
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(eq(subAccountMembers.userId, member));
    expect(await as((tx) => listDocs(tx, subAccountId), member)).toEqual([]);
    await expect(as((tx) => createDoc(tx, scope(member), { title: "x" }), member)).rejects.toThrow("You can't create docs in this client account.");
    await t.admin.update(subAccountMembers).set({ modules: ["docs"] }).where(eq(subAccountMembers.userId, member));
  });

  it("refuses docs over 2 MB", async () => {
    await expect(as((tx) => createDoc(tx, scope(), { content: `<p>${"x".repeat(2_100_000)}</p>` }))).rejects.toThrow("This document is too long");
  });
});
