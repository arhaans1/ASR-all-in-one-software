import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

// The feed's right-side boxes over MCP (docs/COMMUNITY.md "Right rail"): always listed in order, and shown, hidden or
// reordered without touching the others. Core's reads and writes are replaced.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
let saved: { widgets: Record<string, unknown> } = { widgets: {} };
const sets: Record<string, unknown>[] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    setPortalScope: async () => {},
    getEngagementSettings: async () => ({ ...saved, recordingsPage: false, checkinsEnabled: true }),
    setEngagementSettings: async (_tx: unknown, _s: unknown, input: { widgets?: Record<string, unknown> }) => {
      sets.push(input);
      if (input.widgets) saved = { widgets: { ...saved.widgets, ...input.widgets } };
    },
  };
});
const { communityEngagementTools } = await import("../src/lib/mcp/tools-community-engagement");
const { RAIL_BOXES } = await import("@asr/core");

type Out = { widgets: Record<string, unknown>; right_rail: { position: number; box: string; label: string; shown: boolean }[] };
const tools = new Map<string, { description: string; input: z.ZodRawShape; run: (a: Record<string, unknown>) => Promise<unknown> }>();
communityEngagementTools(
  ((name: string, description: string, input: z.ZodRawShape, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, { description, input, run })) as never,
  {
    userId: "u",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "user", modules: ["community"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  } as never,
);
/** As a client calls it: the arguments go through the tool's own schema. */
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const t = tools.get(name)!;
  return (await t.run(z.object(t.input).parse(args) as Record<string, unknown>)) as Out;
};
const get = () => call("get_community_feed_widgets");
const set = (right_rail: Record<string, unknown>) => call("set_community_feed_widgets", { right_rail });
const boxes = (o: Out) => o.right_rail.map((x) => (x.shown ? x.box : `-${x.box}`));

beforeEach(() => {
  saved = { widgets: {} };
  sets.length = 0;
});

describe("the feed's right-side boxes over MCP", () => {
  it("are listed in order even when none were ever saved, and named in both tools", async () => {
    const r = await get();
    expect(boxes(r)).toEqual([...RAIL_BOXES]);
    expect(r.right_rail[0]).toEqual({ position: 1, box: "about", label: "About this community", shown: true });
    for (const name of ["get_community_feed_widgets", "set_community_feed_widgets"]) {
      const d = tools.get(name)!.description;
      for (const word of ["right_rail", "right side", ...RAIL_BOXES]) expect(d).toContain(word);
    }
    expect(tools.get("set_community_feed_widgets")!.description).toMatch(/^Show, hide or reorder/);
  });

  it("hides, shows and reorders only what's named", async () => {
    expect(boxes(await set({ hide: ["leaderboard", "groups"] }))).toEqual(["about", "-leaderboard", "learning", "-groups", "events", "checklist"]);
    // Moving boxes keeps what's hidden hidden.
    expect(boxes(await set({ order: ["events", "leaderboard"] }))).toEqual(["events", "-leaderboard", "about", "learning", "-groups", "checklist"]);
    expect(boxes(await set({ show: ["groups"], hide: ["about"], order: ["groups"] }))).toEqual(["groups", "events", "-leaderboard", "-about", "learning", "checklist"]);
    expect(await get()).toEqual(await get());
    // Only the boxes were sent to be saved.
    expect(sets.every((s) => Object.keys(s.widgets as object).join() === "rail" && s.recordingsPage === undefined && s.checkinsEnabled === undefined)).toBe(true);
  });

  it("goes along with other widgets, and the older widgets.rail still works", async () => {
    await call("set_community_feed_widgets", { widgets: { hero: { enabled: true, title: "Hi" } }, right_rail: { hide: ["about"] } });
    expect(sets[0]!.widgets).toMatchObject({ hero: { enabled: true, title: "Hi" }, rail: expect.arrayContaining([{ key: "about", show: false }]) });
    const r = await call("set_community_feed_widgets", { widgets: { rail: [{ key: "checklist" }, { key: "about", show: false }] } });
    expect(boxes(r)).toEqual(["checklist", "-about", "leaderboard", "learning", "groups", "events"]);
    expect(r.widgets.rail).toHaveLength(RAIL_BOXES.length);
    // Not mentioned: not touched.
    await call("set_community_feed_widgets", { recordings_page: true });
    expect(sets.at(-1)!.widgets).toBeUndefined();
  });

  it("refuses unknown boxes and contradictions", async () => {
    await expect(set({ hide: ["sidebar"] })).rejects.toThrow();
    await expect(set({ hidden: ["about"] })).rejects.toThrow();
    await expect(set({ show: ["about"], hide: ["about"] })).rejects.toThrow("both show and hide");
    await expect(call("set_community_feed_widgets", { right_rail: { hide: ["about"] }, widgets: { rail: [] } })).rejects.toThrow("not both");
    expect(sets).toEqual([]);
  });
});
