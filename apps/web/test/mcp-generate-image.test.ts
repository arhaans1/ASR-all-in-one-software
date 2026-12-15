import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

// generate_image with the database, Storage and the image provider replaced: the Library check and the AI limit come
// before the (paid) image call, no key means a clear message and no call, usage is counted, the WebP is stored and
// registered as the person, and a refused library row removes the stored file.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
let allowed = true;
let credential: { provider: "openai" | "xai"; model: string; apiKey: string } | null = null;
let overLimit = false;
let refuse = false;
let rows: Record<string, { id: string; name: string; storage: "supabase"; deletedAt: Date | null }> = {};
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    canAddMedia: async () => (calls.push(["can"]), allowed),
    assertWithinMeter: async (_tx: unknown, agencyId: string, meter: string) => {
      calls.push(["meter", agencyId, meter]);
      if (overLimit) throw new real.UserFacingError("You've used this month's AI requests.");
    },
    pageImageCredential: async () => (calls.push(["key"]), credential),
    recordAiUsage: async (_tx: unknown, _scope: unknown, usage: unknown) => void calls.push(["usage", usage]),
    ensureLibraryPath: async (_tx: unknown, _scope: unknown, path: string) => (calls.push(["folder", path]), { id: "f1" }),
    findMediaByPath: async (_tx: unknown, _s: string, path: string) => rows[path] ?? null,
    registerMediaUpload: async (_tx: unknown, _scope: unknown, input: { path: string; name: string }) => {
      calls.push(["register", input]);
      if (refuse) throw new real.UserFacingError("You can't add files to this library.");
      rows[input.path] = { id: "m1", name: input.name, storage: "supabase", deletedAt: null };
      return "m1";
    },
  };
});

const { mediaTools } = await import("../src/lib/mcp/tools-media");
const SUB = "33333333-2222-4333-8444-555555555555";
const webp = await sharp({ create: { width: 16, height: 9, channels: 3, background: "#123456" } })
  .webp()
  .toBuffer();

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: ["funnels"], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  const store = {
    put: async (path: string, _d: Buffer, mime: string) => void calls.push(["put", path, mime]),
    remove: async (path: string) => void calls.push(["remove", path]),
    publicUrl: (path: string) => `https://proj.supabase.test/storage/v1/object/public/media/${path}`,
  };
  const image = async (c: unknown, input: { prompt: string; shape: string }) => {
    calls.push(["image", c, input]);
    return { data: webp, width: 1600, height: 900 };
  };
  mediaTools(tool, ctx as never, { store: () => store, image: image as never });
  return tools.get("generate_image")!;
}

const prompt = "A bright, calm yoga studio at sunrise with plants, soft teal and warm light, photo";

describe("MCP generate_image", () => {
  beforeEach(() => {
    calls.length = 0;
    allowed = true;
    credential = { provider: "openai", model: "gpt-image-2.6", apiKey: "sk-test" };
    overLimit = false;
    refuse = false;
    rows = {};
  });

  it("makes the picture with the account's key, counts it, stores the WebP and adds it to the Library as the person", async () => {
    const out = await setup()({ sub_account_id: SUB, prompt, folder_path: "Website/Images" });
    expect(calls.map((c) => c[0])).toEqual(["can", "meter", "key", "folder", "image", "usage", "put", "register"]);
    expect(calls[1]).toEqual(["meter", "a", "ai_requests"]);
    expect(calls[4]![2]).toEqual({ prompt, shape: "wide" });
    expect(calls[5]![1]).toEqual({ provider: "openai", model: "gpt-image-2.6", inputTokens: 0, outputTokens: 0, feature: "page_image" });
    expect(calls[6]![1]).toMatch(new RegExp(`^${SUB}/other/[0-9a-f]{40}\\.webp$`));
    expect(calls[6]![2]).toBe("image/webp");
    expect(calls[7]![1]).toMatchObject({ mime: "image/webp", width: 1600, height: 900, folder: "other", folderId: "f1", sizeBytes: webp.length, name: prompt.slice(0, 60) });
    expect(out).toMatchObject({ id: "m1", width: 1600, height: 900, provider: "openai", url: expect.stringMatching(/\/media\/.+\.webp$/) });
    expect(JSON.stringify(out)).not.toContain("sk-test");
  });

  it("asks nothing of the provider without Library access, over the AI limit, or without an image key", async () => {
    allowed = false;
    await expect(setup()({ sub_account_id: SUB, prompt })).rejects.toThrow("can't add files");
    allowed = true;
    overLimit = true;
    await expect(setup()({ sub_account_id: SUB, prompt })).rejects.toThrow("AI requests");
    overLimit = false;
    credential = null;
    await expect(setup()({ sub_account_id: SUB, prompt })).rejects.toThrow("OpenAI or xAI");
    expect(calls.some((c) => c[0] === "image" || c[0] === "put" || c[0] === "usage")).toBe(false);
  });

  it("removes the stored file when the library row is refused, and never removes an existing item's file", async () => {
    refuse = true;
    await expect(setup()({ sub_account_id: SUB, prompt, shape: "square", name: "Studio" })).rejects.toThrow("can't add files");
    const put = calls.find((c) => c[0] === "put")!;
    expect(calls.at(-1)).toEqual(["remove", put[1]]);
    expect(calls.find((c) => c[0] === "image")![2]).toEqual({ prompt, shape: "square" });

    refuse = false;
    calls.length = 0;
    rows[put[1] as string] = { id: "m0", name: "Studio", storage: "supabase", deletedAt: null };
    const again = await setup()({ sub_account_id: SUB, prompt });
    expect(again).toMatchObject({ id: "m0", existing: true });
    expect(calls.some((c) => c[0] === "put" || c[0] === "remove" || c[0] === "register")).toBe(false);
  });
});
