import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  CLIENT_ASSETS_KEY,
  archiveMedia,
  createAgency,
  createLibraryFolder,
  createProject,
  createSubAccount,
  getClientWorkspace,
  getOnboardingLock,
  getProject,
  intakeAssetFolders,
  intakeFolderKind,
  intakeUploadKindOf,
  libraryDocPath,
  listIntakeUploads,
  libraryView,
  listLibraryFilesPage,
  listLibraryFolders,
  loadClientWorkspace,
  moveLibraryFiles,
  registerLibraryDocument,
  registerMediaUpload,
  setOnboardingLock,
  startAgencyDelivery,
  submitIntake,
  syncOnboardingFiles,
} from "../src";

// Files from the Library (docs/ONBOARDING-REVAMP.md "Files from the Library"): a logo, photo or testimonial the team
// puts straight into the Library counts for the client's onboarding steps, without a re-upload from the form.

describe("which Library folders hold onboarding files", () => {
  it("knows a folder by the template's category, its key or its name", () => {
    expect(intakeFolderKind({ name: "Brand stuff", systemKey: "client_assets/brand_stuff", category: "brand" })).toBe("logo");
    expect(intakeFolderKind({ name: "Anything", systemKey: "client_assets/logos", category: null })).toBe("logo");
    expect(intakeFolderKind({ name: "Logos", systemKey: null })).toBe("logo");
    expect(intakeFolderKind({ name: "02 Coach Images", systemKey: null })).toBe("photo");
    expect(intakeFolderKind({ name: "Case Studies", systemKey: null })).toBe("testimonial");
    expect(intakeFolderKind({ name: "Testimonials", systemKey: "client_assets/testimonials", category: "testimonials" })).toBe("testimonial");
    expect(intakeFolderKind({ name: "Image Ads", systemKey: "ads/image_ads", category: "image_ads" })).toBeNull();
    expect(intakeFolderKind({ name: "02 Client Assets", systemKey: "client_assets", category: "other" })).toBeNull();
  });

  it("counts the folders inside an asset folder too (the nearest asset folder wins)", () => {
    const folders = [
      { id: "assets", parentId: null, name: "02 Client Assets", systemKey: "client_assets", category: null },
      { id: "logos", parentId: "assets", name: "Logos", systemKey: "client_assets/logos", category: "brand" },
      { id: "old", parentId: "logos", name: "Old versions", systemKey: null },
      { id: "older", parentId: "old", name: "2023", systemKey: null },
      { id: "photos", parentId: "assets", name: "Coach Images", systemKey: "client_assets/coach_images", category: "coach_images" },
      { id: "shoot", parentId: "photos", name: "Studio shoot", systemKey: null },
      { id: "ads", parentId: null, name: "01 Ads", systemKey: "ads", category: null },
    ];
    const map = intakeAssetFolders(folders);
    expect(Object.fromEntries(map)).toEqual({ logos: "logo", old: "logo", older: "logo", photos: "photo", shoot: "photo" });
  });

  it("decides a file's kind: the form's tag, then its folder, then its category; never generated images or question files", () => {
    const folders = new Map([["logos", "logo" as const], ["shoot", "photo" as const]]);
    expect(intakeUploadKindOf({ tags: ["onboarding", "photo"], category: "coach_images", folderId: null }, folders)).toEqual({ kind: "photo", source: "form" });
    expect(intakeUploadKindOf({ tags: [], category: "other", folderId: "shoot" }, folders)).toEqual({ kind: "photo", source: "library" });
    expect(intakeUploadKindOf({ tags: [], category: "brand", folderId: "shoot" }, folders)).toEqual({ kind: "photo", source: "library" });
    expect(intakeUploadKindOf({ tags: [], category: "case_studies", folderId: null }, folders)).toEqual({ kind: "testimonial", source: "library" });
    expect(intakeUploadKindOf({ tags: [], category: "other", folderId: null }, folders)).toBeNull();
    expect(intakeUploadKindOf({ tags: [], category: "brand", folderId: "logos", generated: true }, folders)).toBeNull();
    expect(intakeUploadKindOf({ tags: ["onboarding", "question", "q:a.b"], category: "other", folderId: "logos" }, folders)).toBeNull();
  });
});

