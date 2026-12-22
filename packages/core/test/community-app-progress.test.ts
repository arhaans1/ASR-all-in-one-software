import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { APP_BRIDGE_GUIDE, APP_HELLO, appDocument, appProgress, type AppBoot, DEFAULT_SAMPLE_SETUP, parseAppRequest, SAMPLE_PROGRESS, sampleMember, type StudentEngagement } from "../src";

// asrApp.getProgress() (docs/COMMUNITY.md "Mini apps"): only the signed-in member's own numbers, and no way to ask for
// anyone else's.

describe("getProgress", () => {
  it("the request carries nothing but the call: an id sent along is dropped", () => {
    const r = parseAppRequest({ __asrApp: 1, id: 4, op: "getProgress", contactId: "someone", key: "contactId", value: "someone", member: { id: "x" } });
    expect(r).toEqual({ __asrApp: 1, id: 4, op: "getProgress" });
    expect(parseAppRequest({ id: 4, op: "getProgress" })).toBeNull();
    expect(parseAppRequest({ __asrApp: 1, id: "4", op: "getProgress" })).toBeNull();
  });

  it("gives points, level, next level, streaks and earned badges, and nothing else of the member's", () => {
    const e = sampleMember(DEFAULT_SAMPLE_SETUP).engagement;
    const p = appProgress(e);
    expect(Object.keys(p).sort()).toEqual(["badges", "level", "nextLevel", "points", "streak", "thisWeek"]);
    expect(p).toMatchObject({ points: 42, level: { number: 3, name: "Contributor" }, nextLevel: { number: 4, pointsToGo: 23 }, streak: { current: 7, longest: 12, checkin: 5 } });
    expect(p.badges).toEqual([expect.objectContaining({ name: "7-day streak", image_url: null, awarded_at: expect.any(String) })]);
    // Someone on the last level with no streak yet.
    const last = appProgress({ ...e, next_level: null, streaks: {} } as StudentEngagement);
    expect(last).toMatchObject({ nextLevel: null, streak: { current: 0, longest: 0, checkin: 0 } });
  });

  it("the sample and the guide match the real shape", () => {
    const real = appProgress(sampleMember(DEFAULT_SAMPLE_SETUP).engagement);
    expect(Object.keys(SAMPLE_PROGRESS)).toEqual(Object.keys(real));
    expect(Object.keys(SAMPLE_PROGRESS.badges[0]!)).toEqual(Object.keys(real.badges[0]!));
    expect(APP_BRIDGE_GUIDE).toContain("asrApp.getProgress()");
  });

  it("a call made before the portal listens is sent again, same id, once it says hello; arguments never leave the app", async () => {
    const doc = appDocument({ html: "", css: "", js: "" }, { app: { id: "a", slug: "a", name: "A", version: 1 }, member: { firstName: "K" }, placement: "community", allowedEvents: [], checkinsEnabled: true, preview: false, state: {}, brand: null } as unknown as AppBoot);
    const bridge = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!).find((x) => x.includes("asrApp = api"))!;
    const posted: Record<string, unknown>[] = [];
    const parent = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
    let hear: (e: unknown) => void = () => undefined;
    const window = { __ASR_APP_BOOT__: {}, addEventListener: (type: string, fn: typeof hear) => void (type === "message" && (hear = fn)) } as Record<string, unknown>;
    runInNewContext(bridge, { window, parent, document: { documentElement: { scrollHeight: 300 }, body: { scrollHeight: 300 }, readyState: "loading", addEventListener: () => undefined }, setTimeout: () => 0 });
    const asked = (window.asrApp as { getProgress: (x?: unknown) => Promise<unknown> }).getProgress({ contactId: "someone" });
    hear({ source: parent, data: APP_HELLO });
    const calls = posted.filter((m) => m.op === "getProgress");
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    expect(Object.keys(calls[0]!).sort()).toEqual(["__asrApp", "id", "op"]);
    expect(posted).toContainEqual({ __asrApp: 1, op: "resize", height: 300 });
    hear({ source: parent, data: { __asrApp: 1, id: calls[0]!.id, ok: true, result: SAMPLE_PROGRESS } });
    expect(await asked).toEqual(SAMPLE_PROGRESS);
    hear({ source: parent, data: APP_HELLO });
    expect(posted.filter((m) => m.op === "getProgress")).toHaveLength(2);
  });
});
