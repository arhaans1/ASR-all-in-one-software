import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import JSZip from "jszip";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  agencyStorage,
  assertStorageRoom,
  blockedFileReason,
  bytesLabel,
  bytesReader,
  createAgency,
  createSubAccount,
  detectFileType,
  fileExtension,
  fileStore,
  fileTypeOf,
  heicPreview,
  importFile,
  importLibraryFile,
  inspectFile,
  isJunkFile,
  MAX_FILE_BYTES,
  openPublicFile,
  opensInline,
  pieces,
  r2Client,
  r2Config,
  r2FileHeaders,
  r2Reader,
  readUploadTicket,
  setClientStorageLimit,
  signUploadTicket,
  storageLimitBytes,
  storageStatus,
  storedContentType,
  storedFileType,
  streamToR2,
  withExtension,
  zipNames,
  type UploadTicket,
} from "../src";
import { FAKE_R2_ENV, FakeR2 } from "./fake-r2";

// Files of any size and type in the Library and on contacts (docs/R2.md): what's allowed, how a file is checked without
// reading all of it, and copying big ones into R2 in parts.
Object.assign(process.env, { ...FAKE_R2_ENV, APP_ENCRYPTION_KEY: randomBytes(32).toString("base64") });

const MB = 1024 * 1024;
const zipOf = async (names: string[]) => {
  const z = new JSZip();
  for (const n of names) z.file(n, "x");
  return z.generateAsync({ type: "nodebuffer" });
};
const look = (name: string, data: Uint8Array | string) => inspectFile(bytesReader(typeof data === "string" ? new TextEncoder().encode(data) : data), fileTypeOf(name));

/** An old Office file (DOC, XLS) with these parts in its directory. */
function ole(names: string[]): Buffer {
  const b = Buffer.alloc(512 * 3);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(b);
  b.writeUInt16LE(9, 30);
  b.writeUInt32LE(1, 48); // The directory is sector 1.
  b.writeUInt32LE(0xfffffffe, 68);
  b.fill(0xff, 76, 512);
  b.writeUInt32LE(0, 76); // The allocation table is sector 0.
  b.fill(0xff, 512, 1024);
  b.writeUInt32LE(0xfffffffd, 512);
  b.writeUInt32LE(0xfffffffe, 516);
  names.forEach((n, i) => {
    const at = 1024 + i * 128;
    b.write(n, at, "utf16le");
    b.writeUInt16LE((n.length + 1) * 2, at + 64);
    b[at + 66] = 1;
  });
  return b;
}

