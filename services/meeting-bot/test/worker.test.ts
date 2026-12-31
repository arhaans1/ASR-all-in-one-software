import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appApi, ApiError, type Job } from "../src/api";
import type { MeetView } from "../src/meet-page";
import { readSettings } from "../src/settings";
import { startWorker, type OpenCall } from "../src/worker";

/** The whole bot against a made-up app, storage and Google Meet; recordings are real files made by ffmpeg when it's there. */

const hasFfmpeg = (() => {
  try {
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const tone = (file: string, seconds: number) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-ac", "1", "-c:a", "libopus", "-b:a", "20k", file]);

const id = "11111111-1111-4111-8111-111111111111";
const claim = "22222222-2222-4222-8222-222222222222";
const job = (): Job => ({ id, claim, url: "https://meet.google.com/abc-defg-hij", botName: "Bot", startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString() });

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "bot-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The app's routes and R2, in memory. */
function fakeApp(o: { jobs?: Job[]; refuse?: (path: string) => number | null } = {}) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const files: { bytes: number; type: string | null }[] = [];
  let jobs = o.jobs ?? [];
  const f = (async (url: string, init: RequestInit) => {
    if (url.startsWith("https://r2.test/")) {
      files.push({ bytes: (init.body as Blob).size, type: new Headers(init.headers).get("content-type") });
      return new Response(null, { status: 200 });
    }
    const path = url.split("/api/meeting-bot/")[1]!;
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${"s".repeat(32)}`);
    calls.push({ path, body: JSON.parse(init.body as string) as Record<string, unknown> });
    const no = o.refuse?.(path);
    if (no) return new Response("no", { status: no });
    if (path === "sync") {
      const given = jobs;
      jobs = [];
      return Response.json({ jobs: given, stop: [] });
    }
    if (path === "upload") return Response.json({ url: "https://r2.test/put?signature=x", headers: { "content-type": "audio/webm", "cache-control": "private" } });
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  const settings = readSettings({ MEETING_BOT_SECRET: "s".repeat(32), ASR_API_URL: "http://localhost:1", MEETING_BOT_DATA: dir }).settings!;
  return { calls, files, settings, api: appApi({ ...settings, fetch: f, pause: async () => undefined }), of: (p: string) => calls.filter((c) => c.path === p) };
}
const view = (people: string[], phase: MeetView["phase"] = "in_call"): MeetView => ({ phase, people, nameless: 0, own: [], captions: people.map((n) => ({ key: n, name: n, text: String(Math.random()) })), captionsOn: true, guest: false, speaking: [] });
const opens = (look: (n: number) => MeetView, seconds = 5): OpenCall => async (_j, file, save) => {
  let n = 0;
  return {
    look: async () => look(n++), stepIn: async () => undefined, captions: async () => undefined, notice: async () => undefined, save, recorderEnded: () => false,
    own: () => ({ names: [], signedIn: false }), signInEnded: () => false, see: async () => ({ text: "Meet\nYou can't join this video call", shot: "/9j/" }),
    startRecording: async () => void tone(file, seconds), close: async () => undefined,
  };
};
const quick = { pollMs: 50, rules: { lookEveryMs: 5 }, log: () => undefined };

describe("the bot", () => {
  it.skipIf(!hasFfmpeg)("takes a meeting, puts the recording straight in storage, tells the app who spoke, and clears the disk", async () => {
    const app = fakeApp({ jobs: [job()] });
    const w = startWorker(app.settings, app.api, opens((n) => (n < 5 ? view(["Bot", "Asha"]) : view([], "ended"))), quick);
    await vi.waitFor(() => expect(app.of("finish")).toHaveLength(1), 10_000);
    await w.stop();
    expect(app.files).toEqual([{ bytes: expect.any(Number), type: "audio/webm" }]);
    expect(app.of("finish")[0]!.body).toMatchObject({ id, claim, mime: "audio/webm", participants: ["Asha"], turns: [{ n: "Asha" }] });
    expect(app.of("finish")[0]!.body.durationMs).toBeGreaterThan(4_500);
    expect(app.of("sync")[0]!.body).toMatchObject({ capacity: 4, free: 4, active: [] });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("tells the app why it couldn't, and refuses links that aren't Google Meet", async () => {
    const said: string[] = [];
    const app = fakeApp({ jobs: [job(), { ...job(), id: id.replace(/1/g, "3"), url: "https://evil.example/abc-defg-hij" }] });
    const w = startWorker(app.settings, app.api, opens(() => view([], "blocked")), { ...quick, log: (m) => said.push(m) });
    await vi.waitFor(() => expect(app.of("failed")).toHaveLength(2), 10_000);
    await w.stop();
    expect(app.of("failed").map((c) => c.body.error).sort()).toEqual(["crash", "google_blocked"]);
    // What the page showed goes along and in the log; the link that was never opened has nothing to show.
    expect(app.of("failed").find((c) => c.body.id === id)!.body).toMatchObject({ detail: "Meet\nYou can't join this video call", shot: "/9j/", retry: false });
    expect(app.of("failed").find((c) => c.body.id !== id)!.body).not.toHaveProperty("detail");
    expect(said).toContainEqual(`${id}: not recorded (google_blocked). The page: Meet | You can't join this video call`);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("still says why when the app won't take the picture", async () => {
    const bodies: unknown[] = [];
    const f = (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { shot?: string };
      bodies.push(body);
      return body.shot ? new Response("too big", { status: 413 }) : Response.json({ status: "failed" });
    }) as unknown as typeof fetch;
    await appApi({ api: "http://localhost:1", secret: "x", fetch: f, pause: async () => undefined }).failed({ id, claim }, "google_blocked", false, { detail: "d", shot: "x" });
    expect(bodies).toEqual([{ id, claim, error: "google_blocked", retry: false, detail: "d", shot: "x" }, { id, claim, error: "google_blocked", retry: false }]);
  });

  it.skipIf(!hasFfmpeg)("keeps a recording the app couldn't take, and hands it in after a restart, even one cut short", async () => {
    const down = fakeApp({ jobs: [job()], refuse: (p) => (p === "upload" ? 503 : null) });
    const w = startWorker(down.settings, down.api, opens((n) => (n < 5 ? view(["Bot", "Asha"]) : view([], "ended"))), quick);
    await vi.waitFor(() => expect(down.of("upload").length).toBeGreaterThanOrEqual(5), 10_000);
    await w.stop();
    expect(existsSync(join(dir, id, "job.json"))).toBe(true);

    const up = fakeApp();
    const again = startWorker(up.settings, up.api, opens(() => view([])), quick);
    await vi.waitFor(() => expect(up.of("finish")).toHaveLength(1), 10_000);
    await again.stop();
    expect(up.of("finish")[0]!.body).toMatchObject({ id, claim, participants: ["Asha"] });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("clears what can't be handed in", async () => {
    mkdirSync(join(dir, id));
    writeFileSync(join(dir, id, "audio.webm"), "");
    const app = fakeApp();
    const w = startWorker(app.settings, app.api, opens(() => view([])), quick);
    await vi.waitFor(() => expect(readdirSync(dir)).toEqual([]), 5_000);
    await w.stop();
  });

  it("goes on asking while the app isn't set up, saying so once", async () => {
    const said: string[] = [];
    const app = fakeApp({ refuse: () => 503 });
    const w = startWorker(app.settings, app.api, opens(() => view([])), { ...quick, log: (m) => said.push(m) });
    await vi.waitFor(() => expect(app.of("sync").length).toBeGreaterThan(2), 5_000);
    await w.stop();
    expect(said).toEqual([expect.stringContaining("isn't set up yet")]);
  });

  it("doesn't put the storage address in an error, or try again after a plain no", async () => {
    writeFileSync(join(dir, "a.webm"), "x");
    let n = 0;
    const f = (async (url: string) => (n++, url.includes("r2.test") ? new Response("SECRET", { status: 400 }) : Response.json({ url: "https://r2.test/a?signature=SECRET", headers: {} }))) as unknown as typeof fetch;
    const error = await appApi({ api: "http://localhost:1", secret: "x", fetch: f, pause: async () => undefined }).handIn({ id, claim }, join(dir, "a.webm"), { mime: "audio/webm", durationMs: 1, startedAt: null, participants: [], turns: [] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as Error).message).not.toContain("SECRET");
    expect(n).toBe(2);
  });
});
