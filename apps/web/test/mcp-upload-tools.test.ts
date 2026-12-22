import { beforeEach, describe, expect, it, vi } from "vitest";

// start_file_upload / finish_file_upload over MCP with lib/uploads.ts (the person's own checks, tested by
// apps/e2e/tests/310-library-r2.spec.ts against a stand-in R2) replaced: what the tools ask for and hand back.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const FOLDER = "22222222-2222-4333-8444-555555555555";
const CONTACT = "33333333-2222-4333-8444-555555555555";
const PART = 16 * 1024 * 1024;
let storage = "r2";
const calls: { name: string; args: unknown[] }[] = [];
const called = (name: string) => calls.filter((c) => c.name === name);
vi.mock("@asr/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/core")>()),
  libraryStorage: () => storage,
  listLibraryFolders: async () => [],
  ensureLibraryPath: async (...args: unknown[]) => {
    calls.push({ name: "ensureLibraryPath", args });
    return { id: FOLDER };
  },
  syncOnboardingFiles: async () => ({ ticked: [], unlocked: false }),
}));
vi.mock("@/lib/uploads", async () => {
  const { UserFacingError } = await import("@asr/core");
  return {
    startUpload: async (...args: unknown[]) => {
      calls.push({ name: "startUpload", args });
      const file = args[2] as { name: string; size: number };
      if (file.name.endsWith(".exe")) throw new UserFacingError("Programs can't be added.");
      return { mode: "parts", token: `t-${file.name}`, name: file.name, mime: "image/png", partSize: PART, urls: { 1: "https://acc.r2.example.test/b/it's.png?partNumber=1&X-Amz-Signature=s" } };
    },
    finishUpload: async (_s: unknown, token: string) => {
      calls.push({ name: "finishUpload", args: [token] });
      if (token === "late") throw new UserFacingError("Try again to send the rest.");
      return { kind: "library", file: { id: token, name: token, mime: "image/png", sizeBytes: 3, url: null } };
    },
    cancelUpload: async (_s: unknown, token: string) => void calls.push({ name: "cancelUpload", args: [token] }),
    uploadParts: async () => ({ urls: {}, done: [] }),
  };
});
const { uploadTools } = await import("../src/lib/mcp/tools-uploads");

function tools(modules = ["contacts"]) {
  const map = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  uploadTools(((name: string, _d: string, _i: unknown, run: never) => void map.set(name, run)) as never, {
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  } as never);
  return (name: string, args: Record<string, unknown>) => map.get(name)!({ sub_account_id: SUB, ...args }) as Promise<Record<string, unknown>>;
}
beforeEach(() => {
  calls.length = 0;
  storage = "r2";
});

describe("MCP direct uploads", () => {
  it("gives one ready command for a small file, in the folder it makes", async () => {
    const r = await tools()("start_file_upload", { name: "hero.png", size_bytes: 3, folder_path: "Ads/July" });
    expect(r).toMatchObject({ upload: "t-hero.png", host: "acc.r2.example.test" });
    // The address can't end the shell's quotes.
    expect(r.command).toBe(`curl -fsS -T "PATH_TO_FILE" 'https://acc.r2.example.test/b/it%27s.png?partNumber=1&X-Amz-Signature=s'`);
    expect(called("ensureLibraryPath")[0]!.args[2]).toBe("Ads/July");
    expect(called("startUpload")[0]!.args[1]).toEqual({ kind: "library", folderId: FOLDER, category: null });
  });

  it("gives part addresses for a big file", async () => {
    const r = await tools()("start_file_upload", { name: "talk.mp4", size_bytes: PART + 1 });
    expect(r).toMatchObject({ partSizeBytes: PART, parts: 2, addresses: { 1: expect.any(String) } });
    expect(r.command).toBeUndefined();
  });

  it("takes several files; one that's refused doesn't stop the others, and the folder is made once", async () => {
    const files = ["a.png", "setup.exe", "b.png"].map((name) => ({ name, size_bytes: 3 }));
    const r = await tools()("start_file_upload", { files, folder_path: "Ads" });
    expect(r.files).toMatchObject([{ ok: true, upload: "t-a.png" }, { ok: false, name: "setup.exe", error: "Programs can't be added." }, { ok: true, upload: "t-b.png" }]);
    expect(called("ensureLibraryPath")).toHaveLength(1);
    const done = await tools()("finish_file_upload", { uploads: ["a", "late", "b"] });
    expect(done.files).toMatchObject([{ ok: true, file: { id: "a" } }, { ok: false, error: "Try again to send the rest." }, { ok: true, file: { id: "b" } }]);
  });

  it("refuses a program before making a folder, unclear input, and servers without R2", async () => {
    const t = tools();
    await expect(t("start_file_upload", { name: "setup.exe", size_bytes: 3, folder_path: "New" })).rejects.toThrow(/Programs and installers/);
    await expect(t("start_file_upload", { name: "a.png" })).rejects.toThrow(/size_bytes/);
    await expect(t("start_file_upload", { name: "a.png", size_bytes: 1, files: [{ name: "b.png", size_bytes: 1 }] })).rejects.toThrow(/one file/);
    await expect(t("start_file_upload", { name: "a.png", size_bytes: 1, folder_path: "X", contact_id: CONTACT })).rejects.toThrow(/either/);
    await expect(t("finish_file_upload", {})).rejects.toThrow(/Give upload/);
    storage = "supabase";
    await expect(t("start_file_upload", { name: "a.png", size_bytes: 1 })).rejects.toThrow(/R2/);
    expect(calls).toEqual([]);
  });

  it("needs Contacts for a contact's file, and cancels", async () => {
    await expect(tools([])("start_file_upload", { name: "a.png", size_bytes: 1, contact_id: CONTACT })).rejects.toThrow();
    expect(await tools()("finish_file_upload", { upload: "x", cancel: true })).toEqual({ cancelled: true });
    expect(called("cancelUpload")[0]!.args).toEqual(["x"]);
  });
});
