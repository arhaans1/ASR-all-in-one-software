import { beforeEach, describe, expect, it, vi } from "vitest";

// asrApp.getProgress() on the server, the sample member's actions, "A normal member" before launch, and the badge form
// (docs/COMMUNITY.md "Mini apps", "Badges"; docs/COURSES.md "Preview as member"), with the session and database replaced.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const APP = "22222222-2222-4333-8444-555555555555";
const ME = "33333333-2222-4333-8444-555555555555";
const OTHER = "44444444-2222-4333-8444-555555555555";
const reads: unknown[][] = [];
const saves: Record<string, unknown>[] = [];
const state = { viewer: null as { contactId: string; preview: boolean } | null, app: true, normal: null as string | null, started: [] as unknown[][], login: false };

vi.mock("next/navigation", () => ({ redirect: () => undefined, unstable_rethrow: () => undefined, notFound: () => { throw new Error("not found"); } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/learn", () => ({ portalViewer: async () => state.viewer, portalTx: async (fn: (tx: unknown) => unknown) => fn({}), studentContactId: async () => state.viewer?.contactId ?? null }));
vi.mock("@/lib/team-portal", () => ({ teamPortalLogin: async () => (state.login ? {} : null), appUserId: async () => (state.login ? "u" : null) }));
vi.mock("@/lib/portal-base", () => ({ portalIdOf: async () => SUB, portalBase: async () => `/learn/${SUB}` }));
vi.mock("@/lib/learning-portal", () => ({ learningPortals: async () => ({ portal: { id: SUB } }), asPortalUser: async (_p: string, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@/lib/learn-preview", () => ({ startPortalPreview: async (...a: unknown[]) => (state.started.push(a), "/learn/x") }));
vi.mock("@/lib/session", () => ({ requireModule: async () => ({ agency: { id: "a" }, userId: "u" }), asUser: async (fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const mine = { ...real.sampleMember(real.DEFAULT_SAMPLE_SETUP).engagement, points: 321 };
  return {
    ...real,
    studentAppState: async (_tx: unknown, sub: string, contact: string, app: string) => (reads.push(["state", sub, contact, app]), state.app ? {} : null),
    studentEngagement: async (_tx: unknown, sub: string, contact: string) => (reads.push(["engagement", sub, contact]), mine),
    studentCheckin: async () => void reads.push(["checkin"]),
    studentPointsLog: async () => (reads.push(["log"]), []),
    normalPortalMember: async () => state.normal,
    saveBadge: async (_tx: unknown, _scope: unknown, input: Record<string, unknown>) => (saves.push(input), "b"),
  };
});

const { sampleMemberId, DEFAULT_SAMPLE_SETUP, sampleMember } = await import("@asr/core");
const { appProgressAction } = await import("../src/app/learn/[subAccountId]/apps/actions");
const { checkinAction, engagementPulseAction, pointsLogAction } = await import("../src/app/learn/[subAccountId]/_ui/engagement/actions");
const { badgeAction } = await import("../src/app/s/[subAccountId]/learning/engagement/actions");
const { previewAsAction } = await import("../src/app/learn/[subAccountId]/preview-actions");
const PREVIEW_SAMPLE_MEMBER = sampleMemberId(SUB);
const sample = sampleMember(DEFAULT_SAMPLE_SETUP).engagement;

beforeEach(() => {
  reads.length = saves.length = state.started.length = 0;
  Object.assign(state, { viewer: { contactId: ME, preview: false }, app: true, normal: null, login: false });
});

describe("appProgressAction", () => {
  it("reads only the signed-in member, whatever else is passed", async () => {
    const r = await (appProgressAction as (...a: unknown[]) => ReturnType<typeof appProgressAction>)(SUB, APP, OTHER, { contactId: OTHER });
    expect(r).toMatchObject({ ok: true, result: { points: 321, level: { number: 3, name: "Contributor" }, streak: { current: 7, longest: 12, checkin: 5 } } });
    expect(reads).toEqual([["state", SUB, ME, APP], ["engagement", SUB, ME]]);
    expect(JSON.stringify(r)).not.toMatch(new RegExp(`${ME}|${OTHER}|portal_id|hide_name|team`));
  });
  it("needs a session and an app this member can open", async () => {
    state.app = false;
    expect(await appProgressAction(SUB, APP)).toMatchObject({ ok: false });
    expect(reads.some((r) => r[0] === "engagement")).toBe(false);
    state.viewer = null;
    expect(await appProgressAction(SUB, APP)).toMatchObject({ ok: false });
  });
  it("a team preview gets sample numbers and reads nobody", async () => {
    state.viewer = { contactId: ME, preview: true };
    expect(await appProgressAction(SUB, APP)).toMatchObject({ ok: true, result: { points: sample.points, badges: [{ name: "7-day streak" }] } });
    expect(reads).toEqual([]);
  });
});

describe("the sample member's actions", () => {
  it("answer from memory and record nothing", async () => {
    state.viewer = { contactId: PREVIEW_SAMPLE_MEMBER, preview: true };
    expect(await engagementPulseAction(SUB)).toBeTruthy();
    expect(await checkinAction(SUB)).toMatchObject({ points: 1, streak: 6 });
    expect((await pointsLogAction(SUB, null)).length).toBeGreaterThan(0);
    expect(reads).toEqual([]);
  });
  it("a real session never gets it, even with its id", async () => {
    state.viewer = { contactId: PREVIEW_SAMPLE_MEMBER, preview: false };
    await engagementPulseAction(SUB);
    expect(reads).toEqual([["engagement", SUB, PREVIEW_SAMPLE_MEMBER]]);
  });
});

describe("the badge form", () => {
  const form = (o: Record<string, string>) => Object.entries(o).reduce((f, [k, v]) => (f.set(k, v), f), new FormData());
  const base = { id: APP, name: "Helper", criteria: "comments", threshold: "5" };
  it("passes the picture and icon only when the form has them", async () => {
    await badgeAction(SUB, {} as never, form(base));
    expect(saves[0]).not.toHaveProperty("imageUrl");
    expect(saves[0]).not.toHaveProperty("icon");
    await badgeAction(SUB, {} as never, form({ ...base, imageUrl: "https://cdn.example.com/a.png" }));
    expect(saves[1]).toMatchObject({ imageUrl: "https://cdn.example.com/a.png" });
    await badgeAction(SUB, {} as never, form({ ...base, imageUrl: "" }));
    expect(saves[2]).toMatchObject({ imageUrl: null });
  });
});

describe('"A normal member" before launch', () => {
  it("is the sample member until there's a real one, on the page that was open", async () => {
    state.login = true;
    await previewAsAction(SUB, "member", "");
    expect(state.started[0]!.slice(0, 3)).toEqual([SUB, PREVIEW_SAMPLE_MEMBER, ""]);
    state.normal = ME;
    await previewAsAction(SUB, "member", "");
    expect(state.started[1]!.slice(0, 3)).toEqual([SUB, ME, ""]);
    // Without the app's own login there's no preview at all.
    state.login = false;
    expect(await previewAsAction(SUB, "member", "")).toMatchObject({ error: expect.any(String) });
    expect(state.started).toHaveLength(2);
  });
});