describe("where the Library opens", () => {
  const f = (id: string, systemKey: string | null, position: number, hidden = false) => ({ id, parentId: null, name: id, systemKey, funnelId: null, position, hidden });
  const held = { agency: false, responsesTabId: null, startKey: CLIENT_ASSETS_KEY };
  it("starts a held client in Client Assets, else in the first tab they see", () => {
    const tabs = [f("ads", "ads", 0), f("assets", "client_assets", 1)];
    expect(libraryView({}, tabs, held)).toEqual({ kind: "folder", id: "assets" });
    expect(libraryView({ f: "ads" }, tabs, held)).toEqual({ kind: "folder", id: "ads" });
    expect(libraryView({ archived: "1" }, tabs, held)).toEqual({ kind: "archived" });
    expect(libraryView({}, tabs, { ...held, startKey: null })).toEqual({ kind: "folder", id: "ads" });
    // Hidden from the client, or no such folder, or no template at all.
    expect(libraryView({}, [tabs[0]!, f("assets", "client_assets", 1, true)], held)).toEqual({ kind: "folder", id: "ads" });
    expect(libraryView({}, [tabs[0]!], held)).toEqual({ kind: "folder", id: "ads" });
    expect(libraryView({}, [], held)).toEqual({ kind: "unfiled" });
  });
});

