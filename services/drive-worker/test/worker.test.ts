import { createAgency, createSubAccount, listDriveImports, r2Client, r2Config, saveDriveConnection, startDriveImport } from "@asr/core";
import { mediaAssets, withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { FakeDrive, FOLDER } from "../../../packages/core/test/fake-drive";
import { FAKE_R2_ENV, FakeR2 } from "../../../packages/core/test/fake-r2";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";
import { missingSettings, startDriveWorker } from "../src/worker";

// The Google Drive import worker (docs/DRIVE-IMPORT.md): its loop, its settings, and one import from start to finish.
Object.assign(process.env, { ...FAKE_R2_ENV, APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"), GOOGLE_DRIVE_OAUTH_CLIENT_ID: "id", GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "secret", DRIVE_IMPORT_ACCOUNTS: "team@example.com" });

let t: TestDb;
const running: (() => Promise<void>)[] = [];
const start = (...args: Parameters<typeof startDriveWorker>) => {
  const stop = startDriveWorker(...args);
  running.push(stop);
  return stop;
};
beforeAll(async () => void (t = await createTestDb()));
afterEach(async () => void (await Promise.all(running.splice(0).map((s) => s()))));
afterAll(async () => t?.cleanup());

describe("the Drive import worker", () => {
  it("says which settings are missing", () => {
    const all = { ...FAKE_R2_ENV, DATABASE_URL: "x", APP_ENCRYPTION_KEY: "x", GOOGLE_DRIVE_OAUTH_CLIENT_ID: "x", GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "x" };
    expect(missingSettings(all)).toBeNull();
    expect(missingSettings({ ...all, DATABASE_URL: " ", R2_PRIVATE_BUCKET: undefined })).toMatch(/^DATABASE_URL, R2_ACCOUNT_ID/);
    expect(missingSettings({ ...all, GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "" })).toMatch(/GOOGLE_DRIVE_OAUTH_CLIENT_ID/);
  });

  const job = (n: number) => ({ id: `job-${n}`, worker: `w/${n}`, agencyId: "a", subAccountId: `sub-${n}`, createdBy: "u", folderId: null, sources: [], status: "scanning" });
  const idle = { run: async () => [] as never, r2: {} as never, log: () => undefined };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("works on several imports at once; a stuck one doesn't keep the others waiting", async () => {
    let n = 0;
    const claim = vi.fn(async () => (n < 6 ? job(n++) : null));
    const done: string[] = [];
    let now = 0;
    let most = 0;
    const work = vi.fn(async (deps: { signal?: AbortSignal }, j: { id: string }) => {
      most = Math.max(most, ++now);
      // The first one never gets anywhere.
      if (j.id === "job-0") await new Promise<void>((r) => deps.signal!.addEventListener("abort", () => r()));
      else await wait(5);
      now--;
      done.push(j.id);
    });
    const stop = start({ ...idle, claim, work, imports: 2, everyMs: 60_000 });
    await vi.waitFor(() => expect(done).toEqual(["job-1", "job-2", "job-3", "job-4", "job-5"]));
    expect(most).toBe(2);
    await wait(30);
    // None left: it waits before asking again.
    expect(claim).toHaveBeenCalledTimes(7);
    // It doesn't sit out the wait.
    const at = Date.now();
    await stop();
    expect(Date.now() - at).toBeLessThan(1000);
    expect(done).toHaveLength(6);
  });

  it("keeps going after an error, without hammering the database", async () => {
    const log = vi.fn();
    let calls = 0;
    const claim = vi.fn(async () => {
      if (++calls < 4) throw new Error("connection refused");
      return null;
    });
    const at = Date.now();
    start({ ...idle, claim, log, everyMs: 10 });
    await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(5));
    // 20 + 40 + 80 ms after the three errors.
    expect(Date.now() - at).toBeGreaterThanOrEqual(130);
    expect(log).toHaveBeenCalledTimes(3);
    expect(log.mock.calls[0]![0]).toContain("connection refused");
  });

  it("ends the process, for Docker to start again, when the database, a hold or an import stays silent", async () => {
    const away = Object.assign(new Error("no answer"), { code: "DB_TIMEOUT" });
    const outcome = async (opts: Parameters<typeof startDriveWorker>[0]) => {
      const exit = vi.fn();
      const log = vi.fn();
      const stop = start({ ...idle, everyMs: 10, watchEveryMs: 10, dbSilentMs: 100, importSilentMs: 100, exit, log, ...opts });
      await wait(300);
      await stop();
      return [exit.mock.calls, log.mock.calls.map((c) => String(c[0])).find((m) => m.includes("starting over"))];
    };
    const query = async (deps: { run: (fn: never) => Promise<unknown> }) => (await deps.run((async () => []) as never), null);
    const hang = (keep: (d: { run: (fn: never) => Promise<unknown>; beat?: (fn: never) => Promise<unknown>; onProgress?: () => void }) => void) => (deps: never) =>
      new Promise<void>((r) => {
        const every = setInterval(() => keep(deps), 10);
        (deps as { signal: AbortSignal }).signal.addEventListener("abort", () => (clearInterval(every), r()));
      });
    const first = () => {
      let given = false;
      return async (deps: never) => (await query(deps), given ? null : ((given = true), job(1)));
    };
    const quiet = async (p?: Promise<unknown>) => void (await p?.catch(() => undefined));
    const ok = async (fn: (tx: never) => Promise<unknown>) => fn({} as never) as never;

    // All well: nothing happens, busy or not.
    expect(await outcome({ run: ok, claim: query as never })).toEqual([[], undefined]);
    expect(await outcome({ run: ok, claim: first() as never, work: hang((d) => (void d.beat!((async () => []) as never), d.onProgress!())) as never })).toEqual([[], undefined]);
    expect(await outcome({ run: async () => Promise.reject(away), claim: query as never })).toEqual([[[1]], expect.stringContaining("database hasn't answered")]);
    expect(await outcome({ run: ok, beat: async () => Promise.reject(away), claim: first() as never, work: hang((d) => (void quiet(d.beat!((async () => []) as never)), d.onProgress!())) as never })).toEqual([[[1]], expect.stringContaining("no import's hold")]);
    expect(await outcome({ run: ok, claim: first() as never, work: hang((d) => void d.beat!((async () => []) as never)) as never })).toEqual([[[1]], expect.stringContaining("an import has stopped moving")]);
  });

  it("copies a waiting import into the client's Library; two workers don't copy it twice", async () => {
    const owner = await t.createUser("team@example.com");
    const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
    const agencyId = await as((tx) => createAgency(tx, { name: "Drive", slug: "drive-worker" }));
    const sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Client" }));
    await as((tx) => saveDriveConnection(tx, { email: "team@example.com", refreshToken: "refresh" }));
    const drive = new FakeDrive([
      { id: "folder-1", name: "Assets", mimeType: FOLDER, parents: ["root"] },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `file-${i}`, name: `f${i}.bin`, mimeType: "application/octet-stream", parents: ["folder-1"], data: randomBytes(2500 + i) })),
    ]);
    const s3 = new FakeR2(1);
    const deps = { run: <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn), r2: r2Client(r2Config()!, s3.fetch), fetch: drive.fetch, partBytes: 1000, everyMs: 20, log: () => undefined };
    start({ ...deps, worker: "one" });
    start({ ...deps, worker: "two" });
    const id = await as((tx) => startDriveImport(tx, { agencyId, subAccountId: sub, userId: owner }, { sources: [{ id: "folder-1", name: "Assets", folder: true }], folderId: null }));
    await vi.waitFor(async () => expect((await as((tx) => listDriveImports(tx, sub, { id })))[0]).toMatchObject({ status: "done", files: { copied: 5, failed: 0 } }), { timeout: 15_000, interval: 50 });
    expect(await t.admin.select({ id: mediaAssets.id }).from(mediaAssets)).toHaveLength(5);
    expect(s3.objects.size).toBe(5);
    expect(s3.uploads.size).toBe(0);
  });
});