describe("file types", () => {
  it("takes every asked-for type, and keeps what runs or could run out of the public bucket", () => {
    const by = (names: string) => names.split(" ").map((e) => fileTypeOf(`file.${e}`));
    for (const t of by("mp4 mov m4v webm avi mkv")) expect(t.kind, t.ext).toBe("video");
    for (const t of by("jpg jpeg png gif webp heic heif svg tiff tif cr3 dng nef arw")) expect(t.kind, t.ext).toBe("image");
    for (const t of by("mp3 m4a wav aac ogg")) expect(t.kind, t.ext).toBe("audio");
    for (const t of by("pdf doc docx xls xlsx ppt pptx csv txt rtf md")) expect(t.kind, t.ext).toBe("document");
    for (const t of by("psd ai eps cdr indd")) expect(t.kind, t.ext).toBe("design");
    for (const t of by("zip rar")) expect(t.kind, t.ext).toBe("archive");
    for (const t of by("woff woff2 ttf otf eot")) expect(t.kind, t.ext).toBe("font");
    for (const t of by("svg html htm json css js zip rar srt vtt psd txt csv xyz")) {
      expect(t.bucket, t.ext).toBe("library");
      expect(opensInline(t.mime), t.ext).toBe(false);
      expect(storedContentType(t.mime), t.ext).toBe("application/octet-stream");
      expect(r2FileHeaders(t.mime)["content-disposition"], t.ext).toBe("attachment");
    }
    // Shown in place, as before.
    expect(fileTypeOf("a.pdf")).toMatchObject({ bucket: "library", mime: "application/pdf" });
    expect(r2FileHeaders("application/pdf")).not.toHaveProperty("content-disposition");
    expect(fileTypeOf("a.mp4").bucket).toBe("media");
    // Anything else that isn't dangerous is kept as it is.
    expect(fileTypeOf("thing.blend")).toMatchObject({ ext: "blend", mime: "application/octet-stream", kind: "other" });
    // The name wins over what a browser says; an unknown ending isn't believed to be a picture.
    expect(fileTypeOf("a.html", "image/png").mime).toBe("text/html");
    expect(fileTypeOf("a.weird", "image/png").bucket).toBe("library");
    expect(fileTypeOf("constructor.constructor").mime).toBe("application/octet-stream");
    expect(MAX_FILE_BYTES).toBe(20 * 1024 ** 3);
  });

  it("blocks programs, installers and Office files with macros, however the name is dressed up", () => {
    for (const e of "exe msi bat cmd com scr pif vbs ps1 sh app dmg pkg deb rpm dll sys apk jar".split(" ")) expect(blockedFileReason(`x.${e}`), e).toMatch(/Programs and installers/);
    for (const e of "docm xlsm pptm dotm xltm potm ppsm xlam".split(" ")) expect(blockedFileReason(`x.${e}`), e).toMatch(/macros/);
    for (const n of ["report.pdf.exe", "A.EXE", "a.exe ", "a.exe.", "a.e\u200bxe", "invoice\u202efdp.exe", "dir/a.exe"]) expect(blockedFileReason(n), n).not.toBeNull();
    for (const n of ["a.pdf", "exe", ".sh", "my.exe.pdf", "setup.zip", "script.js"]) expect(blockedFileReason(n), n).toBeNull();
    expect(fileExtension("a.TAR.GZ")).toBe("gz");
  });

  it("names, labels and sizes", () => {
    expect(withExtension("Report", "application/pdf")).toBe("Report.pdf");
    expect(withExtension("Report.docx", "application/pdf")).toBe("Report.docx");
    expect(storedFileType({ mime: "application/octet-stream", name: "a.blend" })).toEqual({ kind: "other", label: "BLEND" });
    expect([0, 500, 4096, 12.5 * MB, 1.25 * 1024 ** 3, 20 * 1024 ** 3].map(bytesLabel)).toEqual(["0 KB", "500 B", "4 KB", "12.5 MB", "1.25 GB", "20 GB"]);
    expect([".DS_Store", "Thumbs.db", "._a.jpg", "~$doc.docx"].every(isJunkFile)).toBe(true);
    expect(isJunkFile("a.jpg")).toBe(false);
    // A picture's bytes win over a wrong name; other kinds go by the name.
    expect(detectFileType("photo.pdf", "", "image/png").mime).toBe("image/png");
    expect(detectFileType("voice.m4a", "", "video/mp4").mime).toBe("audio/mp4");
    expect(detectFileType("", "", "video/mp4").mime).toBe("video/mp4");
  });
});

