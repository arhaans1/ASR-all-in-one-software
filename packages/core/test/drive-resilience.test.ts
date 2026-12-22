import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { claimDriveJob, createAgency, createSubAccount, DB_TIMEOUT, driveImportFiles, emptyStorageTrash, isDbHiccup, listDriveImports, r2Client, r2Config, runDriveImport, saveDriveConnection, Slots, StallClock, startDriveImport, untilAborted, workDriveJob, type DriveCopyDeps } from "../src";
import { FakeDrive, type FakeFile } from "./fake-drive";
import { FAKE_R2_ENV, FakeR2 } from "./fake-r2";

// What a slow database, a stuck file and many clients' imports at once do to an import (docs/DRIVE-IMPORT.md "When
// something goes wrong"): a stand-in Drive and R2, and a real migrated database whose answers can be lost.
const PART = 1000;
Object.assign(process.env, { ...FAKE_R2_ENV, APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"), GOOGLE_DRIVE_OAUTH_CLIENT_ID: "id", GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "secret", DRIVE_IMPORT_ACCOUNTS: "team@example.com" });
const file = (id: string, size = 100): FakeFile => ({ id: `file-${id}`, name: `${id}.bin`, mimeType: "application/octet-stream", parents: ["root"], data: randomBytes(size) });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let t: TestDb;
let owner: string;
let agencyId: string;
let subs: string[];
let s3: FakeR2;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("team@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "Drive", slug: "drive-hard" }));
  subs = [];
  for (const name of ["One", "Two", "Three"]) subs.push(await as((tx) => createSubAccount(tx, { agencyId, name })));
  await as((tx) => saveDriveConnection(tx, { email: "team@example.com", refreshToken: "refresh" }));
});
afterAll(async () => t?.cleanup());
beforeEach(() => void (s3 = new FakeR2(1)));
afterEach(async () => {
  await t.admin.execute(sql`delete from public.drive_import_jobs`);
  await t.admin.execute(sql`delete from public.media_assets`);
  await t.admin.execute(sql`delete from public.storage_trash`);
});

const deps = (drive: FakeDrive, extra: Partial<DriveCopyDeps> = {}): DriveCopyDeps => ({ run: service, r2: r2Client(r2Config()!, s3.fetch), worker: "w", fetch: drive.fetch, sleep: async () => undefined, partBytes: PART, files: 2, parts: 2, ...extra });
const start = (sub: string, ids: string[]) => as((tx) => startDriveImport(tx, { agencyId, subAccountId: sub, userId: owner }, { sources: ids.map((id) => ({ id: `file-${id}`, name: `${id}.bin`, folder: false })), folderId: null }));
const look = async (sub: string, id: string) => ({ job: (await as((tx) => listDriveImports(tx, sub, { id })))[0]!, files: Object.fromEntries((await as((tx) => driveImportFiles(tx, sub, id))).map((f) => [f.name, f])) });
const assets = async () => [...(await t.admin.execute<{ name: string; path: string }>(sql`select name, path from public.media_assets order by name`))];
/** The text of the queries a step sends, to break one kind of step. */
const watching = (after: (text: string) => void | Promise<void>, before: (text: string) => void | Promise<void> = () => undefined): DriveCopyDeps["run"] => async (fn) => {
  let text = "";
  const out = await service(async (tx) =>
    fn(
      new Proxy(tx, {
        get(target, key) {
          if (key !== "execute") return Reflect.get(target, key) as unknown;
          return async (q: Parameters<UserTx["execute"]>[0]) => {
            text += JSON.stringify((q as unknown as { queryChunks: unknown[] }).queryChunks);
            await before(text);
            return target.execute(q);
          };
        },
      }),
    ),
  );
  await after(text);
  return out;
};
const lost = () => Object.assign(new Error("no answer"), { code: DB_TIMEOUT });
/** A Drive whose downloads of `id` send a little and then nothing, until they are given up. */
const stuck = (drive: FakeDrive, id: string, times = Infinity) => {
  let n = 0;
  const seen = { tries: 0 };
  const f = (async (url: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(url));
    if (!u.pathname.endsWith(`/file-${id}`) || u.searchParams.get("alt") !== "media" || n++ >= times) return drive.fetch(url, init);
    seen.tries++;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(1));
        init.signal?.addEventListener("abort", () => c.error(init.signal!.reason));
      },
    });
    return new Response(body, { status: 206, headers: { "content-length": "100" } });
  }) as typeof fetch;
  return { fetch: f, seen };
};

