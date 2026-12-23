import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UploadTarget } from "@asr/core";
import { droppedFiles, inputFiles } from "../src/lib/dropped-files";

// The upload tray's list (docs/R2.md "Uploading"): several files at a time, folders, pause and cancel, and carrying on
// from the last part that arrived after a dropped connection or a reload. A stand-in browser and server here.
const PART = 10;
const target: UploadTarget = { kind: "library", folderId: null, category: null };
type Up = { size: number; parts: Map<number, number> };

/** The server's /api/uploads and R2, kept across "reloads". */
class Server {
  ups = new Map<string, Up>();
  calls: { op: string; [k: string]: unknown }[] = [];
  puts: string[] = [];
  most = 0;
  running = 0;
  offline = false;
  hang: (url: string) => boolean = () => false;
  refuse: string | null = null;
  serial = 0;
  have = new Set<string>();

  answer = async (_url: string, init: RequestInit) => {
    const b = JSON.parse(init.body as string) as { op: string; token: string; partNumbers: number[]; file: { size: number; name: string }; paths: string[]; files: { name: string }[] };
    if (this.offline) throw new TypeError("Failed to fetch");
    this.calls.push(b);
    const up = this.ups.get(b.token);
    const links = (token: string, ns: number[]) => Object.fromEntries(ns.map((n) => [n, `https://r2.test/${token}/${n}`]));
    const reply = (data: unknown) => Response.json({ ok: true, data });
    switch (b.op) {
      case "start": {
        if (this.refuse) return Response.json({ error: this.refuse });
        const token = `t${++this.serial}`;
        this.ups.set(token, { size: b.file.size, parts: new Map() });
        return reply({ token, name: b.file.name, mime: "", mode: "parts", partSize: PART, urls: links(token, [1, 2]) });
      }
      case "parts":
        return reply({ urls: links(b.token, b.partNumbers), done: b.partNumbers.length ? [] : up ? [...up.parts].map(([partNumber, size]) => ({ partNumber, size, etag: `e${partNumber}` })) : null });
      case "finish": {
        const got = [...up!.parts.values()].reduce((a, n) => a + n, 0);
        return got === up!.size ? reply({ kind: "library", file: { id: b.token } }) : Response.json({ error: "1 part is missing. Try again to send the rest." });
      }
      case "folders":
        return reply(Object.fromEntries(b.paths.map((p) => [p, `id:${p}`])));
      case "have":
        return reply(b.files.map((f) => this.have.has(f.name)));
      default:
        this.ups.delete(b.token);
        return reply(null);
    }
  };
}

let server: Server;
let storage: Map<string, string>;
let listeners: Map<string, () => void>;

function browser() {
  listeners = new Map();
  const store = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  };
  // Object.keys(localStorage) gives its keys.
  vi.stubGlobal("localStorage", new Proxy(store, { ownKeys: () => [...storage.keys()], getOwnPropertyDescriptor: (_, k) => (storage.has(k as string) ? { enumerable: true, configurable: true, value: "" } : undefined) }));
  vi.stubGlobal("window", { addEventListener: (n: string, f: () => void) => listeners.set(n, f) });
  vi.stubGlobal("fetch", server.answer);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      upload: { onprogress?: (e: { loaded: number }) => void; onload?: () => void } = {};
      status = 0;
      url = "";
      dead = false;
      onload?: () => void;
      onerror?: () => void;
      onabort?: () => void;
      open(_: string, url: string) {
        this.url = url;
      }
      setRequestHeader() {}
      getResponseHeader = () => `e${this.url.split("/").pop()}`;
      abort() {
        if (this.dead) return;
        this.dead = true;
        server.running--;
        this.onabort?.();
      }
      send(part: Blob) {
        server.running++;
        server.most = Math.max(server.most, server.running);
        if (server.hang(this.url)) return;
        setTimeout(() => {
          if (this.dead) return;
          this.dead = true;
          server.running--;
          if (server.offline) return this.onerror?.();
          this.upload.onprogress?.({ loaded: part.size });
          const [, token, n] = new URL(this.url).pathname.split("/");
          server.puts.push(`${token}/${n}`);
          server.ups.get(token!)?.parts.set(Number(n), part.size);
          this.status = 200;
          this.onload?.();
        }, 1);
      }
    },
  );
}
/** A page load: the module starts with nothing in memory. */
async function open(user = "me") {
  vi.resetModules();
  const store = await import("../src/lib/upload-store");
  await store.startUploads(user);
  return store;
}
const make = (name: string, size: number, text = "a", lastModified = 1000) => new File([text.repeat(size)], name, { lastModified });
const until = (f: () => void) => vi.waitFor(f, { timeout: 5000, interval: 5 });