describe("checking files without reading all of them", () => {
  it("finds programs under another name", async () => {
    const pe = Buffer.alloc(200);
    pe.write("MZ");
    pe.writeUInt32LE(128, 60);
    pe.write("PE\0\0", 128, "latin1");
    const dmg = Buffer.alloc(2048);
    dmg.write("koly", 2048 - 512);
    for (const [name, data] of [
      ["a.txt", pe],
      ["a.jpg", pe],
      ["a.bin", Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1])],
      ["a.dat", Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 1])],
      ["a.img", dmg],
      ["game.zip", await zipOf(["AndroidManifest.xml", "classes.dex"])],
      ["lib.zip", await zipOf(["META-INF/MANIFEST.MF", "com/x/A.class"])],
    ] as const)
      expect((await look(name, data)).problem, name).toMatch(/Programs and installers/);
    // Text that happens to start with MZ, and a normal ZIP, are fine.
    expect((await look("a.txt", "MZ is a prefix of nothing here")).problem).toBeNull();
    expect((await look("a.zip", await zipOf(["readme.txt", "run.exe"]))).problem).toBeNull();
  });

  it("wants Office files real and without macros, pictures and PDFs readable", async () => {
    const word = ["[Content_Types].xml", "word/document.xml"];
    expect((await look("a.docx", await zipOf(word))).problem).toBeNull();
    expect((await look("a.docx", await zipOf([...word, "word/vbaProject.bin"]))).problem).toMatch(/macros/);
    expect((await look("a.zip", await zipOf([...word, "word/vbaProject.bin"]))).problem).toMatch(/macros/);
    expect((await look("a.docx", await zipOf(["x.txt"]))).problem).toMatch(/readable Word file/);
    expect((await look("a.docx", ole(["Root Entry", "EncryptedPackage"]))).problem).toMatch(/password/);
    expect((await look("a.xls", ole(["Root Entry", "Workbook"]))).problem).toBeNull();
    expect((await look("a.xls", ole(["Root Entry", "_VBA_PROJECT_CUR"]))).problem).toMatch(/macros/);
    expect((await look("a.blah", ole(["Root Entry", "_VBA_PROJECT"]))).problem).toMatch(/macros/);
    expect((await look("a.pdf", "%PDF-1.7")).problem).toBeNull();
    expect((await look("a.pdf", "<html>")).problem).toMatch(/readable PDF/);
    expect((await look("a.jpg", "<html>")).problem).toMatch(/readable image/);
    expect((await look("a.txt", "")).problem).toMatch(/empty/);
    const png = await sharp({ create: { width: 30, height: 20, channels: 3, background: "red" } }).png().toBuffer();
    expect(await look("a.png", png)).toEqual({ problem: null, width: 30, height: 20 });
    const heic = readFileSync(new URL("./fixtures/photo.heic", import.meta.url));
    expect((await look("a.heic", heic)).problem).toBeNull();
    expect((await look("a.jpg", heic)).problem).toMatch(/iPhone/);
  });

  it("reads a few hundred KB of a 20 GB file, not the file", async () => {
    // A ZIP whose list of contents is past 4 GB (ZIP64), in a file that's only there where it's looked at.
    const size = MAX_FILE_BYTES;
    const names = ["[Content_Types].xml", "ppt/presentation.xml", "ppt/media/big.mp4"];
    const list = Buffer.concat(
      names.map((n) => {
        const h = Buffer.alloc(46);
        h.writeUInt32LE(0x02014b50, 0);
        h.writeUInt16LE(n.length, 28);
        return Buffer.concat([h, Buffer.from(n)]);
      }),
    );
    const end = Buffer.alloc(56 + 20 + 22);
    const listAt = size - end.length - list.length;
    end.writeUInt32LE(0x06064b50, 0);
    end.writeBigUInt64LE(3n, 32);
    end.writeBigUInt64LE(BigInt(list.length), 40);
    end.writeBigUInt64LE(BigInt(listAt), 48);
    end.writeUInt32LE(0x07064b50, 56);
    end.writeBigUInt64LE(BigInt(size - end.length), 64);
    end.writeUInt32LE(0x06054b50, 76);
    end.writeUInt16LE(0xffff, 86);
    end.writeUInt32LE(0xffffffff, 88);
    end.writeUInt32LE(0xffffffff, 92);
    const tail = Buffer.concat([list, end]);
    let bytes = 0;
    const reader = {
      size,
      read: async (a: number, b: number) => {
        bytes += b - a;
        const out = Buffer.alloc(b - a);
        if (a === 0) out.set([0x50, 0x4b, 3, 4]);
        for (let i = Math.max(a, listAt); i < b; i++) out[i - a] = tail[i - listAt]!;
        return out;
      },
    };
    expect(await zipNames(reader)).toEqual(names);
    expect((await inspectFile(reader, fileTypeOf("deck.pptx"))).problem).toBeNull();
    expect(bytes).toBeLessThan(500_000);
  });

  it("makes a WebP browsers can show of an iPhone photo", async () => {
    const heic = readFileSync(new URL("./fixtures/photo.heic", import.meta.url));
    const webp = await heicPreview(heic);
    const img = sharp(webp!);
    expect(await img.metadata()).toMatchObject({ format: "webp", width: 256, height: 128 });
    const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
    // Left red, right blue.
    expect(at(40, 60)[0]).toBeGreaterThan(200);
    expect(at(210, 60)[2]).toBeGreaterThan(200);
    expect(await heicPreview(new TextEncoder().encode("not a photo"))).toBeNull();
  });
});

