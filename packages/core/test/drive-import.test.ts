import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  archiveMedia,
  browseDrive,
  canImportFromDrive,
  cancelDriveImport,
  createAgency,
  createSubAccount,
  disconnectDrive,
  driveAuthorizeUrl,
  driveConnection,
  driveFileName,
  driveIdOf,
  driveImportFiles,
  driveSkipReason,
  emptyStorageTrash,
  exchangeDriveCode,
  fileTypeOf,
  libraryPaths,
  listDriveImports,
  listLibraryFolders,
  openDrive,
  r2Client,
  r2Config,
  runDriveImport,
  saveDriveConnection,
  setClientStorageLimit,
  signDriveState,
  startDriveImport,
  verifyDriveState,
  type DriveCopyDeps,
} from "../src";
import { FakeDrive, FOLDER, type FakeFile } from "./fake-drive";
import { FAKE_R2_ENV, FakeR2 } from "./fake-r2";

// "Import from Google Drive" end to end (docs/DRIVE-IMPORT.md): a stand-in Drive and R2, and a real migrated database.
const G = "application/vnd.google-apps.";
const PART = 1000;
const file = (id: string, name: string, parent: string, data: Buffer | string, extra: Partial<FakeFile> = {}): FakeFile => ({ id, name, mimeType: "application/octet-stream", parents: [parent], data: Buffer.from(data as string), ...extra });
const folder = (id: string, name: string, parent = "root"): FakeFile => ({ id, name, mimeType: FOLDER, parents: [parent] });

Object.assign(process.env, { ...FAKE_R2_ENV, APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"), GOOGLE_DRIVE_OAUTH_CLIENT_ID: "drive-client", GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "drive-secret", DRIVE_IMPORT_ACCOUNTS: "team@example.com, second@example.com" });

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let scope: { agencyId: string; subAccountId: string; userId: string };
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
let s3: FakeR2;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("team@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "Drive", slug: "drive-agency" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Client" }));
  scope = { agencyId, subAccountId, userId: owner };
});
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(async () => {
  s3 = new FakeR2(1);
  await as((tx) => saveDriveConnection(tx, { email: "team@example.com", refreshToken: "refresh" }));
});
afterEach(async () => {
  await t.admin.execute(sql`delete from public.drive_import_jobs`);
  await t.admin.execute(sql`delete from public.media_assets`);
});

const deps = (drive: FakeDrive, extra: Partial<DriveCopyDeps> = {}): DriveCopyDeps => ({ run: service, r2: r2Client(r2Config()!, s3.fetch), worker: "w1", fetch: drive.fetch, sleep: async () => undefined, partBytes: PART, files: 2, parts: 2, ...extra });
const start = (ids: [string, string, boolean][], folderId: string | null = null) => as((tx) => startDriveImport(tx, scope, { sources: ids.map(([id, name, f]) => ({ id, name, folder: f })), folderId }));
const results = async (id: string) => {
  const [job] = await as((tx) => listDriveImports(tx, subAccountId, { id }));
  const files = await as((tx) => driveImportFiles(tx, subAccountId, id));
  return { job: job!, files: Object.fromEntries(files.map((f) => [f.name, f])) };
};
const libraryRows = async () => {
  const paths = libraryPaths(await as((tx) => listLibraryFolders(tx, subAccountId)));
  const rows = await t.admin.execute<{ name: string; mime: string; bucket: string; storage: string; path: string; size: string; folder_id: string | null; created_by: string }>(sql`select name, mime, bucket, storage, path, size_bytes::text as size, folder_id, created_by from public.media_assets order by lower(name) collate "C"`);
  return [...rows].map((r) => ({ ...r, folder: r.folder_id ? paths.get(r.folder_id) : null }));
};
const zip = Buffer.from("PK\x05\x06" + "\0".repeat(18), "latin1");
const docx = await (async () => {
  const { default: JSZip } = await import("jszip");
  const z = new JSZip();
  z.file("[Content_Types].xml", "<Types/>");
  z.file("word/document.xml", "<w:document/>");
  return z.generateAsync({ type: "nodebuffer" });
})();