describe("the database is slow or restarts during an import", () => {
  it("a lost answer after a file was recorded doesn't add it twice or drop its bytes", async () => {
    const drive = new FakeDrive([file("a", 2500), file("b")]);
    const id = await start(subs[0]!, ["a", "b"]);
    let recorded = 0;
    const run = watching((text) => {
      // Every file's first answer is lost, after the database saved it.
      if (text.includes("drive_item_copied") && recorded++ < 2) throw lost();
    });
    await runDriveImport(deps(drive, { run }));
    expect((await look(subs[0]!, id)).job).toMatchObject({ status: "done", files: { copied: 2, failed: 0 } });
    expect(recorded).toBe(4);
    expect((await assets()).map((a) => a.name)).toEqual(["a.bin", "b.bin"]);
    expect(s3.objects.size).toBe(2);
  });

  it("a database that stays away gives the import back, and the next worker finishes it without a second copy", async () => {
    const drive = new FakeDrive([file("a", 2500), file("b")]);
    const id = await start(subs[0]!, ["a", "b"]);
    let away = false;
    const run = watching((text) => {
      if (text.includes("drive_item_copied")) away = true;
      if (away) throw lost();
    }, () => {
      if (away) throw lost();
    });
    await expect(runDriveImport(deps(drive, { run }))).rejects.toMatchObject({ code: DB_TIMEOUT });
    expect((await look(subs[0]!, id)).job.status).toBe("copying");
    await t.admin.execute(sql`update public.drive_import_jobs set lease_until = now() - interval '1 second'`);
    expect(await runDriveImport(deps(drive))).toBe(true);
    expect((await look(subs[0]!, id)).job).toMatchObject({ status: "done", files: { copied: 2, failed: 0 } });
    expect(await assets()).toHaveLength(2);
    expect(s3.objects.size).toBe(2);
    expect(s3.uploads.size).toBe(0);
  });

  it("an error lets the import go at once instead of keeping its hold", async () => {
    const id = await start(subs[0]!, ["a"]);
    const run = watching(() => undefined, (text) => {
      if (text.includes("drive_next_item")) throw lost();
    });
    await expect(runDriveImport(deps(new FakeDrive([file("a")]), { run }))).rejects.toThrow("no answer");
    const [row] = await t.admin.execute<{ worker: string | null; soon: boolean }>(sql`select worker, lease_until between now() + interval '10 seconds' and now() + interval '31 seconds' as soon from public.drive_import_jobs where id = ${id}::uuid`);
    expect(row).toEqual({ worker: null, soon: true });
  });

  it("renews its hold one call at a time, however slow each is", async () => {
    await start(subs[0]!, ["slow"]);
    const drive = new FakeDrive([file("slow")]);
    let now = 0;
    let most = 0;
    let beats = 0;
    const beat: DriveCopyDeps["run"] = async (fn) => {
      beats++;
      most = Math.max(most, ++now);
      await wait(40);
      try {
        return await service(fn);
      } finally {
        now--;
      }
    };
    const s = stuck(drive, "slow", 1);
    await runDriveImport(deps(drive, { fetch: s.fetch, beat, heartbeatMs: 2, stallMs: 300 }));
    expect(beats).toBeGreaterThan(2);
    // Every 2 ms for 300 ms would be 150 of them, all waiting.
    expect(beats).toBeLessThan(15);
    expect(most).toBe(1);
  });
});

