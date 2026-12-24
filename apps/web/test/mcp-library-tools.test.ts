import { createAgency, createDoc, createProject, createSheet, createSubAccount, getProject, getSubAccountAccess, setDocBinned } from "@asr/core";
import { agencyMembers, subAccountMembers, withUser, type UserTx } from "@asr/db";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";

// The Library MCP tools (docs/ONBOARDING-REVAMP.md §4, §8, §9) against the real test database: RLS, the fixed-folder
// rules and auto-filing apply as in the app. Only Storage and downloads are replaced.
vi.mock("server-only", () => ({}));
const { libraryTools } = await import("../src/lib/mcp/tools-library");

/** A ZIP with stored entries (enough for the Office checks). */
function zip(names: string[]): Buffer {
  const parts: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const n of names) {
    const name = Buffer.from(n);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    parts.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(names.length, 8);
  eocd.writeUInt16LE(names.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, eocd]);
}

let t: TestDb;
const u = {} as Record<"owner" | "staff" | "portal" | "outsider", string>;
let agencyId: string;
let sub: string;
const calls: unknown[][] = [];
/** The client's own working domain, once it has one. */
let links: string | null = null;

const docx = zip(["[Content_Types].xml", "word/document.xml"]);
const macro = zip(["[Content_Types].xml", "word/document.xml", "word/vbaProject.bin"]);
const pdf = Buffer.from("%PDF-1.7\nhello");
const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#ff0000" } }).png().toBuffer();

