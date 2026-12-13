import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  applyLibraryTemplate,
  checkLibraryDocument,
  COACHING_LIBRARY_FOLDERS,
  countUnfiled,
  createAgency,
  createLibraryFolder,
  createSubAccount,
  deleteLibraryFolder,
  ensureLibraryPath,
  findLibraryFolder,
  folderCategory,
  getAgencyDelivery,
  libraryDocMime,
  libraryImportPath,
  libraryPaths,
  libraryResponsesFolder,
  libraryTemplateInput,
  listLibraryFiles,
  listLibraryFilesPage,
  listLibraryFolders,
  moveLibraryFiles,
  moveTargets,
  libraryMediaUrl,
  pickLibraryMedia,
  registerLibraryDocument,
  renameLibraryFile,
  saveLibraryTemplate,
  searchLibraryFiles,
  sniffLibraryDocument,
  startAgencyDelivery,
  templateKey,
  updateLibraryFolder,
  zipEntryNames,
} from "../src";

/** docs/ONBOARDING-REVAMP.md §4 (Library), §9 (Client delivery: the folder template). */

/** A ZIP with stored (uncompressed) entries: enough for the central-directory checks. */
function zip(names: string[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const n of names) {
    const name = enc.encode(n);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, names.length, true);
  ev.setUint16(10, names.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPT = "application/vnd.ms-powerpoint";

describe("Library documents: checked by their bytes", () => {
  const docx = zip(["[Content_Types].xml", "_rels/.rels", "word/document.xml"]);
  const pptx = zip(["[Content_Types].xml", "ppt/presentation.xml"]);
  const xlsx = zip(["[Content_Types].xml", "xl/workbook.xml"]);
  const pdf = new TextEncoder().encode("%PDF-1.7\n...");
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0]);

  it("reads ZIP entry names and tells the Office types apart", () => {
    expect(zipEntryNames(docx)).toEqual(["[Content_Types].xml", "_rels/.rels", "word/document.xml"]);
    expect(zipEntryNames(pdf)).toBeNull();
    expect(sniffLibraryDocument(docx)).toBe(DOCX);
    expect(sniffLibraryDocument(pptx)).toBe(PPTX);
    expect(sniffLibraryDocument(xlsx)).toBe(XLSX);
    expect(sniffLibraryDocument(pdf)).toBe("application/pdf");
    expect(sniffLibraryDocument(ole, "deck.ppt")).toBe(PPT);
    // Old Word / Excel files share the OLE header; only .ppt is accepted.
    expect(sniffLibraryDocument(ole, "letter.doc")).toBeNull();
    expect(sniffLibraryDocument(zip(["[Content_Types].xml", "other.xml"]))).toBeNull();
  });

  it("accepts matching files and refuses wrong, empty and macro files", () => {
    expect(checkLibraryDocument(docx, DOCX)).toBeNull();
    expect(checkLibraryDocument(pptx, PPTX)).toBeNull();
    expect(checkLibraryDocument(xlsx, XLSX)).toBeNull();
    expect(checkLibraryDocument(pdf, "application/pdf")).toBeNull();
    expect(checkLibraryDocument(ole, PPT)).toBeNull();
    expect(checkLibraryDocument(docx, XLSX)).toBe("That file isn't a readable Excel file.");
    expect(checkLibraryDocument(pdf, DOCX)).toMatch(/isn't a readable/);
    expect(checkLibraryDocument(docx, "application/pdf")).toBe("That file isn't a readable PDF.");
    expect(checkLibraryDocument(new Uint8Array(), "application/pdf")).toBe("That file is empty.");
    expect(checkLibraryDocument(pdf, "application/msword")).toMatch(/^Use a PDF/);
    expect(checkLibraryDocument(zip(["[Content_Types].xml", "word/document.xml", "word/vbaProject.bin"]), DOCX)).toMatch(/macros/);
    expect(checkLibraryDocument(zip(["[Content_Types].xml", "xl/workbook.xml", "xl/activeX/activeX1.xml"]), XLSX)).toMatch(/macros/);
  });

  it("types from the name when the browser gives none; same bytes, same import path", () => {
    expect(libraryDocMime("Plan.DOCX", "")).toBe(DOCX);
    expect(libraryDocMime("deck.ppt", "application/octet-stream")).toBe(PPT);
    expect(libraryDocMime("notes.txt", "text/plain")).toBeNull();
    expect(libraryDocMime("x.docm", "")).toBeNull();
    const a = libraryImportPath("sub", pdf, "application/pdf");
    expect(a).toMatch(/^sub\/docs\/[0-9a-f]{40}\.pdf$/);
    expect(libraryImportPath("sub", pdf, "application/pdf")).toBe(a);
  });
});

describe("Library folder template input", () => {
  it("keys are stable and unique; names, funnels and responses are checked", () => {
    expect(templateKey("05 Strategy & Copy!", [])).toBe("strategy_copy");
    expect(templateKey("05 Strategy and Copy", [])).toBe("strategy_and_copy");
    expect(templateKey("Ads", ["ads"])).toBe("ads_2");
    expect(templateKey("!!!", [])).toMatch(/^[a-z0-9_]{1,40}$/);
    expect(libraryTemplateInput.safeParse(COACHING_LIBRARY_FOLDERS).success).toBe(true);
    expect(libraryTemplateInput.safeParse([{ key: "a", name: "A" }, { key: "b", name: " a " }]).success).toBe(false);
    expect(libraryTemplateInput.safeParse([{ key: "a", name: "A", funnels: true }, { key: "b", name: "B", funnels: true }]).success).toBe(false);
    expect(libraryTemplateInput.safeParse([{ key: "a", name: "A", responses: true }, { key: "b", name: "B", responses: true }]).success).toBe(false);
    expect(libraryTemplateInput.safeParse([{ key: "a", name: "A/B" }]).success).toBe(false);
    expect(libraryTemplateInput.safeParse([{ key: "a", name: "A", files: ["nope"] }]).success).toBe(false);
  });
});

let t: TestDb;
let owner: string;
let agencyId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("library-owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "Library Co", slug: "library-co" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Client delivery: the Library folder template", () => {
  it("a new agency has none; it copies the starter (or starts blank) and new client accounts get the folders", async () => {
    expect(await as((tx) => getAgencyDelivery(tx, agencyId))).toMatchObject({ exists: false, libraryFolders: [] });
    const before = await as((tx) => createSubAccount(tx, { agencyId, name: "Before" }));
    expect(await as((tx) => listLibraryFolders(tx, before))).toEqual([]);

    await as((tx) => startAgencyDelivery(tx, agencyId, "coaching_funnels"));
    const d = await as((tx) => getAgencyDelivery(tx, agencyId));
    expect(d).toMatchObject({ exists: true, starter: "coaching_funnels" });
    expect(d.libraryFolders.map((f) => f.name)).toEqual(COACHING_LIBRARY_FOLDERS.map((f) => f.name));

    const sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach One" }));
    const folders = await as((tx) => listLibraryFolders(tx, sub));
    const paths = [...libraryPaths(folders).values()];
    expect(paths).toContain("01 Ads/Image Ads");
    expect(paths).toContain("02 Client Assets/Logos");
    expect(paths).toContain("09 Onboarding");
    expect(folders.filter((f) => !f.parentId).map((f) => f.name)).toEqual(COACHING_LIBRARY_FOLDERS.map((f) => f.name));
    expect(await as((tx) => libraryResponsesFolder(tx, sub))).toBe(findLibraryFolder(folders, "09 Onboarding")!.id);

    // The account made before gets them with "Apply to existing accounts".
    expect(await as((tx) => applyLibraryTemplate(tx, agencyId))).toBe(2);
    expect((await as((tx) => listLibraryFolders(tx, before))).length).toBe(folders.length);
  });

  it("saves an edited template (cleaned), refuses a bad one, and apply adds new folders without touching old ones", async () => {
    const d = await as((tx) => getAgencyDelivery(tx, agencyId));
    const next = [...d.libraryFolders, { key: "reports", name: "10 Reports", files: [], children: [{ key: "monthly", name: "Monthly" }] }];
    const saved = await as((tx) => saveLibraryTemplate(tx, agencyId, next));
    expect(saved.at(-1)).toEqual({ key: "reports", name: "10 Reports", children: [{ key: "monthly", name: "Monthly" }] });
    await expect(as((tx) => saveLibraryTemplate(tx, agencyId, [{ key: "a", name: "A" }, { key: "a", name: "B" }]))).rejects.toThrow("Two top-level folders share a name");
    await as((tx) => applyLibraryTemplate(tx, agencyId));
    const sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach Two" }));
    expect(findLibraryFolder(await as((tx) => listLibraryFolders(tx, sub)), "10 reports/monthly")).toBeTruthy();
  });
});

describe("Library: folders and files", () => {
  let sub: string;
  const scope = () => ({ agencyId, subAccountId: sub, userId: owner });
  beforeAll(async () => {
    sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach Files" }));
  });

  it("custom folders at any depth by path; fixed folders can't be deleted or moved", async () => {
    const deep = await as((tx) => ensureLibraryPath(tx, scope(), "05 Strategy and Copy/Landing page/Drafts"));
    expect(deep).toMatchObject({ name: "Drafts", systemKey: null });
    // The same path again finds it (any case) rather than making another.
    expect((await as((tx) => ensureLibraryPath(tx, scope(), "05 strategy and copy/landing page/drafts")))!.id).toBe(deep!.id);
    expect(await as((tx) => ensureLibraryPath(tx, scope(), " / "))).toBeNull();
    await expect(as((tx) => ensureLibraryPath(tx, scope(), Array.from({ length: 13 }, (_, i) => `L${i}`).join("/")))).rejects.toThrow("up to 12 levels");

    const folders = await as((tx) => listLibraryFolders(tx, sub));
    const ads = findLibraryFolder(folders, "01 Ads")!;
    const landing = findLibraryFolder(folders, "05 Strategy and Copy/Landing page")!;
    await expect(as((tx) => deleteLibraryFolder(tx, sub, ads.id))).rejects.toThrow("fixed folders");
    await expect(as((tx) => updateLibraryFolder(tx, sub, ads.id, { parentId: landing.id }))).rejects.toThrow(/can't be moved/);
    await expect(as((tx) => deleteLibraryFolder(tx, sub, landing.id))).rejects.toThrow(/empty the folder first/i);
    await expect(as((tx) => createLibraryFolder(tx, scope(), { parentId: null, name: "a/b" }))).rejects.toThrow();
    // Move targets never include the folder itself or what's inside it.
    expect(moveTargets(folders, landing.id).map((f) => f.id)).not.toContain(deep!.id);
    // Rename and move a custom folder; then delete it once empty.
    await as((tx) => updateLibraryFolder(tx, sub, deep!.id, { name: "Old drafts", parentId: ads.id }));
    expect(findLibraryFolder(await as((tx) => listLibraryFolders(tx, sub)), "01 Ads/Old drafts")).toBeTruthy();
    await as((tx) => deleteLibraryFolder(tx, sub, deep!.id));
  });

  it("documents go in with their folder's category; files move, rename, and Unfiled counts what has no folder", async () => {
    const folders = await as((tx) => listLibraryFolders(tx, sub));
    const logos = findLibraryFolder(folders, "02 Client Assets/Logos")!;
    const strategy = findLibraryFolder(folders, "05 Strategy and Copy")!;
    expect(await as((tx) => folderCategory(tx, logos.id))).toBe("brand");
    expect(await as((tx) => folderCategory(tx, strategy.id))).toBe("other");
    expect(await as((tx) => folderCategory(tx, null))).toBe("other");

    const id = await as((tx) =>
      registerLibraryDocument(tx, scope(), { path: `${sub}/docs/${crypto.randomUUID()}.pdf`, name: "Brand guide.pdf", mime: "application/pdf", sizeBytes: 1200, folderId: logos.id }),
    );
    const [file] = await as((tx) => listLibraryFiles(tx, sub, { folderId: logos.id }));
    expect(file).toMatchObject({ id, name: "Brand guide.pdf", bucket: "library", mime: "application/pdf", category: "brand", url: null });
    await expect(
      as((tx) => registerLibraryDocument(tx, scope(), { path: `other-account/docs/${crypto.randomUUID()}.pdf`, name: "x", mime: "application/pdf", sizeBytes: 1, folderId: null })),
    ).rejects.toThrow("isn't in this account's Library");

    expect(await as((tx) => countUnfiled(tx, sub))).toBe(0);
    await as((tx) => moveLibraryFiles(tx, sub, [id], null));
    expect(await as((tx) => countUnfiled(tx, sub))).toBe(1);
    await as((tx) => moveLibraryFiles(tx, sub, [id], strategy.id));
    await as((tx) => renameLibraryFile(tx, sub, id, " Guide v2 "));
    expect(await as((tx) => listLibraryFiles(tx, sub, { folderId: strategy.id }))).toEqual([expect.objectContaining({ id, name: "Guide v2" })]);
    await expect(as((tx) => moveLibraryFiles(tx, sub, [crypto.randomUUID()], null))).rejects.toThrow("couldn't be moved");
  });

  it("search finds files in every folder by the words of their name (dashes count as spaces), their tags and their type", async () => {
    const e2e = await as((tx) => createLibraryFolder(tx, scope(), { parentId: null, name: "E2E search" }));
    const inner = await as((tx) => createLibraryFolder(tx, scope(), { parentId: e2e.id, name: "Banners" }));
    await t.admin.execute(sql`
      insert into media_assets (agency_id, sub_account_id, folder, folder_id, bucket, name, path, mime, size_bytes, created_by, tags)
      values
        (${agencyId}, ${sub}, 'other', ${e2e.id}, 'media', 'sample-lesson-video.mp4', ${sub} || '/other/a.mp4', 'video/mp4', 100, ${owner}, '{}'),
        (${agencyId}, ${sub}, 'other', ${inner.id}, 'media', 'course-banner-1600x900.png', ${sub} || '/other/b.png', 'image/png', 100, ${owner}, '{headline}'),
        (${agencyId}, ${sub}, 'other', null, 'media', 'Unfiled_Banner_v2.png', ${sub} || '/other/c.png', 'image/png', 100, ${owner}, '{}')`);
    const names = async (q: string) => (await as((tx) => searchLibraryFiles(tx, sub, q))).map((f) => f.name).sort();
    expect(await names("lesson video")).toEqual(["sample-lesson-video.mp4"]);
    expect(await names("banner")).toEqual(["Unfiled_Banner_v2.png", "course-banner-1600x900.png"]);
    expect(await names("course banner")).toEqual(["course-banner-1600x900.png"]);
    expect(await names("headline")).toEqual(["course-banner-1600x900.png"]);
    expect(await names("video")).toEqual(["sample-lesson-video.mp4"]);
    expect(await names("1600x900.png")).toEqual(["course-banner-1600x900.png"]);
    expect(await names("banner video")).toEqual([]);
    expect(await names("100%")).toEqual([]);
    // "_" is a separator, never a wildcard: "lesso_" doesn't match "lesson".
    expect(await names("lesso_")).toEqual([]);
    expect(await names("lesson_video")).toEqual(["sample-lesson-video.mp4"]);
    expect(await names("  ")).toEqual([]);
  });

  it("pages a folder's files newest first, with no file skipped or repeated when several share the same moment", async () => {
    const folder = await as((tx) => createLibraryFolder(tx, scope(), { parentId: null, name: "Paged" }));
    // Seven files: three at the same microsecond, the rest a microsecond apart (JavaScript dates only keep milliseconds).
    await t.admin.execute(sql`
      insert into media_assets (agency_id, sub_account_id, folder, folder_id, bucket, name, path, mime, size_bytes, created_by, created_at)
      select ${agencyId}, ${sub}, 'other', ${folder.id}, 'library', 'File ' || g, ${sub} || '/docs/' || gen_random_uuid() || '.pdf', 'application/pdf', 100, ${owner},
        '2026-12-01 10:00:00.000001+00'::timestamptz + (greatest(g - 3, 0) || ' microseconds')::interval
      from generate_series(1, 7) g`);
    const seen: string[] = [];
    let before: string | null = null;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<typeof listLibraryFilesPage>> = await as((tx) => listLibraryFilesPage(tx, sub, { folderId: folder.id, before, limit: 2 }));
      seen.push(...page.files.map((f) => f.name));
      before = page.next;
      pages++;
    } while (before && pages < 10);
    expect(pages).toBe(4);
    expect(new Set(seen).size).toBe(7);
    expect(seen.slice(0, 4)).toEqual(["File 7", "File 6", "File 5", "File 4"]);
    expect(await as((tx) => listLibraryFiles(tx, sub, { folderId: folder.id }))).toHaveLength(7);
    await expect(as((tx) => listLibraryFilesPage(tx, sub, { folderId: folder.id, before: "nonsense" }))).rejects.toThrow("That page of files doesn't exist.");
  });

  it("Add from Library: public images and videos only, by folder, by name anywhere, page by page, and only for people of the account", async () => {
    const folder = await as((tx) => createLibraryFolder(tx, scope(), { parentId: null, name: "Picker" }));
    const row = (name: string, mime: string, folderId: string | null, bucket = "media", deleted = false) => {
      const ext = mime.split("/")[1] === "quicktime" ? "mov" : mime === "application/pdf" ? "pdf" : mime.split("/")[1];
      const path = `${sub}/${bucket === "library" ? "docs" : "other"}/${crypto.randomUUID()}.${ext}`;
      return sql`(${agencyId}, ${sub}, 'other', ${folderId}, ${bucket}, ${name}, ${path}, ${mime}, 100, ${owner}, ${deleted ? sql`now()` : sql`null`})`;
    };
    await t.admin.execute(sql`
      insert into media_assets (agency_id, sub_account_id, folder, folder_id, bucket, name, path, mime, size_bytes, created_by, deleted_at)
      values ${sql.join(
        [
          row("Pick banner.png", "image/png", folder.id),
          row("Pick intro.mp4", "video/mp4", folder.id),
          row("Pick welcome.mov", "video/quicktime", null),
          row("Pick logo.webp", "image/webp", null),
          row("Pick guide.pdf", "application/pdf", folder.id, "library"),
          row("Pick old.png", "image/png", folder.id, "media", true),
        ],
        sql`, `,
      )}`);
    const names = (p: { files: { name: string }[] }) => p.files.map((f) => f.name).filter((n) => n.startsWith("Pick ")).sort();
    const pick = (opts: Parameters<typeof pickLibraryMedia>[2]) => as((tx) => pickLibraryMedia(tx, sub, opts));

    expect(names(await pick({ kind: "image", folderId: folder.id }))).toEqual(["Pick banner.png"]);
    expect(names(await pick({ kind: "video", folderId: folder.id }))).toEqual(["Pick intro.mp4"]);
    expect(names(await pick({ kind: "media", folderId: null }))).toEqual(["Pick logo.webp", "Pick welcome.mov"]);
    // Every folder; never a private document or an archived file.
    expect(names(await pick({ kind: "media" }))).toEqual(["Pick banner.png", "Pick intro.mp4", "Pick logo.webp", "Pick welcome.mov"]);
    // A search looks in every folder, whatever folder is chosen.
    expect(names(await pick({ kind: "video", folderId: null, query: "pick IN" }))).toEqual(["Pick intro.mp4"]);
    expect(names(await pick({ kind: "media", query: "%" }))).toEqual([]);
    const [video] = (await pick({ kind: "video", query: "welcome" })).files;
    expect(video).toMatchObject({ bucket: "media", mime: "video/quicktime" });
    expect(video!.url).toMatch(/\/storage\/v1\/object\/public\/media\/.+\.mov$/);

    const first = await pick({ kind: "media", query: "Pick", limit: 3 });
    expect(first.files).toHaveLength(3);
    const rest = await pick({ kind: "media", query: "Pick", limit: 3, before: first.next });
    expect([...first.files, ...rest.files].map((f) => f.name).sort()).toEqual(["Pick banner.png", "Pick intro.mp4", "Pick logo.webp", "Pick welcome.mov"]);
    expect(rest.next).toBeNull();

    const stranger = await t.createUser("library-stranger@example.com");
    expect((await withUser(t.admin, { sub: stranger }, (tx) => pickLibraryMedia(tx, sub, { kind: "media" }))).files).toEqual([]);

    // One file by id (the MCP's video_library_file_id / thumbnail_library_file_id): the same public files, of the kind asked.
    const ids = Object.fromEntries((await t.admin.execute<{ id: string; name: string }>(sql`select id, name from media_assets where sub_account_id = ${sub} and name like 'Pick %'`)).map((r) => [r.name, r.id]));
    expect(await as((tx) => libraryMediaUrl(tx, sub, ids["Pick welcome.mov"]!, "video"))).toBe(video!.url);
    await expect(as((tx) => libraryMediaUrl(tx, sub, ids["Pick welcome.mov"]!, "image"))).rejects.toThrow("No image with that id");
    await expect(as((tx) => libraryMediaUrl(tx, sub, ids["Pick guide.pdf"]!, "image"))).rejects.toThrow("No image");
    await expect(as((tx) => libraryMediaUrl(tx, sub, ids["Pick old.png"]!, "image"))).rejects.toThrow("No image");
    await expect(withUser(t.admin, { sub: stranger }, (tx) => libraryMediaUrl(tx, sub, ids["Pick banner.png"]!, "image"))).rejects.toThrow("No image");
  });
});
