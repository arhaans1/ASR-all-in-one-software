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

  it("goes straight on to the next import, waits when there's none, and stops when told", async () => {
    const answers = [true, true, false];
    const once = vi.fn(async () => answers.shift() ?? false);
    const stop = start({ once, everyMs: 60_000, r2: {} as never });
    await vi.waitFor(() => expect(once).toHaveBeenCalledTimes(3));
    await new Promise((r) => setTimeout(r, 30));
    expect(once).toHaveBeenCalledTimes(3);
    // It doesn't sit out the wait.
    const at = Date.now();
    await stop();
    expect(Date.now() - at).toBeLessThan(1000);
  });

  it("keeps going after an error, without hammering the database", async () => {
    const log = vi.fn();
    let calls = 0;
    const once = vi.fn(async () => {
      if (++calls < 4) throw new Error("connection refused");
      return false;
    });
    const at = Date.now();
    start({ once, log, everyMs: 10, r2: {} as never });
    await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(5));
    // 20 + 40 + 80 ms after the three errors.
    expect(Date.now() - at).toBeGreaterThanOrEqual(130);
    expect(log).toHaveBeenCalledTimes(3);
    expect(log.mock.calls[0]![0]).toContain("connection refused");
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