describe("a file that stops moving", () => {
  it("is tried three times, then marked with the reason, while the others are copied", async () => {
    const drive = new FakeDrive([file("stuck"), file("a", 3500), file("b"), file("c")]);
    const s = stuck(drive, "stuck");
    const id = await start(subs[0]!, ["stuck", "a", "b", "c"]);
    const at = Date.now();
    await runDriveImport(deps(drive, { fetch: s.fetch, stallMs: 150 }));
    expect(Date.now() - at).toBeLessThan(8000);
    const r = await look(subs[0]!, id);
    expect(r.job).toMatchObject({ status: "done", files: { copied: 3, failed: 1 } });
    expect(r.files["stuck.bin"]!.reason).toMatch(/^No data moved for .* so its copy was stopped\. Run the import again/);
    expect(s.seen.tries).toBe(3);
    expect(s3.uploads.size).toBe(0);
    expect(s3.objects.size).toBe(3);
  });

  it("an upload R2 never answers is stopped too, and carried on with the parts that arrived", async () => {
    const drive = new FakeDrive([file("a", 4500)]);
    const id = await start(subs[0]!, ["a"]);
    let hung = 0;
    const f = (async (url: string | URL, init: RequestInit = {}) => {
      if (init.method === "PUT" && String(url).includes("partNumber=3") && !hung++) return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason as Error)));
      return s3.fetch(url, init);
    }) as typeof fetch;
    await runDriveImport(deps(drive, { r2: r2Client(r2Config()!, f), stallMs: 150 }));
    expect(hung).toBe(2);
    expect((await look(subs[0]!, id)).job).toMatchObject({ status: "done", files: { copied: 1 } });
    // Only what was missing was sent again.
    expect(s3.calls.filter((c) => c.endsWith("partNumber=1"))).toHaveLength(1);
    expect(s3.find((await assets())[0]!.path)!.data.equals(drive.files[0]!.data!)).toBe(true);
  });

  it("the clock: steady bytes and waiting for a turn keep a file alive, a trickle doesn't", async () => {
    const steady = new StallClock(100);
    for (let i = 0; i < 8; i++) {
      await wait(40);
      steady.moved(64 * 1024);
    }
    expect(steady.signal.aborted).toBe(false);
    steady.end();

    const trickle = new StallClock(100);
    for (let i = 0; i < 8; i++) {
      await wait(40);
      trickle.moved(10);
    }
    expect(trickle.signal.aborted).toBe(true);
    trickle.end();

    const slots = new Slots(1);
    const back = await slots.take();
    const waiting = new StallClock(100);
    const work = waiting.holding(slots, 1, waiting.signal, async () => "done");
    await wait(300);
    expect(waiting.signal.aborted).toBe(false);
    back();
    expect(await work).toBe("done");
    waiting.end();

    // Work that ignores the signal is left behind.
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error("enough")), 10);
    await expect(untilAborted(new Promise(() => undefined), stop.signal)).rejects.toThrow("enough");
  });
});