describe("Google Drive import", () => {
  it("copies a folder with folders inside it, straight to R2 in parts, and says what it skipped", async () => {
    const video = randomBytes(5 * PART + 321);
    video.write("ftypmp42", 4, "latin1");
    const drive = new FakeDrive([
      folder("folder-1", "Client course"),
      folder("folder-2", "Week 1", "folder-1"),
      folder("folder-3", "Empty", "folder-2"),
      file("video-1", "Lesson 1.mp4", "folder-2", video),
      file("html-1", "page.html", "folder-1", "<script>alert(1)</script>"),
      file("exe-1", "setup.exe", "folder-1", "MZ"),
      file("sneaky", "photo.dat", "folder-1", Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(100)])),
      file("empty-1", "empty.txt", "folder-1", ""),
      file("locked-1", "locked.pdf", "folder-1", "%PDF-1.4", { noDownload: true }),
      { id: "doc-1", name: "Script v1.2", mimeType: `${G}document`, parents: ["folder-1"], exported: docx },
      { id: "big-doc", name: "Huge doc", mimeType: `${G}document`, parents: ["folder-1"], exported: docx, tooBig: true },
      { id: "form-1", name: "Survey", mimeType: `${G}form`, parents: ["folder-1"] },
      { id: "short-1", name: "Link to zip", mimeType: `${G}shortcut`, parents: ["folder-1"], shortcutTo: "zip-1" },
      { id: "loop-1", name: "Back up", mimeType: `${G}shortcut`, parents: ["folder-2"], shortcutTo: "folder-1" },
      file("zip-1", "assets.zip", "elsewhere", zip),
      file(".store", ".DS_Store", "folder-1", "x"),
      file("gone-1", "deleted.txt", "folder-1", "x", { trashed: true }),
    ]);
    drive.pageSize = 3;
    const id = await start([["folder-1", "Client course", true]]);
    expect(await runDriveImport(deps(drive))).toBe(true);
    expect(await runDriveImport(deps(drive))).toBe(false);

    const { job, files } = await results(id);
    expect(job).toMatchObject({ status: "done", error: null, waiting: false, files: { copied: 5, failed: 0, left: 0 } });
    expect(job.bytes.done).toBe(job.bytes.total);
    expect(files["deleted.txt"]).toBeUndefined();
    const why = (n: string) => files[n]?.reason;
    expect(why("setup.exe")).toMatch(/Programs and installers/);
    expect(why("photo.dat")).toMatch(/Programs and installers/);
    expect(why("empty.txt")).toBe("The file is empty");
    expect(why("locked.pdf")).toMatch(/turned off downloading/);
    expect(why("Survey")).toBe("Google Forms can't be saved as a file");
    expect(why("Back up")).toMatch(/already in the import/);

    const rows = await libraryRows();
    expect(rows.map((r) => [r.name, r.folder, r.bucket, r.mime.split(".").pop()])).toEqual([
      ["assets.zip", "Client course", "library", "application/zip"],
      ["Huge doc.docx", "Client course", "library", "document"],
      ["Lesson 1.mp4", "Client course/Week 1", "media", "video/mp4"],
      ["page.html", "Client course", "library", "text/html"],
      ["Script v1.2.docx", "Client course", "library", "document"],
    ]);
    // The empty folder is made too, and rows are in the name of the person who started it.
    expect([...libraryPaths(await as((tx) => listLibraryFolders(tx, subAccountId))).values()]).toContain("Client course/Week 1/Empty");
    expect(rows.every((r) => r.storage === "r2" && r.created_by === owner && r.path.startsWith(`${subAccountId}/`))).toBe(true);
    const stored = (name: string) => s3.find(rows.find((r) => r.name === name)!.path)!;
    expect(stored("Lesson 1.mp4").data.equals(video)).toBe(true);
    expect(stored("Lesson 1.mp4").path.startsWith("/asr-public/")).toBe(true);
    // A web page is only ever plain bytes to download, in the private bucket.
    expect(stored("page.html").path.startsWith("/asr-private/")).toBe(true);
    expect(stored("page.html").headers).toMatchObject({ "content-type": "application/octet-stream", "content-disposition": "attachment" });
    expect(stored("Huge doc.docx").data.equals(docx)).toBe(true);
    // Nothing left behind from the files that were refused.
    expect(s3.objects.size).toBe(5);
    expect(s3.uploads.size).toBe(0);
  });

  it("a second run skips what's there unchanged, and copies what changed, moved in or was deleted here", async () => {
    const files = [folder("folder-1", "Again"), file("file-a", "a.zip", "folder-1", zip), file("file-b", "b.txt", "folder-1", "one"), file("file-c", "c.txt", "folder-1", "see")];
    const drive = new FakeDrive(files);
    await start([["folder-1", "Again", true]]);
    await runDriveImport(deps(drive));
    files[2]!.data = Buffer.from("two");
    files.push(file("file-d", "d.txt", "folder-1", "new"));
    const c = await t.admin.execute<{ id: string }>(sql`select id from public.media_assets where name = 'c.txt'`);
    await as((tx) => archiveMedia(tx, subAccountId, c[0]!.id, true));
    const again = await start([["folder-1", "Again", true]]);
    await runDriveImport(deps(drive));
    const r = await results(again);
    expect(r.job.files).toMatchObject({ copied: 3, skipped: 1 });
    expect(r.files["a.zip"]!.reason).toBe("Already in the Library, unchanged (in Again)");
    // One folder "Again", not two.
    expect((await as((tx) => listLibraryFolders(tx, subAccountId))).filter((f) => f.name === "Again")).toHaveLength(1);
  });

  it("carries on from the parts that arrived when the worker stops in the middle", async () => {
    const big = randomBytes(9 * PART + 5);
    const drive = new FakeDrive([file("big-1", "big.bin", "root", big)]);
    const id = await start([["big-1", "big.bin", false]]);
    const stopping = new AbortController();
    let sent = 0;
    s3.intercept = (method, url) => {
      if (method === "PUT" && url.searchParams.has("partNumber") && ++sent === 5) stopping.abort();
      return null;
    };
    await runDriveImport(deps(drive, { signal: stopping.signal, parts: 1 }));
    s3.intercept = undefined;
    expect((await results(id)).job.status).toBe("copying");
    expect(s3.uploads.size).toBe(1);
    // Its hold runs out; the next worker takes over.
    expect(await runDriveImport(deps(drive, { worker: "w2" }))).toBe(false);
    await t.admin.execute(sql`update public.drive_import_jobs set lease_until = now() - interval '1 second'`);
    s3.calls = [];
    expect(await runDriveImport(deps(drive, { worker: "w2" }))).toBe(true);
    const parts = s3.calls.filter((c) => c.includes("partNumber"));
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.length).toBeLessThanOrEqual(6);
    expect((await results(id)).job).toMatchObject({ status: "done", files: { copied: 1 } });
    expect(s3.find((await libraryRows())[0]!.path)!.data.equals(big)).toBe(true);
  });

  it("tries again when Google or R2 is busy, and gives up on one file without losing the others", async () => {
    const drive = new FakeDrive([file("good-1", "good.txt", "root", "good"), file("bad-1", "bad.txt", "root", "bad")]);
    let busy = 0;
    drive.intercept = (url) => {
      if (url.pathname.endsWith("/good-1") && url.searchParams.get("alt") === "media" && busy++ < 2) return { status: 429, body: "{}" };
      if (url.pathname.endsWith("/bad-1") && url.searchParams.get("alt") === "media") return { status: 500, body: "{}" };
      return null;
    };
    const id = await start([["good-1", "good.txt", false], ["bad-1", "bad.txt", false]]);
    await runDriveImport(deps(drive));
    const r = await results(id);
    expect(r.job).toMatchObject({ status: "done", files: { copied: 1, failed: 1 } });
    expect(r.files["bad.txt"]!.reason).toMatch(/busy/);
  });

  it("stops when asked, when the connection is lost, and at the storage limit", async () => {
    const drive = new FakeDrive([file("one-1", "one.bin", "root", randomBytes(3 * PART)), file("two-1", "two.txt", "root", "2")]);
    // Asked to stop while a part is on its way.
    const id = await start([["one-1", "one.bin", false]]);
    s3.intercept = (method, url) => {
      if (method === "PUT" && url.searchParams.has("partNumber")) void as((tx) => cancelDriveImport(tx, id));
      return null;
    };
    await runDriveImport(deps(drive, { parts: 1, heartbeatMs: 5, sleep: async () => undefined }));
    s3.intercept = undefined;
    await vi.waitFor(async () => expect((await results(id)).job.status).toBe("cancelled"));
    expect(await libraryRows()).toEqual([]);

    drive.connected = false;
    const lost = await start([["two-1", "two.txt", false]]);
    await runDriveImport(deps(drive));
    expect((await results(lost)).job).toMatchObject({ status: "failed", error: expect.stringMatching(/Connect Google Drive again/) });
    expect((await as((tx) => driveConnection(tx, owner)))!.error).toMatch(/expired or was removed/);
    await expect(start([["two-1", "two.txt", false]])).rejects.toThrow(/Connect Google Drive again/);
    drive.connected = true;
    await as((tx) => saveDriveConnection(tx, { email: "team@example.com", refreshToken: "refresh" }));

    await as((tx) => setClientStorageLimit(tx, subAccountId, 1024 * 2));
    const full = await start([["one-1", "one.bin", false], ["two-1", "two.txt", false]]);
    await runDriveImport(deps(drive));
    const r = await results(full);
    expect(r.files["one.bin"]).toMatchObject({ status: "skipped", reason: expect.stringMatching(/storage limit .* is reached/) });
    expect(r.files["two.txt"]!.status).toBe("copied");
    await as((tx) => setClientStorageLimit(tx, subAccountId, null));
  });

  it("only the listed Google accounts connect, and only the team sees imports", async () => {
    const drive = new FakeDrive([{ ...file("shared-1", "from-client.pdf", "x", "%PDF-"), shared: true }, folder("folder-9", "Mine")], [{ id: "shared-drive-1", name: "Team drive" }]);
    expect(await exchangeDriveCode("code", "https://app.example/cb", { fetch: drive.fetch })).toEqual({ refreshToken: "refresh", email: "team@example.com" });
    drive.email = "stranger@example.com";
    drive.calls = [];
    await expect(exchangeDriveCode("code", "https://app.example/cb", { fetch: drive.fetch })).rejects.toThrow("stranger@example.com can't be used for imports");
    // And Google is told to forget it.
    expect(drive.calls.some((c) => c.startsWith("/revoke"))).toBe(true);

    const url = new URL(driveAuthorizeUrl("https://app.example/cb", "state"));
    expect(url.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/drive.readonly");
    const state = signDriveState({ subAccountId, userId: owner, folderId: null });
    expect(verifyDriveState(state)).toMatchObject({ subAccountId, userId: owner });
    expect(verifyDriveState(`${state}x`)).toBeNull();
    expect(verifyDriveState(state, Date.now() + 11 * 60_000)).toBeNull();

    const can = (email: string, agencyTeam = true) => as((tx) => canImportFromDrive(tx, { userId: owner, agencyId, agencyTeam, email }));
    expect(await can("team@example.com")).toBe(true);
    expect(await can("team@example.com", false)).toBe(false);
    expect(await can("owner@another.example")).toBe(false);

    const api = await openDrive(as, service, owner, { fetch: drive.fetch });
    expect((await browseDrive(api, { view: "shared" })).entries.map((e) => e.name)).toEqual(["from-client.pdf"]);
    expect((await browseDrive(api, { folderId: "root" })).entries).toMatchObject([{ name: "Mine", folder: true }]);
    expect((await browseDrive(api, { view: "drives" })).entries).toMatchObject([{ id: "shared-drive-1", folder: true }]);
    expect((await browseDrive(api, { search: "CLIENT" })).entries).toHaveLength(1);

    await disconnectDrive(as, service, owner, { fetch: drive.fetch });
    expect(await as((tx) => driveConnection(tx, owner))).toBeNull();
    await expect(openDrive(as, service, owner)).rejects.toThrow("Connect your Google account first");
  });

  it("reads links and names", () => {
    const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz";
    expect(driveIdOf(`https://drive.google.com/drive/folders/${id}?resourcekey=0-abc&usp=sharing`)).toEqual({ id, resourceKey: "0-abc" });
    expect(driveIdOf(`https://docs.google.com/document/d/${id}/edit`)).toEqual({ id });
    expect(driveIdOf(id)).toEqual({ id });
    expect(driveIdOf(`https://evil.example/d/${id}`)).toBeNull();
    expect(driveFileName("Report v1.2", { mime: "x" }, "docx")).toBe("Report v1.2.docx");
    expect(driveFileName("a/b\\c", fileTypeOf("x.pdf"))).toBe("a-b-c.pdf");
    expect(driveFileName(`${"x".repeat(300)}.mp4`, fileTypeOf("x.mp4"))).toMatch(/^x{196}\.mp4$/);
    expect(driveSkipReason({ name: "big.mkv", mimeType: "video/x-matroska", size: String(20 * 1024 ** 3 + 1) })).toMatch(/up to 20 GB/);
    expect(driveSkipReason({ name: "big.mkv", mimeType: "video/x-matroska", size: String(20 * 1024 ** 3) })).toBeNull();
  });

  it("empties the storage trash", async () => {
    const r2 = r2Client(r2Config()!, s3.fetch);
    const key = `${subAccountId}/c/x.pdf`;
    await r2.put("library", key, Buffer.from("x"), "application/pdf");
    await t.admin.execute(sql`insert into public.storage_trash (path) values (${key})`);
    expect(await emptyStorageTrash(service, r2)).toBe(1);
    expect(s3.objects.size).toBe(0);
    expect(await emptyStorageTrash(service, r2)).toBe(0);
  });
});