describe("upload tickets", () => {
  const t: UploadTicket = { sub: "s", user: "u", target: { kind: "library", folderId: null, category: null }, path: "s/docs/x.zip", bucket: "library", storage: "r2", uploadId: "id", name: "x.zip", mime: "application/zip", ext: "zip", size: 5, exp: Math.floor(Date.now() / 1000) + 60 };
  it("can't be changed, used by someone else, in another account or after they run out", () => {
    const token = signUploadTicket(t);
    expect(readUploadTicket(token, { sub: "s", user: "u" })).toEqual(t);
    const [, sig] = token.split(".");
    const forged = `${Buffer.from(JSON.stringify({ ...t, size: 1, path: "other/docs/x.zip" })).toString("base64url")}.${sig}`;
    for (const [tok, who, now] of [
      [forged, { sub: "s", user: "u" }],
      [token, { sub: "s", user: "other" }],
      [token, { sub: "other", user: "u" }],
      [token, { sub: "s", user: "u" }, Date.now() + 120_000],
      ["", { sub: "s", user: "u" }],
      [null, { sub: "s", user: "u" }],
    ] as [unknown, { sub: string; user: string }, number?][])
      expect(() => readUploadTicket(tok, who, now)).toThrow("That upload isn't valid any more");
  });
});

describe("copying into R2 in parts", () => {
  let s3: FakeR2;
  let r2: ReturnType<typeof r2Client>;
  beforeEach(() => {
    s3 = new FakeR2(1);
    r2 = r2Client(r2Config()!, s3.fetch);
  });
  const chunks = async function* (data: Buffer, size: number) {
    for (let i = 0; i < data.length; i += size) yield new Uint8Array(data.subarray(i, i + size));
  };

  it("cuts a stream into even parts, tries a dropped one again, and joins them", async () => {
    const data = randomBytes(10_321);
    const cut: number[] = [];
    for await (const p of pieces(chunks(data, 777), 1000)) cut.push(p.length);
    expect(cut).toEqual([...Array(10).fill(1000), 321]);
    let dropped = false;
    s3.intercept = (_, url) => (url.searchParams.get("partNumber") === "4" && !dropped ? ((dropped = true), { status: 500 }) : null);
    const got = await streamToR2(r2, { kind: "library", key: "s/docs/x.zip", mime: "application/zip" }, pieces(chunks(data, 777), 1000));
    expect(got.size).toBe(data.length);
    expect(s3.find("x.zip")!.data.equals(data)).toBe(true);
    // The check reads it back by range.
    expect(Buffer.from(await r2Reader(r2, "library", "s/docs/x.zip", data.length).read(5000, 5010)).equals(data.subarray(5000, 5010))).toBe(true);
  });

  it("drops the upload when it fails, is too big or empty", async () => {
    const data = randomBytes(5000);
    const to = { kind: "library", key: "s/docs/x.zip", mime: "application/zip" } as const;
    s3.intercept = (_, url) => (url.searchParams.get("partNumber") === "2" ? { status: 500 } : null);
    await expect(streamToR2(r2, to, pieces(chunks(data, 777), 1000))).rejects.toThrow("R2 part upload failed");
    s3.intercept = undefined;
    await expect(streamToR2(r2, to, pieces(chunks(data, 777), 1000), { maxBytes: 3000 })).rejects.toThrow(/That file is over/);
    await expect(streamToR2(r2, to, pieces(chunks(data, 777), 1000), { deadline: 1, tooSlow: "Too slow" })).rejects.toThrow("Too slow");
    await expect(streamToR2(r2, to, pieces(chunks(Buffer.alloc(0), 1), 1000))).rejects.toThrow("empty");
    expect(s3.uploads.size).toBe(0);
    expect(s3.objects.size).toBe(0);
  });

  it("copies a stored file in parts inside R2", async () => {
    const data = randomBytes(2500);
    await r2.put("media", "s/a.mp4", data, "video/mp4");
    await r2.copyBig("media", "s/a.mp4", "library", "s/copy.mp4", data.length, r2FileHeaders("video/mp4"), 1000);
    expect(s3.find("copy.mp4")).toMatchObject({ path: "/asr-private/s/copy.mp4", headers: { "content-type": "video/mp4" } });
    expect(s3.find("copy.mp4")!.data.equals(data)).toBe(true);
  });
});

