import { mediaAssets, mediaShortLinks, withAnon, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  findPublicFile,
  getFilePublicLink,
  getLibraryFile,
  linkOnClientDomain,
  listLibraryFiles,
  mediaFileUrl,
  pickLibraryMedia,
  PUBLIC_FILE_STREAM_MAX_BYTES,
  publicFileResponse,
  replaceLibraryFile,
  setFilePublicLink,
  shareableFileLink,
  type PublicLibraryFile,
} from "../src";

// Public links to private Library documents (docs/ONBOARDING-REVAMP.md §4 "Public links").

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let sub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const open = (path: string) => withAnon(t.admin, (tx) => findPublicFile(tx, path.split("/").at(-1)!));
const turn = (id: string, on: boolean, userId = owner) => as(userId, (tx) => setFilePublicLink(tx, { subAccountId: sub, userId }, id, on));

async function file(name: string, extra: Partial<typeof mediaAssets.$inferInsert> = {}) {
  const [row] = await t.admin
    .insert(mediaAssets)
    .values({ agencyId, subAccountId: sub, name, bucket: "library", path: `${sub}/docs/${name}`, mime: "application/pdf", sizeBytes: 10, ...extra })
    .returning({ id: mediaAssets.id });
  return row!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("links-owner@example.com");
  outsider = await t.createUser("links-outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-links" }));
  sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Client Co" }));
  await as(outsider, (tx) => createAgency(tx, { name: "Elsewhere", slug: "elsewhere-links" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("a document's public link", () => {
  it("is off until it's turned on, stops at once when turned off, and comes back the same", async () => {
    const id = await file("offer.pdf");
    expect(await as(owner, (tx) => getFilePublicLink(tx, sub, id))).toMatchObject({ enabled: false, path: null });
    expect(await turn(id, false)).toMatchObject({ enabled: false, path: null });
    const on = await turn(id, true);
    expect(on.path).toMatch(/^\/files\/[0-9a-f]{32}$/);
    expect(on.enabled).toBe(true);
    expect(await open(on.path!)).toEqual({ bucket: "library", storage: "supabase", path: `${sub}/docs/offer.pdf`, mime: "application/pdf", name: "offer.pdf", sizeBytes: 10 });
    expect((await turn(id, true)).path).toBe(on.path);
    expect((await as(owner, (tx) => listLibraryFiles(tx, sub, { folderId: null }))).find((f) => f.id === id)).toMatchObject({ publicLink: true });

    expect(await turn(id, false)).toMatchObject({ enabled: false, path: on.path });
    expect(await open(on.path!)).toBeNull();
    expect((await as(owner, (tx) => getLibraryFile(tx, sub, id)))!.publicLink).toBeUndefined();
    expect((await turn(id, true)).path).toBe(on.path);

    // Archived: closed too, and it can't be turned on.
    await t.admin.update(mediaAssets).set({ deletedAt: new Date() }).where(eq(mediaAssets.id, id));
    expect(await open(on.path!)).toBeNull();
    expect(await as(owner, (tx) => getFilePublicLink(tx, sub, id))).toMatchObject({ enabled: false, archived: true });
    await expect(turn(id, true)).rejects.toThrow("Restore it first");
  });

  it("is only for the account's own people, and never for images and videos", async () => {
    const id = await file("secret.pdf");
    await expect(turn(id, true, outsider)).rejects.toThrow("isn't in this Library");
    await expect(as(outsider, (tx) => getFilePublicLink(tx, sub, id))).rejects.toThrow("isn't in this Library");
    const image = await file("logo.png", { bucket: "media", path: `${sub}/brand/logo.png`, mime: "image/png" });
    await expect(turn(image, true)).rejects.toThrow("already have a public address");
    expect(await t.admin.select().from(mediaShortLinks).where(eq(mediaShortLinks.mediaAssetId, id))).toEqual([]);
  });

  it("copied before (a /f/ code) keeps working until it's turned off", async () => {
    const id = await file("earlier.pdf");
    await t.admin.insert(mediaShortLinks).values({ code: "k3x9q2ab", mediaAssetId: id, agencyId, subAccountId: sub, createdBy: owner });
    expect(await open("/f/k3x9q2ab")).toMatchObject({ name: "earlier.pdf" });
    expect(await as(owner, (tx) => getFilePublicLink(tx, sub, id))).toMatchObject({ enabled: true });
    await turn(id, false);
    expect(await open("/f/k3x9q2ab")).toBeNull();
  });

  it("opens the new version after the file is replaced; the older one is under Archived", async () => {
    const id = await file("price list.pdf");
    const { path } = await turn(id, true);
    const next = await file("prices-2027.pdf", { sizeBytes: 99, storage: "r2" });
    await expect(as(outsider, (tx) => replaceLibraryFile(tx, sub, id, next))).rejects.toThrow("isn't in this Library");
    expect(await as(owner, (tx) => replaceLibraryFile(tx, sub, id, next))).toMatchObject({ id, name: "price list.pdf", sizeBytes: 99, publicLink: true });
    expect(await open(path!)).toMatchObject({ path: `${sub}/docs/prices-2027.pdf`, storage: "r2", name: "price list.pdf", sizeBytes: 99 });
    expect(await as(owner, (tx) => getLibraryFile(tx, sub, next))).toMatchObject({ archived: true, path: `${sub}/docs/price list.pdf`, storage: "supabase" });
    // Another type takes the new file's name; an image can't take a document's place.
    const word = await file("prices.docx", { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
    expect(await as(owner, (tx) => replaceLibraryFile(tx, sub, id, word))).toMatchObject({ name: "prices.docx" });
    const image = await file("prices.png", { bucket: "media", path: `${sub}/other/prices.png`, mime: "image/png" });
    await expect(as(owner, (tx) => replaceLibraryFile(tx, sub, id, image))).rejects.toThrow("Only documents can be replaced");
  });

  it("is made (or turned on again) when the file is picked for a message or a button", async () => {
    const id = await file("guide.pdf");
    const scope = { subAccountId: sub, userId: owner };
    const picked = await as(owner, (tx) => shareableFileLink(tx, scope, id));
    expect(picked).toMatchObject({ turnedOn: true, name: "guide.pdf" });
    expect(await as(owner, (tx) => shareableFileLink(tx, scope, id))).toEqual({ ...picked, turnedOn: false });
    const image = await file("flyer.png", { bucket: "media", path: `${sub}/other/flyer.png`, mime: "image/png" });
    expect((await as(owner, (tx) => shareableFileLink(tx, scope, image))).path).toMatch(/^\/f\/[0-9a-z]{8}$/);
    const names = (await as(owner, (tx) => pickLibraryMedia(tx, sub, { kind: "link" }))).files.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(["guide.pdf", "flyer.png"]));
    expect((await as(owner, (tx) => pickLibraryMedia(tx, sub, { kind: "media" }))).files.map((f) => f.name)).not.toContain("guide.pdf");
  });

  it("moves to the client's own domain with the page it's on", () => {
    const token = "a".repeat(32);
    expect(linkOnClientDomain(`https://crm.example.com/files/${token}`, { appOrigin: "https://crm.example.com", domainOrigin: "https://www.coach.in", subAccountId: sub })).toBe(`https://www.coach.in/files/${token}`);
  });
});

describe("opening a public link", () => {
  const pdf: PublicLibraryFile = { bucket: "library", storage: "r2", path: "s/docs/a.pdf", mime: "application/pdf", name: "Price list ₹", sizeBytes: 9 };
  const signed: [string, number, string | undefined][] = [];
  const store = () => ({ signedUrl: async (path: string, seconds: number, download?: string) => (signed.push([path, seconds, download]), `https://files.example/${path}?sig=${signed.length}`) });
  const asked: Record<string, string>[] = [];
  const storage = (status: number, body: string | null, headers: Record<string, string> = {}) =>
    (async (_url: string, init: { headers: Record<string, string> }) => (asked.push(init.headers), new Response(body, { status, headers }))) as unknown as typeof fetch;
  const visit = (file: PublicLibraryFile, f: typeof fetch, init: RequestInit = {}) => publicFileResponse(file, new Request("https://crm.example.com/files/x", init), { store, f });

  it("gives a PDF itself, to open in the browser, never cached or indexed", async () => {
    const res = (await visit(pdf, storage(200, "%PDF-1.7\n", { "content-type": "application/octet-stream", "cache-control": "public, max-age=31536000", "content-length": "9", etag: '"v1"' })))!;
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("%PDF-1.7\n");
    expect(Object.fromEntries(res.headers)).toEqual({
      "accept-ranges": "bytes",
      "cache-control": "private, no-store",
      "content-disposition": `inline; filename="Price list _.pdf"; filename*=UTF-8''${encodeURIComponent("Price list ₹.pdf")}`,
      "content-length": "9",
      "content-type": "application/pdf",
      etag: '"v1"',
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow, noarchive",
    });
  });

  it("gives the part a viewer or player asks for", async () => {
    const res = (await visit(pdf, storage(206, "%PDF", { "content-range": "bytes 0-3/9", "content-length": "4" }), { headers: { range: "bytes=0-3", cookie: "secret=1" } }))!;
    expect([res.status, res.headers.get("content-range"), res.headers.get("content-length")]).toEqual([206, "bytes 0-3/9", "4"]);
    expect(asked.at(-1)).toEqual({ "accept-encoding": "identity", range: "bytes=0-3" });
    expect((await visit(pdf, storage(416, "<Error/>", { "content-range": "bytes */9" }), { headers: { range: "bytes=50-" } }))!.status).toBe(416);
  });

  it("answers HEAD without reading the file", async () => {
    const res = (await visit(pdf, (() => Promise.reject(new Error("read"))) as never, { method: "HEAD" }))!;
    expect([res.status, res.headers.get("content-length"), res.headers.get("content-type"), res.body]).toEqual([200, "9", "application/pdf", null]);
  });

  it("only ever downloads what a browser shouldn't open, from storage and not from the app's address; big files too", async () => {
    const never = (() => Promise.reject(new Error("read"))) as never;
    const html = (await visit({ ...pdf, mime: "text/html", name: "page.html" }, never))!;
    expect([html.status, html.headers.get("cache-control"), html.headers.get("x-robots-tag")]).toEqual([302, "private, no-store", "noindex, nofollow, noarchive"]);
    expect(html.headers.get("location")).toMatch(/^https:\/\/files\.example\//);
    expect(signed.at(-1)).toEqual([pdf.path, 600, "page.html"]);
    expect((await visit({ ...pdf, sizeBytes: PUBLIC_FILE_STREAM_MAX_BYTES + 1 }, never))!.status).toBe(302);
    expect(signed.at(-1)).toEqual([pdf.path, 600, undefined]);
    const image = { ...pdf, bucket: "media" as const, path: "s/other/a.png", mime: "image/png" };
    expect((await visit(image, never))!.headers.get("location")).toBe(mediaFileUrl({ path: image.path, storage: "r2" }));
  });

  it("says a file storage doesn't have is gone, and fails when storage does", async () => {
    expect(await visit(pdf, storage(404, "<Error/>"))).toBeNull();
    expect(await visit(pdf, storage(400, "{}"))).toBeNull();
    await expect(visit(pdf, storage(503, "busy"))).rejects.toThrow("503");
  });
});
