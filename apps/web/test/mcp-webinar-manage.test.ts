import { beforeEach, describe, expect, it, vi } from "vitest";

// The webinar management tools, with the core functions replaced: access, partial edits keeping the rest, host actions.
vi.mock("server-only", () => ({}));
const calls: string[] = [];
const saved: Record<string, unknown>[] = [];
type Row = Record<string, unknown> & { id: string; title: string };
let rows: Record<string, Row> = {};
let youtubeConn: { channelTitle: string } | null = null;
const row = (id: string, over: Partial<Row> = {}): Row => ({
  id,
  title: "Masterclass",
  description: null,
  kind: "evergreen",
  status: "draft",
  videoUrl: null,
  joinUrl: null,
  durationMinutes: 60,
  timezone: "Asia/Kolkata",
  startsAt: null,
  dailyTimes: ["11:00", "19:00"],
  schedule: {},
  room: {},
  interactions: [],
  offer: null,
  reminders: {},
  replayHours: 24,
  tags: [],
  pitchAtSeconds: null,
  passwordHash: null,
  youtube: null,
  liveState: {},
  ...over,
});
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getWebinar: async (_tx: unknown, _s: string, id: string) => rows[id] ?? null,
    createWebinar: async (_tx: unknown, _scope: unknown, title: string) => ((rows.w2 = row("w2", { title })), calls.push(`create:${title}`), "w2"),
    updateWebinar: async (_tx: unknown, _s: string, id: string, input: Record<string, unknown>) => {
      const d = real.webinarInput.parse(input);
      saved.push(input);
      calls.push(`update:${id}`);
      rows[id] = { ...rows[id]!, title: d.title, kind: d.kind, status: d.status, startsAt: d.startsAt ? new Date(d.startsAt) : null, room: d.room, tags: d.tags, dailyTimes: d.dailyTimes, interactions: d.interactions };
    },
    deleteWebinar: async (_tx: unknown, _s: string, id: string) => (calls.push(`delete:${id}`), void delete rows[id]),
    answerQuestion: async (_tx: unknown, _s: string, q: string, input: { answer?: string; hidden?: boolean }) => void calls.push(`answer:${q}:${input.answer ?? ""}:${input.hidden ?? ""}`),
    listQuestions: async () => [{ id: "q1", body: "Is it recorded?", answer: null, atSecond: 300, sessionAt: new Date("2026-12-10T13:30:00Z"), hidden: false, createdAt: new Date("2026-12-10T13:35:00Z"), name: "Asha", email: "a@example.com" }],
    runHostAction: async (_tx: unknown, _scope: unknown, id: string, a: { op: string }) => void calls.push(`host:${id}:${JSON.stringify(a)}`),
    youtubeConnection: async () => youtubeConn,
    disconnectYouTube: async () => (calls.push("disconnectYouTube"), void (youtubeConn = null)),
    youtubeLiveDetails: () => ({ watchUrl: "https://youtu.be/b", studioUrl: "https://studio.youtube.com/x", ingestionAddress: "rtmp://a", rtmpsAddress: "rtmps://a", streamKey: "KEY-123" }),
    youtubeStreamStatus: async () => ({ stream: "active" }),
    transitionYouTubeLive: async (_tx: unknown, _s: string, _l: unknown, to: string) => void calls.push(`yt:${to}`),
  };
});

const { webinarManageTools } = await import("../src/lib/mcp/tools-webinars-manage");
const SUB = "11111111-2222-4333-8444-555555555555";
const LIVE = { broadcastId: "b", streamId: "s", encryptedStreamKey: "x", watchUrl: "https://youtu.be/b" };