beforeEach(() => {
  server = new Server();
  storage = new Map();
  browser();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the upload tray", () => {
  it("sends several files at once in parts and says how far each and all of them are", async () => {
    const s = await open();
    const landed: string[] = [];
    s.onUploaded((sub, kind) => landed.push(`${sub}:${kind}`));
    const files = [make("a.mp4", 45), make("b.zip", 5), make("c.pdf", 20), make("d.txt", 1), make("e.psd", 30)];
    const added = s.addUploads("sub", files.map((file) => ({ file, target })));
    expect(s.uploadsNow()).toMatchObject({ active: 5, percent: 0, size: 101 });
    const results = await Promise.all(added.map((a) => a.result));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(landed).toHaveLength(5);
    await until(() => expect(s.uploadsNow()).toMatchObject({ active: 0, done: 5, percent: 100, sent: 101 }));
    // Three files of three parts at the most.
    expect(server.most).toBeLessThanOrEqual(9);
    expect(server.calls.filter((c) => c.op === "start")).toHaveLength(5);
    // Nothing remembered once it's all in.
    expect(storage.size).toBe(0);
  });

  it("refuses programs and empty files without asking the server; a refusal doesn't stop the others", async () => {
    const s = await open();
    const [exe, empty, ok] = s.addUploads("sub", [make("a.exe", 5), make("b.txt", 0), make("c.txt", 5)].map((file) => ({ file, target })));
    expect(await exe!.result).toMatchObject({ ok: false, error: expect.stringMatching(/Programs/) });
    expect(await empty!.result).toEqual({ ok: false, error: "This file is empty." });
    expect((await ok!.result).ok).toBe(true);
    server.refuse = "This file doesn't fit";
    expect(await s.addUploads("sub", [{ file: make("d.txt", 5), target }])[0]!.result).toEqual({ ok: false, error: "This file doesn't fit" });
    expect(server.calls.filter((c) => c.op === "start")).toHaveLength(2);
  });

  it("after a reload, choosing the same file again sends only the parts that are missing", async () => {
    let s = await open();
    server.hang = (url) => Number(url.split("/").pop()) > 3;
    const file = make("film.mp4", 75);
    s.addUploads("sub", [{ file, target, folder: "Ads" }]);
    await until(() => expect(server.puts).toHaveLength(3));
    await until(() => expect(JSON.parse([...storage.values()][0]!)).toMatchObject({ token: "t1", parts: [[1, "e1"], [2, "e2"], [3, "e3"]] }));

    // The page closes and opens again.
    server.hang = () => false;
    server.puts = [];
    s = await open();
    expect(s.uploadsNow().rows).toMatchObject([{ name: "film.mp4", folder: "Ads", status: "choose", sent: 30, size: 75 }]);
    // Another file, even with the same name and size, isn't it.
    expect(await s.chooseAgain([make("film.mp4", 75, "b")])).toEqual(["film.mp4"]);
    expect(await s.chooseAgain([make("film.mp4", 75)])).toEqual([]);
    await until(() => expect(s.uploadsNow()).toMatchObject({ done: 1, percent: 100 }));
    expect(server.puts.sort()).toEqual(["t1/4", "t1/5", "t1/6", "t1/7", "t1/8"]);
    expect(server.calls.filter((c) => c.op === "start")).toHaveLength(1);
    expect(storage.size).toBe(0);
  });

  it("someone else signing in doesn't see or carry on those uploads, and old ones are dropped", async () => {
    let s = await open();
    server.hang = (url) => url.endsWith("/2") || url.endsWith("/3");
    s.addUploads("sub", [{ file: make("film.mp4", 30), target }]);
    await until(() => expect(storage.size).toBe(1));
    s = await open("someone-else");
    expect(s.uploadsNow().rows).toEqual([]);
    const [key, value] = [...storage][0]!;
    storage.set(key, JSON.stringify({ ...JSON.parse(value), at: Date.now() - 7 * 86_400_000 }));
    s = await open();
    expect(s.uploadsNow().rows).toEqual([]);
    expect(storage.size).toBe(0);
  });

  it("waits while the connection is down and carries on by itself when it's back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const s = await open();
    server.hang = (url) => url.endsWith("/3");
    const [up] = s.addUploads("sub", [{ file: make("a.mp4", 50), target }]);
    await until(() => expect(server.puts.length).toBeGreaterThanOrEqual(3));
    server.offline = true;
    await vi.advanceTimersByTimeAsync(120_000);
    await until(() => expect(s.uploadsNow().rows[0]!.status).toBe("offline"));
    server.offline = false;
    server.hang = () => false;
    server.puts = [];
    listeners.get("online")!();
    await vi.advanceTimersByTimeAsync(1000);
    expect((await up!.result).ok).toBe(true);
    // Only what hadn't arrived.
    expect(server.puts).toContain("t1/3");
    expect(server.puts.length).toBeLessThan(5);
  });

  it("pauses, resumes and cancels", async () => {
    const s = await open();
    server.hang = (url) => url.endsWith("/2");
    const [up] = s.addUploads("sub", [{ file: make("a.mp4", 20), target }]);
    await until(() => expect(server.puts).toEqual(["t1/1"]));
    s.pauseUpload(up!.id);
    expect(s.uploadsNow().rows[0]!.status).toBe("paused");
    server.hang = () => false;
    s.resumeUpload(up!.id);
    expect((await up!.result).ok).toBe(true);
    expect(server.puts).toEqual(["t1/1", "t1/2"]);

    server.hang = () => true;
    const [other] = s.addUploads("sub", [{ file: make("b.mp4", 20), target }]);
    await until(() => expect(server.ups.has("t2")).toBe(true));
    await until(() => expect(server.running).toBeGreaterThan(0));
    s.cancelUploadRow(other!.id);
    expect(await other!.result).toEqual({ ok: false, error: "Cancelled." });
    await until(() => expect(server.ups.has("t2")).toBe(false));
    expect(storage.size).toBe(0);
  });

  it("a folder makes the same folders in the Library, without system files or what's already there", async () => {
    const s = await open();
    server.have.add("old.jpg");
    const got = await s.addLibraryFiles("sub", "parent", [
      { file: make("a.mp4", 5), folder: "Course/Week 1" },
      { file: make("old.jpg", 5), folder: "Course" },
      { file: make(".DS_Store", 5), folder: "Course" },
      { file: make("top.txt", 5) },
    ]);
    expect(got).toEqual({ added: 2, skipped: 2 });
    expect(server.calls.find((c) => c.op === "folders")).toMatchObject({ parentId: "parent", paths: ["Course", "Course/Week 1"] });
    await until(() => expect(s.uploadsNow().done).toBe(2));
    // Files go up side by side, so either may start first: what matters is the folder each one goes to.
    const starts = server.calls.filter((c) => c.op === "start") as unknown as { file: { name: string }; target: { folderId: string } }[];
    expect(starts.map((c) => [c.file.name, c.target.folderId]).sort()).toEqual([["a.mp4", "id:Course/Week 1"], ["top.txt", "parent"]]);
  });

  it("works out the time left from the last moments", async () => {
    const { secondsLeft, folderPaths } = await open();
    const at = 100_000;
    expect(secondsLeft(1000, [{ at: at - 10_000, bytes: 0 }, { at, bytes: 1000 }], at)).toBe(10);
    // An older, faster moment doesn't count; nor is there a guess without movement or from one moment.
    expect(secondsLeft(1000, [{ at: at - 60_000, bytes: -99_999 }, { at: at - 10_000, bytes: 0 }, { at, bytes: 500 }], at)).toBe(20);
    expect(secondsLeft(1000, [{ at, bytes: 5 }], at)).toBeNull();
    expect(secondsLeft(1000, [{ at: at - 10_000, bytes: 5 }, { at, bytes: 5 }], at)).toBeNull();
    expect(folderPaths(["a/b/c", "a/d", ""])).toEqual(["a", "a/b", "a/b/c", "a/d"]);
  });
});

