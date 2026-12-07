import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  blankSection,
  createAgency,
  createGlobalSection,
  createPage,
  createSubAccount,
  deleteGlobalSection,
  emptyPage,
  getPage,
  listGlobalSections,
  publishPage,
  renameGlobalSection,
  savePageContent,
  type PageContent,
  type StoredSection,
} from "../src";

/** docs/FUNNELS.md "Global sections" */
let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

function page(heading: string): PageContent {
  const base = emptyPage();
  return { ...base, sections: [{ ...blankSection("hero"), heading, id: "hero" } as StoredSection, { ...blankSection("footer"), id: "foot" } as StoredSection] };
}
const footerOf = async (id: string, live = false) => {
  const p = await as((tx) => getPage(tx, subAccountId, id));
  const c = (live ? p!.publishedContent : p!.content) as PageContent;
  return c.sections.find((s) => s.type === "footer") as StoredSection & { body?: string };
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("global sections", () => {
  it("shares a section between pages: edits change every draft, publishing changes live pages", async () => {
    const a = await as((tx) => createPage(tx, scope(), { title: "Home", content: page("Home") }));
    const b = await as((tx) => createPage(tx, scope(), { title: "About", slug: "about", content: page("About") }));
    await as((tx) => publishPage(tx, subAccountId, b.id));

    const gid = await as((tx) => createGlobalSection(tx, scope(), a.id, "foot", "Site footer"));
    expect((await footerOf(a.id)).globalId).toBe(gid);
    await expect(as((tx) => createGlobalSection(tx, scope(), a.id, "foot", "Again"))).rejects.toThrow("already a global section");
    await expect(as((tx) => createGlobalSection(tx, scope(), a.id, "missing", "X"))).rejects.toThrow("Save the page first");

    // Page B uses it (as the editor's "Add section" does: a copy with the link).
    const pb = (await as((tx) => getPage(tx, subAccountId, b.id)))!;
    const g = (await as((tx) => listGlobalSections(tx, subAccountId)))[0]!;
    expect(g).toMatchObject({ id: gid, name: "Site footer", type: "footer", label: expect.any(String), pageCount: 1 });
    await as((tx) => savePageContent(tx, subAccountId, b.id, { ...pb.content, sections: [...pb.content.sections.filter((s) => s.type !== "footer"), { ...g.section, id: "b-foot", globalId: gid } as StoredSection] }));
    expect((await as((tx) => listGlobalSections(tx, subAccountId)))[0]!.pageCount).toBe(2);

    // Edit it on page A: the global section and B's draft change; B's live page waits for a publish.
    const pa = (await as((tx) => getPage(tx, subAccountId, a.id)))!;
    const edited = pa.content.sections.map((s) => (s.globalId === gid ? ({ ...s, body: "Open every day" } as StoredSection) : s));
    await as((tx) => savePageContent(tx, subAccountId, a.id, { ...pa.content, sections: edited }, { editedGlobals: [gid] }));
    expect((await footerOf(b.id)).body).toBe("Open every day");
    expect((await footerOf(b.id)).id).toBe("b-foot");
    expect((await footerOf(b.id, true)).globalId).toBeUndefined(); // B was published before it had the section
    // Publish A: B's live version gets it only if it has the global section live; publish B first, then edit again.
    await as((tx) => publishPage(tx, subAccountId, b.id));
    expect((await footerOf(b.id, true)).body).toBe("Open every day");
    const pa2 = (await as((tx) => getPage(tx, subAccountId, a.id)))!;
    await as((tx) => savePageContent(tx, subAccountId, a.id, { ...pa2.content, sections: pa2.content.sections.map((s) => (s.globalId === gid ? ({ ...s, body: "Closed Sundays" } as StoredSection) : s)) }, { editedGlobals: [gid] }));
    expect((await footerOf(b.id, true)).body).toBe("Open every day");
    await as((tx) => publishPage(tx, subAccountId, a.id));
    expect((await footerOf(b.id, true)).body).toBe("Closed Sundays");

    // A stale editor on B (opened before the edit) saving other changes doesn't undo it; its copy comes back fresh.
    const stale = { ...pb.content, sections: [...pb.content.sections.filter((s) => s.type !== "footer").map((s) => ({ ...s, heading: "About us" }) as StoredSection), { ...g.section, id: "b-foot", globalId: gid } as StoredSection] };
    const res = await as((tx) => savePageContent(tx, subAccountId, b.id, stale, { editedGlobals: [] }));
    expect(res.sections?.find((s) => s.globalId === gid)).toMatchObject({ body: "Closed Sundays", id: "b-foot" });
    expect((await footerOf(a.id)).body).toBe("Closed Sundays");
    expect((await footerOf(b.id)).body).toBe("Closed Sundays");

    // Without a list (the AI connector), a changed copy counts as an edit.
    const pb3 = (await as((tx) => getPage(tx, subAccountId, b.id)))!;
    await as((tx) => savePageContent(tx, subAccountId, b.id, { ...pb3.content, sections: pb3.content.sections.map((s) => (s.globalId === gid ? ({ ...s, body: "From the connector" } as StoredSection) : s)) }));
    expect((await footerOf(a.id)).body).toBe("From the connector");

    // Others can't see or change it.
    expect(await as((tx) => listGlobalSections(tx, subAccountId), stranger)).toEqual([]);
    await expect(as((tx) => renameGlobalSection(tx, subAccountId, gid, "Mine"), stranger)).rejects.toThrow("no longer exists");

    await as((tx) => renameGlobalSection(tx, subAccountId, gid, "  Footer  "));
    expect((await as((tx) => listGlobalSections(tx, subAccountId)))[0]!.name).toBe("Footer");

    // Deleting it leaves the copies (draft and live) as each page's own.
    expect(await as((tx) => deleteGlobalSection(tx, subAccountId, gid))).toBe(2);
    expect(await footerOf(a.id)).toMatchObject({ body: "From the connector" });
    expect((await footerOf(a.id)).globalId).toBeUndefined();
    expect((await footerOf(b.id)).globalId).toBeUndefined();
    expect((await footerOf(b.id, true)).globalId).toBeUndefined();
    expect(await as((tx) => listGlobalSections(tx, subAccountId))).toEqual([]);
  });
});
