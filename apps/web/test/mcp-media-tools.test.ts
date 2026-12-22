import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

// upload_media with the database and Storage replaced: the access check comes before anything is stored, files
// are checked by their bytes, the same file is one library item, a refused library row removes the stored file,
// and one bad file in a batch doesn't stop the others.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
let allowed = true;
let rows: Record<string, { id: string; name: string; deletedAt: Date | null }> = {};
let refuse = false;
vi.mock("@asr/core", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/core")>()), canAddMedia: async () => (calls.push(["can"]), allowed) }));
vi.mock(import("../../../packages/core/src/media-import"), async (importOriginal) => ({
  ...(await importOriginal()),
  findMediaByPath: (async (_tx: unknown, _s: string, path: string) => rows[path] ?? null) as never,
}));
vi.mock(import("../../../packages/core/src/library"), async (importOriginal) => ({
  ...(await importOriginal()),
  registerStoredFile: (async (_tx: unknown, _scope: unknown, input: { path: string; name: string }) => {
    calls.push(["register", input]);
    if (refuse) throw new (await import("@asr/core")).UserFacingError("You can't add files to this library.");
    rows[input.path] = { id: `m${Object.keys(rows).length + 1}`, name: input.name, deletedAt: null };
    return rows[input.path];
  }) as never,
}));
vi.mock(import("../../../packages/core/src/uploads"), async (importOriginal) => ({ ...(await importOriginal()), assertStorageRoom: async () => undefined }));

const { mediaTools } = await import("../src/lib/mcp/tools-media");
const SUB = "33333333-2222-4333-8444-555555555555";
const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#ff0000" } }).png().toBuffer();
const jpg = await sharp({ create: { width: 5, height: 5, channels: 3, background: "#00ff00" } }).jpeg().toBuffer();

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: ["funnels"], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  const store = {
    put: async (path: string, _d: Buffer, mime: string) => void calls.push(["put", path, mime]),
    remove: async (path: string) => void calls.push(["remove", path]),
    publicUrl: (path: string) => `https://proj.supabase.test/storage/v1/object/public/media/${path}`,
  };
  const open = async (url: string) => {
    calls.push(["download", url]);
    if (url.includes("broken")) throw new (await vi.importActual<typeof import("@asr/core")>("@asr/core")).UserFacingError("example.test answered 404. Is the file shared publicly?");
    const data = url.includes("jpg") ? jpg : png;
    const body = (async function* () {
      yield new Uint8Array(data);
    })();
    return { name: "cover.png", mime: "", size: data.length, body, cancel: () => undefined };
  };
  mediaTools(tool, ctx as never, { store: () => store, r2: null, open });
  return tools.get("upload_media")!;
}

type Out = { added: number; existing: number; failed: number; files: { ok: boolean; existing?: boolean; id?: string; url?: string; name?: string; width?: number; error?: string; folder?: string }[] };

describe("MCP upload_media", () => {
  beforeEach(() => {
    calls.length = 0;
    allowed = true;
    rows = {};
    refuse = false;
  });

  it("adds a file from a link to the folder and returns its public URL", async () => {
    const out = (await setup()({ sub_account_id: SUB, url: "https://drive.google.com/file/d/1AbCdEfGhIjKlMn_op-Q/view", folder: "brand" })) as Out;
    expect(calls.map((c) => c[0])).toEqual(["can", "download", "put", "register"]);
    expect(calls[2]![1]).toMatch(new RegExp(`^${SUB}/brand/[0-9a-f]{40}\\.png$`));
    expect(calls[3]![1]).toMatchObject({ name: "cover.png", mime: "image/png", width: 8, height: 6, category: "brand", sizeBytes: png.length });
    expect(out).toMatchObject({ added: 1, failed: 0, files: [{ ok: true, existing: false, id: "m1", name: "cover.png", width: 8, url: expect.stringMatching(/^https:\/\/proj\.supabase\.test\/storage\/v1\/object\/public\/media\/.+\/brand\/.+\.png$/) }] });
  });

  it("bulk: base64 and links together; the same file again is the existing item; a bad file doesn't stop the rest", async () => {
    const upload = setup();
    await upload({ base64: `data:image/png;base64,${png.toString("base64")}`, name: "Logo" });
    calls.length = 0;
    const out = (await upload({
      folder: "testimonials",
      files: [{ base64: png.toString("base64") }, { url: "https://cdn.example.test/broken.png" }, { url: "https://cdn.example.test/a.jpg", folder: "product_boxes" }, { base64: Buffer.from("%PDF-1.7 not media").toString("base64") }],
    })) as Out;
    expect(out).toMatchObject({ added: 2, existing: 0, failed: 2 });
    // The first file was added before in "other"; in "testimonials" it's a new path, so it's added there.
    expect(out.files.map((f) => [f.ok, f.error ?? f.folder])).toEqual([
      [true, "testimonials"],
      [false, "example.test answered 404. Is the file shared publicly?"],
      [true, "product_boxes"],
      [false, "That isn't an image or a video. Add it with upload_library_file."],
    ]);
    calls.length = 0;
    const again = (await upload({ base64: png.toString("base64"), folder: "testimonials" })) as Out;
    expect(again).toMatchObject({ added: 0, existing: 1, files: [{ ok: true, existing: true }] });
    expect(calls.map((c) => c[0])).toEqual(["can"]);
  });

  it("checks access before downloading or storing anything", async () => {
    allowed = false;
    await expect(setup()({ url: "https://cdn.example.test/a.png" })).rejects.toThrow("You can't add files to this client account's Library.");
    expect(calls).toEqual([["can"]]);
  });

  it("a refused library row removes the stored file", async () => {
    refuse = true;
    const out = (await setup()({ url: "https://cdn.example.test/a.png" })) as Out;
    expect(calls.map((c) => c[0])).toEqual(["can", "download", "put", "register", "remove"]);
    expect(calls[4]![1]).toBe(calls[2]![1]);
    expect(out.files[0]).toMatchObject({ ok: false, error: "You can't add files to this library." });
  });

  it("needs a file, and each file needs exactly one source", async () => {
    await expect(setup()({})).rejects.toThrow("Pass url or base64");
    const out = (await setup()({ files: [{ url: "https://cdn.example.test/a.png", base64: "AAAA" }] })) as Out;
    expect(out.files[0]).toMatchObject({ ok: false, error: "Give each file either url or base64." });
  });
});