function setup(userId: string) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
  const ctx = {
    userId,
    origin: "https://crm.example.test",
    as,
    service: as,
    audience: async () => ({ page: links, links }),
    async account(id: string) {
      const access = await as((tx) => getSubAccountAccess(tx, userId, id));
      if (!access) throw new Error("You don't have access to that client account.");
      return { ...access, scope: { agencyId: access.agency.id, subAccountId: id, userId } };
    },
  };
  const store = (bucket: "media" | "library") => ({
    put: async (path: string, _d: Buffer, mime: string) => void calls.push(["put", bucket, path, mime]),
    remove: async (path: string) => void calls.push(["remove", bucket, path]),
    publicUrl: (path: string) => `https://proj.supabase.test/storage/v1/object/public/${bucket}/${path}`,
    signedUrl: async (path: string, seconds: number) => `https://proj.supabase.test/sign/${bucket}/${path}?s=${seconds}`,
  });
  const file = (data: Buffer, name: string) => ({ name: name, mime: "", size: null, body: (async function* () {
      yield new Uint8Array(data);
    })(), cancel: () => undefined });
  const open = async (url: string) => {
    calls.push(["download", url]);
    if (url.endsWith(".docx")) return file(docx, "Brief.docx");
    if (url.endsWith(".docm")) return file(macro, "Macro.docx");
    if (url.endsWith(".pdf")) return file(pdf, "Plan.pdf");
    return file(png, "logo.png");
  };
  libraryTools(tool, ctx as never, { store, r2: null, open });
  return (name: string) => (args: Record<string, unknown>) => tools.get(name)!(args) as Promise<Record<string, any>>;
}

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("mcp-lib-owner@example.com");
  u.staff = await t.createUser("mcp-lib-staff@example.com");
  u.portal = await t.createUser("mcp-lib-portal@example.com");
  u.outsider = await t.createUser("mcp-lib-outsider@example.com");
  agencyId = await withUser(t.admin, { sub: u.owner }, (tx) => createAgency(tx, { name: "MCP Library", slug: "mcp-library" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.$client`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null) where user_id = ${u.staff} and agency_id = ${agencyId}`;
  await withUser(t.admin, { sub: u.outsider }, (tx) => createAgency(tx, { name: "Other", slug: "mcp-library-other" }));
});
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(() => {
  calls.length = 0;
});

describe("MCP Client delivery: the Library folder template", () => {
  it("owners start from the starter, edit the template (keys made from names) and apply it; staff and outsiders can't", async () => {
    const owner = setup(u.owner);
    expect(await owner("get_client_delivery")({ agency_id: agencyId })).toMatchObject({ setUp: false, libraryFolders: [] });
    await expect(setup(u.staff)("start_client_delivery")({ agency_id: agencyId, starter: "coaching_funnels" })).rejects.toThrow("You don't have permission to change client delivery.");
    await expect(setup(u.outsider)("get_client_delivery")({ agency_id: agencyId })).rejects.toThrow("You aren't in that agency.");

    const started = await owner("start_client_delivery")({ agency_id: agencyId, starter: "coaching_funnels" });
    expect(started).toMatchObject({ exists: true, starter: "coaching_funnels" });
    expect(started.libraryFolders[0]).toMatchObject({ key: "ads", name: "01 Ads" });

    sub = await withUser(t.admin, { sub: u.owner }, (tx) => createSubAccount(tx, { agencyId, name: "Coach" }));
    await withUser(t.admin, { sub: u.owner }, (tx) => tx.insert(subAccountMembers).values({ agencyId, subAccountId: sub, userId: u.portal, role: "user", modules: ["onboarding"] }));

    const next = [...started.libraryFolders, { name: "10 Reports", children: [{ name: "Monthly", files: ["other"] }] }];
    const saved = await owner("set_library_template")({ agency_id: agencyId, folders: next });
    expect(saved.libraryFolders.at(-1)).toEqual({ key: "reports", name: "10 Reports", children: [{ key: "monthly", name: "Monthly", files: ["other"] }] });
    await expect(setup(u.staff)("set_library_template")({ agency_id: agencyId, folders: next })).rejects.toThrow("permission");
    await expect(owner("set_library_template")({ agency_id: agencyId, folders: [{ name: "A" }, { name: "a" }] })).rejects.toThrow("share a name");
    await expect(setup(u.staff)("apply_library_template")({ agency_id: agencyId })).rejects.toThrow("permission");
    expect(await owner("apply_library_template")({ agency_id: agencyId })).toEqual({ accounts: 1 });
    // Staff read the setup.
    expect((await setup(u.staff)("get_client_delivery")({ agency_id: agencyId })).libraryFolders).toHaveLength(10);
  });
});

describe("MCP Library tools", () => {
  it("lists folders by path, makes custom folders at any depth, renames, moves and deletes them; fixed folders stay put", async () => {
    const portal = setup(u.portal);
    const list = await portal("list_library")({ sub_account_id: sub });
    const paths = list.folders.map((f: { path: string }) => f.path);
    expect(paths).toEqual(expect.arrayContaining(["01 Ads", "01 Ads/Image Ads", "02 Client Assets/Logos", "10 Reports/Monthly"]));
    expect(list.folders.find((f: { path: string }) => f.path === "01 Ads")).toMatchObject({ fixed: true, hidden: false });
    expect(list).toMatchObject({ unfiledFiles: 0, libraryUrl: `https://crm.example.test/s/${sub}/media` });

    const made = await portal("create_library_folder")({ sub_account_id: sub, path: "05 Strategy and Copy/Landing page/Drafts" });
    expect(made).toMatchObject({ path: "05 Strategy and Copy/Landing page/Drafts", fixed: false, existing: false });
    expect(await portal("create_library_folder")({ sub_account_id: sub, path: "05 strategy and copy/landing page/drafts" })).toMatchObject({ id: made.id, existing: true });

    expect(await portal("update_library_folder")({ sub_account_id: sub, path: "05 Strategy and Copy/Landing page/Drafts", name: "Old drafts", move_to: "01 Ads" })).toMatchObject({
      path: "01 Ads/Old drafts",
    });
    await expect(portal("update_library_folder")({ sub_account_id: sub, path: "01 Ads/Old drafts", hidden: true })).rejects.toThrow();
    await expect(portal("update_library_folder")({ sub_account_id: sub, path: "01 Ads", name: "Ads" })).rejects.toThrow();
    await expect(setup(u.owner)("update_library_folder")({ sub_account_id: sub, path: "02 Client Assets/Logos", move_to: "01 Ads" })).rejects.toThrow();
    expect(await setup(u.owner)("update_library_folder")({ sub_account_id: sub, path: "01 Ads", name: "01 Meta Ads" })).toMatchObject({ path: "01 Meta Ads", fixed: true });
    await expect(portal("delete_library_folder")({ sub_account_id: sub, path: "02 Client Assets" })).rejects.toThrow("fixed folders");
    await expect(portal("delete_library_folder")({ sub_account_id: sub, path: "05 Strategy and Copy/Landing page" })).resolves.toMatchObject({ deleted: true });
    expect(await portal("list_library")({ sub_account_id: sub, path: "01 Meta Ads" })).toMatchObject({ files: [], nextCursor: null });
    await expect(portal("list_library")({ sub_account_id: sub, path: "01 Meta Ads", cursor: "bad" })).rejects.toThrow("That page of files doesn't exist.");
    await expect(portal("list_library")({ sub_account_id: sub, path: "Nowhere" })).rejects.toThrow('There\'s no folder "Nowhere"');
    // Nobody outside the account gets in.
    await expect(setup(u.outsider)("list_library")({ sub_account_id: sub })).rejects.toThrow("access");
  });

  it("uploads documents (private bucket) and images by their bytes, de-dupes, refuses macros, and opens documents with a short signed link", async () => {
    const portal = setup(u.portal);
    const out = await portal("upload_library_file")({
      sub_account_id: sub,
      folder_path: "05 Strategy and Copy/Briefs",
      files: [{ url: "https://cdn.example.test/brief.docx" }, { base64: pdf.toString("base64"), name: "Plan.pdf" }, { url: "https://cdn.example.test/bad.docm" }, { url: "https://cdn.example.test/logo.png" }],
    });
    expect(out).toMatchObject({ folder: "05 Strategy and Copy/Briefs", added: 3, existing: 0, failed: 1 });
    expect(out.files[2]).toMatchObject({ ok: false, error: expect.stringMatching(/macros/) });
    const puts = calls.filter((c) => c[0] === "put");
    expect(puts.map((c) => [c[1], c[3]])).toEqual([
      ["library", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["library", "application/pdf"],
      ["media", "image/png"],
    ]);
    expect(puts[0]![2]).toMatch(new RegExp(`^${sub}/docs/[0-9a-f]{40}\\.docx$`));

    // The same file again is the existing item, nothing stored.
    calls.length = 0;
    const again = await portal("upload_library_file")({ sub_account_id: sub, folder_path: "05 Strategy and Copy/Briefs", url: "https://cdn.example.test/brief.docx" });
    expect(again).toMatchObject({ added: 0, existing: 1 });
    expect(calls.filter((c) => c[0] === "put")).toEqual([]);

    // An image with no folder is filed by the template (logos go to Logos).
    const logo = await portal("upload_library_file")({ sub_account_id: sub, base64: (await sharp({ create: { width: 3, height: 3, channels: 3, background: "#0000ff" } }).png().toBuffer()).toString("base64") });
    expect(logo.added).toBe(1);

    const folder = await portal("list_library")({ sub_account_id: sub, path: "05 Strategy and Copy/Briefs" });
    expect(folder.files.map((f: { name: string }) => f.name).sort()).toEqual(["Brief.docx", "Plan.pdf", "logo.png"]);
    const brief = folder.files.find((f: { name: string }) => f.name === "Brief.docx");
    expect(brief).toMatchObject({ folder: "05 Strategy and Copy/Briefs", url: null });
    const got = await portal("get_library_file")({ sub_account_id: sub, file_id: brief.id });
    expect(got.link).toMatch(new RegExp(`^https://proj\\.supabase\\.test/sign/library/${sub}/docs/.+\\?s=600$`));
    const image = folder.files.find((f: { name: string }) => f.name === "logo.png");
    expect((await portal("get_library_file")({ sub_account_id: sub, file_id: image.id })).link).toMatch(/\/object\/public\/media\//);

    // "Add from Library": public images (with their public address), never the private documents.
    const picked = await portal("pick_library_media")({ sub_account_id: sub, kind: "image", path: "05 Strategy and Copy/Briefs" });
    expect(picked.files).toEqual([expect.objectContaining({ id: image.id, name: "logo.png", url: expect.stringMatching(/\/object\/public\/media\//) })]);
    expect((await portal("pick_library_media")({ sub_account_id: sub, kind: "media", search: "plan" })).files).toEqual([]);
    expect((await portal("pick_library_media")({ sub_account_id: sub, kind: "video" })).files).toEqual([]);
    await expect(portal("pick_library_media")({ sub_account_id: sub, kind: "image", path: "Nowhere" })).rejects.toThrow('There\'s no folder "Nowhere"');
    await expect(setup(u.outsider)("pick_library_media")({ sub_account_id: sub, kind: "image" })).rejects.toThrow("access");

    // Move, rename, delete (archive) and restore.
    expect(await portal("move_library_files")({ sub_account_id: sub, file_ids: [brief.id], to_path: "Unfiled" })).toEqual({ moved: 1, to: "Unfiled" });
    expect((await portal("list_library")({ sub_account_id: sub })).unfiledFiles).toBe(1);
    await portal("move_library_files")({ sub_account_id: sub, file_ids: [brief.id], to_path: "02 Client Assets/Case Studies" });
    await portal("rename_library_file")({ sub_account_id: sub, file_id: brief.id, name: "Brief v2" });
    expect((await portal("list_library")({ sub_account_id: sub, path: "02 Client Assets/Case Studies" })).files).toEqual([expect.objectContaining({ id: brief.id, name: "Brief v2" })]);
    await portal("delete_library_file")({ sub_account_id: sub, file_id: brief.id });
    expect((await portal("list_library")({ sub_account_id: sub, archived: true })).archived.map((f: { id: string }) => f.id)).toEqual([brief.id]);
    await portal("delete_library_file")({ sub_account_id: sub, file_id: brief.id, restore: true });
    expect((await portal("list_library")({ sub_account_id: sub, archived: true })).archived).toEqual([]);

    // Other people can't read the file or get a link.
    await expect(setup(u.outsider)("get_library_file")({ sub_account_id: sub, file_id: brief.id })).rejects.toThrow("access");
  });

  it("folders show their docs and sheets (docs/SHEETS.md \"In the Library\"), only to people with Docs; delete guards and bin", async () => {
    const owner = setup(u.owner);
    const folder = (await owner("create_library_folder")({ sub_account_id: sub, path: "05 Strategy and Copy/Copy docs" })) as { id: string };
    const scope = { agencyId, subAccountId: sub, userId: u.owner };
    const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: u.owner }, fn);
    const doc = await as((tx) => createDoc(tx, scope, { title: "Sales page", folderId: folder.id }));
    const sheet = await as((tx) => createSheet(tx, scope, { title: "Leads", folderId: folder.id }));
    await as((tx) => createDoc(tx, scope, { title: "Loose notes" }));
    await expect(as((tx) => createDoc(tx, scope, { title: "Nowhere", folderId: crypto.randomUUID() }))).rejects.toThrow("That Library folder doesn't exist in this client account.");

    const listed = await owner("list_library")({ sub_account_id: sub, path: "05 Strategy and Copy/Copy docs" });
    expect(listed.docsAndSheets.map((n: { type: string; title: string }) => `${n.type}:${n.title}`).sort()).toEqual(["doc:Sales page", "sheet:Leads"]);
    expect(listed.docsAndSheets.find((n: { id: string }) => n.id === doc.id)).toMatchObject({ folder: "05 Strategy and Copy/Copy docs", archived: false, url: `https://crm.example.test/s/${sub}/docs/${doc.id}` });
    expect(listed.docsAndSheets.find((n: { id: string }) => n.id === sheet.id).url).toBe(`https://crm.example.test/s/${sub}/sheets/${sheet.id}`);
    expect((await owner("list_library")({ sub_account_id: sub, path: "Unfiled" })).docsAndSheets.map((n: { title: string }) => n.title)).toEqual(["Loose notes"]);
    const unfiledOwner = (await owner("list_library")({ sub_account_id: sub })).unfiledFiles;
    // The client's onboarding person has no Docs: no docs or sheets, and they don't count as Unfiled.
    expect((await setup(u.portal)("list_library")({ sub_account_id: sub, path: "05 Strategy and Copy/Copy docs" })).docsAndSheets).toEqual([]);
    expect((await setup(u.portal)("list_library")({ sub_account_id: sub })).unfiledFiles).toBe(unfiledOwner - 1);
    // search: every folder; docs and sheets only for people with Docs.
    const found = await owner("list_library")({ sub_account_id: sub, search: "sales PAGE" });
    expect(found.docsAndSheets.map((n: { title: string; folder: string }) => `${n.title}:${n.folder}`)).toEqual(["Sales page:05 Strategy and Copy/Copy docs"]);
    expect(found.url).toBe(`https://crm.example.test/s/${sub}/media?q=sales%20PAGE`);
    expect((await setup(u.portal)("list_library")({ sub_account_id: sub, search: "sales page" })).docsAndSheets).toEqual([]);
    // Files match by name in any folder ("_" is a plain character, not a wildcard).
    expect((await setup(u.portal)("list_library")({ sub_account_id: sub, search: "PLAN." })).files.map((f: { name: string; folder: string }) => `${f.name}:${f.folder}`)).toEqual(["Plan.pdf:05 Strategy and Copy/Briefs"]);
    expect((await owner("list_library")({ sub_account_id: sub, search: "Pla_" })).files).toEqual([]);

    // A folder holding a live doc can't be deleted; binned, it shows under archived and the folder can go.
    await expect(owner("delete_library_folder")({ sub_account_id: sub, path: "05 Strategy and Copy/Copy docs" })).rejects.toThrow("Empty the folder first");
    await as((tx) => setDocBinned(tx, scope, doc.id, true));
    expect((await owner("list_library")({ sub_account_id: sub, archived: true })).docsAndSheets.map((n: { id: string }) => n.id)).toEqual([doc.id]);
    await expect(owner("delete_library_folder")({ sub_account_id: sub, path: "05 Strategy and Copy/Copy docs" })).rejects.toThrow("Empty the folder first");
  });
});

describe("MCP Library tools: onboarding files (docs/ONBOARDING-REVAMP.md \"Files from the Library\")", () => {
  it("a logo uploaded into Logos and a photo moved into Coach Images tick the client's onboarding steps", async () => {
    const owner = setup(u.owner);
    const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: u.owner }, fn);
    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "Dharan" }));
    const projectId = await as((tx) => createProject(tx, { agencyId, subAccountId: other, userId: u.owner }, { name: "CAM", status: "onboarding", operatorId: u.owner, funnelType: "CAM", driveFolderUrl: "", assetsFolderUrl: "", startVideoUrl: "", worksheetUrl: "" }));
    const done = async () => (await as((tx) => getProject(tx, other, projectId)))!.phases.flatMap((p) => p.tasks).filter((x) => x.done && x.taskKey?.startsWith("upload_")).map((x) => x.taskKey).sort();

    const logo = await owner("upload_library_file")({ sub_account_id: other, folder_path: "02 Client Assets/Logos", url: "https://cdn.example.test/logo.png" });
    expect(logo).toMatchObject({ added: 1, onboardingStepsTicked: ["upload_logo"] });
    const photo = (await sharp({ create: { width: 4, height: 4, channels: 3, background: "#00aa00" } }).png().toBuffer()).toString("base64");
    const unfiled = await owner("upload_library_file")({ sub_account_id: other, base64: photo, name: "me.png" });
    expect(unfiled.onboardingStepsTicked).toBeUndefined();
    const moved = await owner("move_library_files")({ sub_account_id: other, file_ids: [unfiled.files[0].id], to_path: "02 Client Assets/Coach Images" });
    expect(moved).toMatchObject({ moved: 1, onboardingStepsTicked: ["upload_images"] });
    expect(await done()).toEqual(["upload_images", "upload_logo"]);
  });
});

describe("MCP public links to documents", () => {
  it("turns a PDF's link on and off, on the client's own domain once it has one, and keeps it for a new version", async () => {
    const owner = setup(u.owner);
    const added = await owner("upload_library_file")({ sub_account_id: sub, base64: Buffer.from("%PDF-1.7\nfirst").toString("base64"), name: "Offer.pdf" });
    const file_id = added.files[0].id;
    const at = { sub_account_id: sub, file_id };
    expect(await owner("get_library_file_public_link")(at)).toEqual({ id: file_id, name: "Offer.pdf", publicLink: false, url: null });
    const on = await owner("set_library_file_public_link")({ ...at, enabled: true });
    expect(on).toMatchObject({ publicLink: true, url: expect.stringMatching(/^https:\/\/crm\.example\.test\/files\/[0-9a-f]{32}$/) });
    links = "https://www.coach.example";
    const own = on.url.replace("https://crm.example.test", links);
    expect((await owner("get_library_file_public_link")(at)).url).toBe(own);
    expect(await owner("get_library_file")(at)).toMatchObject({ publicLink: true });

    // A new version from base64: the same id, name and link; the older one is archived.
    const replaced = await owner("replace_library_file")({ ...at, base64: Buffer.from("%PDF-1.7\nsecond").toString("base64") });
    expect(replaced).toMatchObject({ id: file_id, name: "Offer.pdf", sizeBytes: 15, publicLink: true, url: own, olderVersion: { archived: true } });
    expect(await owner("get_library_file")({ sub_account_id: sub, file_id: replaced.olderVersion.id })).toMatchObject({ archived: true, publicLink: false });
    // The same bytes as another file aren't taken without naming it; and one source only.
    const other = await owner("upload_library_file")({ sub_account_id: sub, base64: Buffer.from("%PDF-1.7\nthird").toString("base64"), name: "Third.pdf" });
    await expect(owner("replace_library_file")({ ...at, base64: Buffer.from("%PDF-1.7\nthird").toString("base64") })).rejects.toThrow("already in this Library (Third.pdf");
    await expect(owner("replace_library_file")({ ...at, url: "https://x.example/a.pdf", new_file_id: other.files[0].id })).rejects.toThrow("Pass one of");
    expect(await owner("replace_library_file")({ ...at, new_file_id: other.files[0].id })).toMatchObject({ id: file_id, url: own });

    expect(await owner("set_library_file_public_link")({ ...at, enabled: false })).toMatchObject({ publicLink: false, url: null });
    expect(await owner("set_library_file_public_link")({ ...at, enabled: true })).toMatchObject({ url: own });
    links = null;

    await expect(setup(u.outsider)("set_library_file_public_link")({ ...at, enabled: false })).rejects.toThrow("access");
    const image = await owner("upload_library_file")({ sub_account_id: sub, base64: png.toString("base64"), name: "pic.png" });
    await expect(owner("set_library_file_public_link")({ sub_account_id: sub, file_id: image.files[0].id, enabled: true })).rejects.toThrow("already have a public address");
  });
});