let t: TestDb;
let owner: string;
let client: string;
let agencyId: string;
let sub: string;
let projectId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scopeOf = (userId: string) => ({ agencyId, subAccountId: sub, userId });
const png = (folder: string) => `${sub}/${folder}/${crypto.randomUUID()}.png`;
const doneKeys = async () =>
  (await as(owner, (tx) => getProject(tx, sub, projectId)))!.phases
    .flatMap((p) => p.tasks)
    .filter((x) => x.done)
    .map((x) => x.taskKey)
    .filter((k): k is string => !!k?.startsWith("upload_"))
    .sort();

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("lib-onb-owner@example.com");
  client = await t.createUser("lib-onb-client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Library Onboarding Agency", slug: "lib-onb-agency" }));
  await as(owner, (tx) => startAgencyDelivery(tx, agencyId, "coaching_funnels"));
  sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dharan Coaching" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: sub, agencyId, userId: client, role: "user", modules: ["onboarding"] });
  projectId = await as(owner, (tx) => createProject(tx, scopeOf(owner), { name: "CAM launch", status: "onboarding", operatorId: owner, funnelType: "CAM", driveFolderUrl: "", assetsFolderUrl: "", startVideoUrl: "", worksheetUrl: "" }));
  // The client did everything else: the form is submitted and the other onboarding steps are ticked.
  await as(client, (tx) => submitIntake(tx, scopeOf(client)));
  await t.admin.execute(sql`update public.project_tasks set done = true where project_id = ${projectId}::uuid and is_onboarding and coalesce(task_key, '') not like 'upload\\_%'`);
  await as(owner, (tx) => setOnboardingLock(tx, sub, "locked"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("files the team puts straight into the Library (database)", () => {
  it("has the three upload steps waiting, so onboarding is still missing something", async () => {
    expect(await doneKeys()).toEqual([]);
    const ws = await as(client, (tx) => getClientWorkspace(tx, sub));
    expect(ws.onboardingMissing).toBe(true);
    expect(ws.checklist.filter((c) => !c.done).map((c) => c.key).sort()).toEqual(["upload_images", "upload_logo", "upload_testimonials"]);
    expect(await as(client, (tx) => listIntakeUploads(tx, sub))).toEqual([]);
  });

  it("lets the held client list, upload into and add folders in Client Assets, while everything else stays refused", async () => {
    const seen = await as(client, (tx) => listLibraryFolders(tx, sub));
    const assets = seen.find((f) => f.systemKey === CLIENT_ASSETS_KEY)!;
    expect(assets).toMatchObject({ parentId: null, name: "02 Client Assets", hidden: false });
    expect(seen.filter((f) => f.parentId === assets.id).map((f) => f.systemKey)).toEqual(["client_assets/logos", "client_assets/coach_images", "client_assets/testimonials", "client_assets/case_studies"]);
    // Held: every other module's permission is refused, docs and sheets too.
    for (const key of ["contacts.view", "conversations.view", "funnels.view", "project_studio.view", "docs.view", "docs.edit", "media.view"]) {
      expect(await as(client, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${sub}::uuid, ${key}) as ok`))[0]!.ok), key).toBe(false);
    }
    const inner = await as(client, (tx) => createLibraryFolder(tx, scopeOf(client), { parentId: assets.id, name: "Screenshots" }));
    expect(inner).toMatchObject({ parentId: assets.id, name: "Screenshots", systemKey: null });
    const logos = seen.find((f) => f.systemKey === "client_assets/logos")!;
    const logo = await as(client, (tx) => registerMediaUpload(tx, scopeOf(client), { path: png("brand"), name: "Client logo.png", mime: "image/png", sizeBytes: 2048, folder: "brand", folderId: logos.id }));
    expect((await as(client, (tx) => listLibraryFilesPage(tx, sub, { folderId: logos.id, archived: false }))).files.map((f) => f.name)).toEqual(["Client logo.png"]);
    // It ticks the logo step as the client, and doesn't open the account while other steps are left.
    expect(await as(client, (tx) => syncOnboardingFiles(tx, sub))).toEqual({ ticked: ["upload_logo"], unlocked: false });
    expect((await as(owner, (tx) => getOnboardingLock(tx, sub)))!.lock).toBe("locked");
    // Back to how it was, for the tests below.
    await t.admin.execute(sql`delete from public.media_assets where id = ${logo}::uuid`);
    await t.admin.execute(sql`update public.project_tasks set done = false where project_id = ${projectId}::uuid and task_key = 'upload_logo'`);
  });

  it("lists a logo in Logos and a photo in a folder inside Coach Images for the client, and catches the steps up on the next read", async () => {
    const folders = await as(owner, (tx) => listLibraryFolders(tx, sub));
    const coach = folders.find((f) => f.systemKey === "client_assets/coach_images")!;
    // A logo filed by category (the template puts brand files in Logos) and a photo in a folder the team made.
    await as(owner, (tx) => registerMediaUpload(tx, scopeOf(owner), { path: png("brand"), name: "Dharan logo.png", mime: "image/png", sizeBytes: 2048, folder: "brand" }));
    const shoot = await as(owner, (tx) => createLibraryFolder(tx, scopeOf(owner), { parentId: coach.id, name: "Studio shoot" }));
    await as(owner, (tx) => registerMediaUpload(tx, scopeOf(owner), { path: png("other"), name: "Dharan portrait.png", mime: "image/png", sizeBytes: 2048, folder: "other", folderId: shoot.id }));

    const uploads = await as(client, (tx) => listIntakeUploads(tx, sub));
    expect(uploads.map((u) => [u.kind, u.name, u.source]).sort()).toEqual([
      ["logo", "Dharan logo.png", "library"],
      ["photo", "Dharan portrait.png", "library"],
    ]);
    expect(uploads.every((u) => typeof u.url === "string" && u.url.length > 0)).toBe(true);
    // Nothing ticked them yet (the team never touched the form): reading the workspace does.
    expect(await doneKeys()).toEqual([]);
    const ws = await as(client, (tx) => loadClientWorkspace(tx, sub));
    expect(ws.caughtUp.sort()).toEqual(["upload_images", "upload_logo"]);
    expect(ws.checklist.find((c) => c.key === "upload_logo")!.done).toBe(true);
    expect(ws.onboardingMissing).toBe(true);
    expect(await doneKeys()).toEqual(["upload_images", "upload_logo"]);
    // A second read writes nothing.
    expect((await as(client, (tx) => getClientWorkspace(tx, sub))).caughtUp).toEqual([]);
  });

  it("ticks testimonials when a case study is filed (a document counts too), opens the project and unlocks the account", async () => {
    const caseStudies = (await as(owner, (tx) => listLibraryFolders(tx, sub))).find((f) => f.systemKey === "client_assets/case_studies")!;
    const mime = "application/pdf";
    // Uploaded Unfiled first, then moved into Case Studies.
    const id = await as(owner, (tx) => registerLibraryDocument(tx, scopeOf(owner), { path: libraryDocPath(sub, mime), name: "Asha case study.pdf", mime, sizeBytes: 1000, folderId: null }));
    expect((await as(owner, (tx) => syncOnboardingFiles(tx, sub))).ticked).toEqual([]);
    await as(owner, (tx) => moveLibraryFiles(tx, sub, [id], caseStudies.id));
    expect(await as(owner, (tx) => syncOnboardingFiles(tx, sub))).toEqual({ ticked: ["upload_testimonials"], unlocked: true });
    expect(await doneKeys()).toEqual(["upload_images", "upload_logo", "upload_testimonials"]);

    const doc = (await as(client, (tx) => listIntakeUploads(tx, sub))).find((u) => u.id === id)!;
    expect(doc).toMatchObject({ kind: "testimonial", source: "library", url: null, mime });
    const ws = await as(client, (tx) => getClientWorkspace(tx, sub));
    expect(ws.onboardingMissing).toBe(false);
    expect(ws.onboardingDone).toBe(true);
    expect((await as(owner, (tx) => getOnboardingLock(tx, sub)))!.lock).toBe("open");
    // Nothing left to do: one small read, no ticks.
    expect(await as(owner, (tx) => syncOnboardingFiles(tx, sub))).toEqual({ ticked: [], unlocked: false });
  });

  it("drops an archived file from the list at once (no stale preview); the ticked step stays ticked", async () => {
    const logo = (await as(owner, (tx) => listIntakeUploads(tx, sub))).find((u) => u.kind === "logo")!;
    await as(owner, (tx) => archiveMedia(tx, sub, logo.id, true));
    expect((await as(client, (tx) => listIntakeUploads(tx, sub))).some((u) => u.kind === "logo")).toBe(false);
    expect(await doneKeys()).toContain("upload_logo");
    // An outsider sees and ticks nothing.
    const outsider = await t.createUser("lib-onb-outsider@example.com");
    expect(await as(outsider, (tx) => listIntakeUploads(tx, sub))).toEqual([]);
    expect(await as(outsider, (tx) => syncOnboardingFiles(tx, sub))).toEqual({ ticked: [], unlocked: false });
  });
});

describe("an account whose files were in the Library before its project (retroactive)", () => {
  it("ticks the steps on the first read after the project is launched", async () => {
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Early Files" }));
    const path = `${other}/brand/${crypto.randomUUID()}.png`;
    await as(owner, (tx) => registerMediaUpload(tx, { agencyId, subAccountId: other, userId: owner }, { path, name: "logo.png", mime: "image/png", sizeBytes: 10, folder: "brand" }));
    const pid = await as(owner, (tx) => createProject(tx, { agencyId, subAccountId: other, userId: owner }, { name: "CAM", status: "onboarding", operatorId: owner, funnelType: "CAM", driveFolderUrl: "", assetsFolderUrl: "", startVideoUrl: "", worksheetUrl: "" }));
    const ws = await as(owner, (tx) => loadClientWorkspace(tx, other, pid));
    expect(ws.caughtUp).toEqual(["upload_logo"]);
    expect(ws.checklist.find((c) => c.key === "upload_logo")!.done).toBe(true);
  });
});