describe("files and folders someone drops", () => {
  const entryFile = (f: File) => ({ isFile: true, isDirectory: false, name: f.name, file: (ok: (f: File) => void) => ok(f) });
  const entryDir = (name: string, inside: unknown[]) => ({
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => {
      // Browsers hand out a folder's list in batches.
      let at = 0;
      return { readEntries: (ok: (l: unknown[]) => void) => ok(inside.slice(at, (at += 2))) };
    },
  });
  it("walks folders inside folders, all of each", async () => {
    const top = entryDir("Ads", [entryFile(make("1.jpg", 1)), entryFile(make("2.jpg", 1)), entryFile(make("3.jpg", 1)), entryDir("June", [entryFile(make("4.jpg", 1))]), entryDir("Empty", [])]);
    const lone = entryFile(make("5.jpg", 1));
    const data = { files: [], items: [top, lone].map((e) => ({ kind: "file", webkitGetAsEntry: () => e })) } as unknown as DataTransfer;
    expect((await droppedFiles(data)).map((p) => `${p.folder}/${p.file.name}`)).toEqual(["Ads/1.jpg", "Ads/2.jpg", "Ads/3.jpg", "Ads/June/4.jpg", "/5.jpg"]);
  });
  it("reads a folder input's paths", () => {
    const f = make("a.jpg", 1);
    Object.defineProperty(f, "webkitRelativePath", { value: "Ads/June/a.jpg" });
    expect(inputFiles([f, make("b.jpg", 1)] as unknown as FileList).map((p) => p.folder)).toEqual(["Ads/June", ""]);
  });
});