describe("files from a link", () => {
  let t: TestDb;
  let owner: string;
  let agencyId: string;
  let sub: string;
  let s3: FakeR2;
  const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    agencyId = await as((tx) => createAgency(tx, { name: "Files", slug: "files-agency" }));
    sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Client" }));
  });
  afterAll(async () => t?.cleanup());
  beforeEach(() => void (s3 = new FakeR2()));

  const deps = (body?: Buffer, headers: Record<string, string> = {}) => ({
    as,
    store: (b: "media" | "library") => fileStore(b, "r2", process.env, s3.fetch),
    r2: r2Client(r2Config()!, s3.fetch),
    open: (url: string) =>
      openPublicFile(url, {
        lookup: async () => ["93.184.216.34"] as never,
        fetch: (async () => new Response(new Uint8Array(body!), { headers })) as unknown as typeof fetch,
      }),
  });
  const add = (body: Buffer, name: string, headers: Record<string, string> = {}) => importLibraryFile(deps(body, headers), { agencyId, subAccountId: sub, userId: owner }, { url: `https://files.example.com/${name}`, name }, { category: "other", folderId: null });

  it("streams a big one straight to R2, over the old 50 MB cap, and adds the same file once", async () => {
    const big = Buffer.concat([await zipOf(["a.txt"]), Buffer.alloc(0)]);
    const body = Buffer.concat([randomBytes(52 * MB), big]);
    body.set([0x50, 0x4b, 3, 4]);
    const got = await add(body, "designs.zip");
    expect(got).toMatchObject({ existing: false, name: "designs.zip", mime: "application/zip", sizeBytes: body.length, url: null });
    const kept = [...s3.objects].filter(([k]) => k.includes("/docs/"));
    expect(kept).toHaveLength(1);
    expect(kept[0]![1].data.equals(body)).toBe(true);
    // Nothing waits in the holding place.
    expect(s3.objects.size).toBe(1);
    expect(s3.uploads.size).toBe(0);
    expect((await add(body, "designs.zip")).existing).toBe(true);
    expect(s3.objects.size).toBe(1);
  }, 60_000);

  it("refuses programs, web pages and files with no room", async () => {
    await expect(add(Buffer.from("x"), "a.exe")).rejects.toThrow(/Programs and installers/);
    await expect(add(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 1]), "a.txt")).rejects.toThrow(/Programs and installers/);
    await expect(add(Buffer.from("<html>"), "a", { "content-type": "text/html" })).rejects.toThrow("That link opens a web page, not a file.");
    await expect(add(Buffer.from("x"), "huge.zip", { "content-length": String(MAX_FILE_BYTES + 1) })).rejects.toThrow("Files can be up to 20 GB.");
    await expect(importFile(deps(), {}, "x")).rejects.toThrow("either url or base64");
    expect(s3.objects.size).toBe(0);
    await as((tx) => setClientStorageLimit(tx, sub, 53 * MB));
    await expect(add(randomBytes(2 * MB), "more.zip")).rejects.toThrow(/doesn't fit: the account uses 52 MB of its 53 MB/);
    await expect(as((tx) => assertStorageRoom(tx, sub, 1000))).resolves.toBeUndefined();
    expect(await as((tx) => storageStatus(tx, sub))).toMatchObject({ limitBytes: 53 * MB });
    expect(await as((tx) => agencyStorage(tx, agencyId))).toMatchObject([{ name: "Client", files: 1, ownLimit: 53 * MB, planLimit: null, contactBytes: 0 }]);
    await as((tx) => setClientStorageLimit(tx, sub, null));
    expect((await as((tx) => storageStatus(tx, sub))).limitBytes).toBeNull();
    expect((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.media_assets`))[0]!.n).toBe(1);
  });

  it("reads limits typed in GB", () => {
    expect([storageLimitBytes(""), storageLimitBytes(null), storageLimitBytes("50"), storageLimitBytes(0.5)]).toEqual([null, null, 50 * 1024 ** 3, 512 * MB]);
    for (const bad of ["0", "-1", "abc", "1e99"]) expect(() => storageLimitBytes(bad)).toThrow(/Give the limit in GB/);
  });
});