describe("many clients' imports", () => {
  it("clients take turns: one import per client at a time, the one served longest ago next", async () => {
    const claim = async () => {
      const j = await claimDriveJob({ run: service, worker: "w" });
      return j && { ...j, n: subs.indexOf(j.subAccountId) };
    };
    // The first client starts three imports before the others start one.
    for (let i = 0; i < 3; i++) await start(subs[0]!, ["a"]);
    await start(subs[1]!, ["a"]);
    await start(subs[2]!, ["a"]);
    const first = [await claim(), await claim(), await claim()];
    expect(first.map((j) => j!.n)).toEqual([0, 1, 2]);
    expect(new Set(first.map((j) => j!.worker)).size).toBe(3);
    // The first client's others wait for its own.
    expect(await claim()).toBeNull();
    const release = (j: { id: string; worker: string }, s = 0) => service((tx) => tx.execute<{ ok: boolean }>(sql`select app.drive_release_job(${j.id}::uuid, ${j.worker}, ${s}::int) as ok`));
    expect((await release({ id: first[0]!.id, worker: "someone else" }))[0]!.ok).toBe(false);
    for (const j of [first[2]!, first[0]!, first[1]!]) expect((await release(j))[0]!.ok).toBe(true);
    // Back in the order they were served, not the order they were let go; one that was begun goes on before a new one.
    const second = [await claim(), await claim(), await claim()];
    expect(second.map((j) => j!.id)).toEqual(first.map((j) => j!.id));
    // Let go after an error: not at once again.
    await release(second[1]!, 30);
    expect(await claim()).toBeNull();
  });

  it("a long import lets the others go first, and is finished later without copying anything twice", async () => {
    const many = Array.from({ length: 6 }, (_, i) => `f${i}`);
    const drive = new FakeDrive([...many.map((id) => file(id, 1500)), file("z")]);
    const long = await start(subs[0]!, many);
    const short = await start(subs[1]!, ["z"]);
    const d = deps(drive, { files: 1, turnMs: 1 });
    // turnMs 1: it asks before every file; it still gets something done each time.
    drive.intercept = () => (Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2), null);
    await workDriveJob(d, (await claimDriveJob(d))!);
    expect((await look(subs[0]!, long)).job.status).toBe("copying");
    await runDriveImport({ ...d, turnMs: 0 });
    expect((await look(subs[1]!, short)).job.status).toBe("done");
    // Nobody is waiting any more: to its end.
    await runDriveImport(d);
    expect((await look(subs[0]!, long)).job).toMatchObject({ status: "done", files: { copied: 6 } });
    expect(await assets()).toHaveLength(7);
    expect(s3.objects.size).toBe(7);
  });

  it("imports at the same time share the files and the memory they may use, and none is shut out", async () => {
    const ids = (n: number) => Array.from({ length: 5 }, (_, i) => `s${n}-${i}`);
    const drive = new FakeDrive(subs.flatMap((_, n) => ids(n).map((id) => file(id, 4500))));
    for (const [n, sub] of subs.entries()) await start(sub, ids(n));
    let now = 0;
    let most = 0;
    const slow = (async (url: string | URL, init: RequestInit = {}) => {
      if (!String(url).includes("alt=media")) return drive.fetch(url, init);
      most = Math.max(most, ++now);
      await wait(3);
      now--;
      return drive.fetch(url, init);
    }) as typeof fetch;
    const buffers = new Slots(4);
    const extraFiles = new Slots(2);
    const d = deps(drive, { fetch: slow, files: 4, parts: 3, buffers, extraFiles });
    expect(await Promise.all([1, 2, 3].map(async () => {
      let job = null;
      while (!job) job = await claimDriveJob(d);
      await workDriveJob(d, job);
      return job.subAccountId;
    }))).toHaveLength(3);
    expect(most).toBe(4);
    expect(buffers.inUse).toBe(0);
    expect(extraFiles.inUse).toBe(0);
    expect(await assets()).toHaveLength(15);
    expect(s3.objects.size).toBe(15);
  });

  it("slots: first come first served, a big ask isn't overtaken, and giving up frees the line", async () => {
    const slots = new Slots(3);
    const one = await slots.take(2);
    const order: string[] = [];
    const stop = new AbortController();
    const big = slots.take(9, stop.signal).then(() => order.push("big"), () => order.push("gave up"));
    const small = slots.take(1).then((back) => (order.push("small"), back()));
    await wait(5);
    expect(order).toEqual([]);
    stop.abort(new Error("no"));
    await Promise.all([big, small]);
    expect(order.sort()).toEqual(["gave up", "small"]);
    one();
    one();
    expect(slots.inUse).toBe(0);
    await expect(slots.take(1, stop.signal)).rejects.toThrow("no");
  });
});

it("a second copy of a file goes to the storage trash and out of the right bucket", async () => {
  const r2 = r2Client(r2Config()!, s3.fetch);
  for (const [bucket, path] of [["media", `${subs[0]}/other/x.png`], ["library", `${subs[0]}/docs/x.zip`]] as const) {
    await r2.put(bucket, path, Buffer.from("x"), "application/octet-stream");
    await t.admin.execute(sql`insert into public.storage_trash (path) values (${path})`);
  }
  expect(await emptyStorageTrash(service, r2)).toBe(2);
  expect(s3.objects.size).toBe(0);
});

it("knows which database errors pass by themselves", () => {
  for (const code of ["57014", "57P01", "55P03", "40P01", "53300", "CONNECTION_CLOSED", "CONNECT_TIMEOUT", DB_TIMEOUT]) expect(isDbHiccup({ cause: { code } }), code).toBe(true);
  for (const code of ["55000", "42501", "22023", "23505", undefined]) expect(isDbHiccup({ code }), String(code)).toBe(false);
});