function setup(level = "admin", modules = ["webinars"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  webinarManageTools(tool, ctx as never);
  return (name: string, args: Record<string, unknown>) => tools.get(name)!({ sub_account_id: SUB, ...args });
}

describe("MCP webinar management tools", () => {
  beforeEach(() => {
    calls.length = 0;
    saved.length = 0;
    youtubeConn = null;
    rows = { w1: row("w1", { tags: ["lead"], room: { hostName: "Dr Rao", chat: "simulated" } }) };
  });

  it("creates a webinar with settings and returns its links", async () => {
    const out = (await setup("user")("create_webinar", { title: "Spring class", daily_times: ["10:00"] })) as Record<string, unknown>;
    expect(calls).toEqual(["create:Spring class", "update:w2"]);
    expect(out).toMatchObject({ id: "w2", title: "Spring class", dailyTimes: ["10:00"], registrationUrl: "https://crm.example.test/w/w2", joinLink: "https://crm.example.test/w/join/w2" });
  });

  it("changes only what's passed: a live start in the webinar's time zone, one room field, the password", async () => {
    const run = setup("user");
    await run("update_webinar", { webinar_id: "w1", kind: "live", starts_at: "2026-12-10T19:00", room: { hostTitle: "Fertility coach" }, password: "secret1" });
    const input = saved[0]!;
    expect(input).toMatchObject({ kind: "live", startsAt: "2026-12-10T13:30:00.000Z", tags: ["lead"], passwordMode: "set", password: "secret1", title: "Masterclass" });
    expect(input.room).toMatchObject({ hostName: "Dr Rao", hostTitle: "Fertility coach", chat: "simulated" });
    await run("update_webinar", { webinar_id: "w1", password: null });
    expect(saved[1]).toMatchObject({ passwordMode: "clear", kind: "live" });
    await expect(run("update_webinar", { webinar_id: "nope", title: "x" })).rejects.toThrow(/No webinar/);
    // The editor's checks apply: publishing needs a link.
    await expect(run("update_webinar", { webinar_id: "w1", status: "published" })).rejects.toThrow();
  });

  it("deletes, lists and answers questions", async () => {
    const run = setup("user");
    expect(await run("list_webinar_questions", { webinar_id: "w1" })).toMatchObject([{ id: "q1", sessionAt: "2026-12-10T13:30:00.000Z" }]);
    await run("answer_webinar_question", { question_id: "q1", answer: "Yes" });
    await expect(run("answer_webinar_question", { question_id: "q1" })).rejects.toThrow(/answer, hidden/);
    expect(await run("delete_webinar", { webinar_id: "w1" })).toEqual({ ok: true, deleted: { id: "w1", title: "Masterclass" } });
    expect(calls).toEqual(["answer:q1:Yes:", "delete:w1"]);
  });

  it("runs host actions and switches the YouTube broadcast on start", async () => {
    rows.w1 = row("w1", { kind: "live", youtube: LIVE });
    youtubeConn = { channelTitle: "Clinic" };
    const run = setup("user");
    await run("webinar_host_action", { webinar_id: "w1", op: "offer", id: "offer-1" });
    await run("webinar_host_action", { webinar_id: "w1", op: "say", body: "Welcome!" });
    expect(await run("webinar_host_action", { webinar_id: "w1", op: "start" })).toEqual({ ok: true, status: "live" });
    expect(calls).toEqual([
      'host:w1:{"op":"offer","id":"offer-1"}',
      'host:w1:{"op":"say","body":"Welcome!","replyTo":null,"private":false}',
      'host:w1:{"op":"start"}',
      "yt:live",
    ]);
  });

  it("keeps the YouTube stream key out of replies, admins only, and needs the Webinars module", async () => {
    rows.w1 = row("w1", { kind: "live", youtube: LIVE });
    await expect(setup("user")("get_webinar_youtube", { webinar_id: "w1" })).rejects.toThrow(/Only admins/);
    await expect(setup("admin", [])("get_webinar", { webinar_id: "w1" })).rejects.toThrow(/isn't turned on/);
    await expect(setup()("disconnect_youtube", {})).rejects.toThrow(/isn't connected/);
    youtubeConn = { channelTitle: "Clinic" };
    const yt = await setup()("get_webinar_youtube", { webinar_id: "w1" });
    expect(yt).toMatchObject({ connected: true, channel: "Clinic", live: { watchUrl: "https://youtu.be/b" }, status: { stream: "active" } });
    expect(JSON.stringify(yt)).not.toContain("KEY-123");
    expect(await setup()("disconnect_youtube", {})).toEqual({ ok: true });
  });
});
