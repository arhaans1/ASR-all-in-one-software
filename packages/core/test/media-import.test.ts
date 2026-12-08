import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { canAddMedia, checkMediaFile, decodeBase64File, directDownloadUrl, downloadPublicFile, mediaImportPath, mediaImportStore, sniffMedia } from "../src/media-import";

// MCP media imports (no database): share links → direct downloads, public-address checks on every redirect,
// file types from their bytes, size limits, content-named paths and the server-key store's requests.
const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: "#123456" } }).png().toBuffer();
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]);
const SUB = "11111111-2222-4333-8444-555555555555";
const publicDns = async () => ["93.184.216.34"];

function serve(routes: Record<string, () => Response>) {
  const seen: string[] = [];
  const f = (async (url: string | URL) => {
    seen.push(String(url));
    const r = routes[String(url)];
    if (!r) throw new Error(`unexpected ${url}`);
    return r();
  }) as typeof fetch;
  return { f, seen };
}

describe("media imports", () => {
  it("turns Google Drive and Dropbox share links into direct downloads", () => {
    expect(directDownloadUrl("https://drive.google.com/file/d/1AbCdEfGhIjKlMn_op-Q/view?usp=sharing")).toBe("https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMn_op-Q&export=download&confirm=t");
    expect(directDownloadUrl("https://drive.google.com/open?id=1AbCdEfGhIjKlMn_op-Q")).toBe("https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMn_op-Q&export=download&confirm=t");
    expect(directDownloadUrl("https://drive.google.com/uc?export=download&id=1AbCdEfGhIjKlMn_op-Q")).toContain("id=1AbCdEfGhIjKlMn_op-Q");
    expect(() => directDownloadUrl("https://drive.google.com/drive/folders/abc")).toThrow("not a folder");
    // A Google Docs document: its Word export (docs import).
    expect(directDownloadUrl("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit")).toBe("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/export?format=docx");
    expect(directDownloadUrl("https://www.dropbox.com/s/xyz/cover.png?dl=0")).toBe("https://www.dropbox.com/s/xyz/cover.png?dl=1");
    expect(directDownloadUrl("https://cdn.example.test/a.png")).toBe("https://cdn.example.test/a.png");
  });

  it("downloads through redirects, checking each address, and names the file", async () => {
    const { f, seen } = serve({
      "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMn_op-Q&export=download&confirm=t": () => new Response(null, { status: 302, headers: { location: "https://files.example.test/x" } }),
      "https://files.example.test/x": () => new Response(png, { headers: { "content-type": "image/png", "content-disposition": 'attachment; filename="Cover Art.png"' } }),
    });
    const got = await downloadPublicFile("https://drive.google.com/file/d/1AbCdEfGhIjKlMn_op-Q/view", { fetch: f, lookup: publicDns });
    expect(got.name).toBe("Cover Art.png");
    expect(got.data.equals(png)).toBe(true);
    expect(seen).toHaveLength(2);
  });

  it("refuses private addresses, also behind a redirect, and plain http", async () => {
    await expect(downloadPublicFile("https://intranet.example.test/a.png", { fetch: serve({}).f, lookup: async () => ["10.0.0.5"] })).rejects.toThrow("isn't public");
    const { f } = serve({ "https://cdn.example.test/a.png": () => new Response(null, { status: 301, headers: { location: "https://169.254.169.254/latest/meta-data" } }) });
    await expect(downloadPublicFile("https://cdn.example.test/a.png", { fetch: f, lookup: publicDns })).rejects.toThrow("isn't public");
    await expect(downloadPublicFile("http://cdn.example.test/a.png", { fetch: serve({}).f, lookup: publicDns })).rejects.toThrow("Only https://");
  });

  it("a Drive sign-in page, an error status or a file over 50 MB is refused", async () => {
    const drive = "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMn_op-Q&export=download&confirm=t";
    await expect(downloadPublicFile(drive, { fetch: serve({ [drive]: () => new Response("<html>", { headers: { "content-type": "text/html" } }) }).f, lookup: publicDns })).rejects.toThrow("Anyone with the link");
    await expect(downloadPublicFile("https://cdn.example.test/gone.png", { fetch: serve({ "https://cdn.example.test/gone.png": () => new Response("", { status: 404 }) }).f, lookup: publicDns })).rejects.toThrow("answered 404");
    const big = "https://cdn.example.test/big.mp4";
    await expect(downloadPublicFile(big, { fetch: serve({ [big]: () => new Response("x", { headers: { "content-length": String(60 * 1024 * 1024) } }) }).f, lookup: publicDns })).rejects.toThrow("over 50 MB");
  });

  it("knows files by their bytes and checks images are readable", async () => {
    expect(sniffMedia(png)).toMatchObject({ mime: "image/png", ext: "png" });
    expect(sniffMedia(mp4)).toMatchObject({ mime: "video/mp4", video: true });
    expect(sniffMedia(Buffer.from("%PDF-1.7 hello world"))).toBeNull();
    await expect(checkMediaFile(png)).resolves.toMatchObject({ mime: "image/png", width: 4, height: 3 });
    await expect(checkMediaFile(mp4)).resolves.toMatchObject({ mime: "video/mp4", width: null });
    await expect(checkMediaFile(Buffer.from("%PDF-1.7 hello world"))).rejects.toThrow("Only PNG, JPEG, WebP and GIF");
    const broken = Buffer.concat([png.subarray(0, 16), Buffer.alloc(32)]);
    await expect(checkMediaFile(broken)).rejects.toThrow("isn't a readable image");
  });

  it("decodes base64 with or without a data: prefix", () => {
    expect(decodeBase64File(`data:image/png;base64,${png.toString("base64")}`).equals(png)).toBe(true);
    expect(decodeBase64File(png.toString("base64")).equals(png)).toBe(true);
    expect(() => decodeBase64File("not base64 !!")).toThrow("isn't valid base64");
  });

  it("names files by their content (same file, same path) inside the account's folder", () => {
    const p = mediaImportPath(SUB, "brand", png, "png");
    expect(p).toMatch(new RegExp(`^${SUB}/brand/[0-9a-f]{40}\\.png$`));
    expect(mediaImportPath(SUB, "brand", png, "png")).toBe(p);
    expect(mediaImportPath(SUB, "../x", png, "png")).toMatch(new RegExp(`^${SUB}/other/`));
  });

  it("the store writes to the media bucket with the server key and gives the public address", async () => {
    const reqs: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => (reqs.push({ url, init }), new Response("{}"))) as unknown as typeof fetch;
    const store = mediaImportStore({ NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.test/", SUPABASE_SECRET_KEY: "server-key" }, f);
    await store.put(`${SUB}/brand/abc.png`, png, "image/png");
    expect(reqs[0]!.url).toBe(`https://proj.supabase.test/storage/v1/object/media/${SUB}/brand/abc.png`);
    expect(reqs[0]!.init.headers).toMatchObject({ authorization: "Bearer server-key", "content-type": "image/png", "x-upsert": "true" });
    expect(store.publicUrl(`${SUB}/brand/abc.png`)).toBe(`https://proj.supabase.test/storage/v1/object/public/media/${SUB}/brand/abc.png`);
    await expect(mediaImportStore({}, f).put("x", png, "image/png")).rejects.toThrow("aren't set up");
  });

  it("canAddMedia asks app.media_can as the person", async () => {
    const tx = { execute: async () => [{ ok: true }] } as never;
    expect(await canAddMedia(tx, SUB)).toBe(true);
    expect(await canAddMedia({ execute: async () => [{ ok: false }] } as never, SUB)).toBe(false);
  });
});
