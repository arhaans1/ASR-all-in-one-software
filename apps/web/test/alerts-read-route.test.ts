import { beforeEach, describe, expect, it, vi } from "vitest";

const { mark } = vi.hoisted(() => ({ mark: vi.fn() }));
vi.mock("@asr/core", () => ({ markTeamNotificationsRead: mark }));
vi.mock("@/lib/session", () => ({ asUser: (fn: (tx: unknown) => unknown) => fn("tx") }));
vi.mock("@/lib/actions", () => ({
  runDataAction: (fn: () => Promise<unknown>) => fn().then((data) => ({ ok: true, data }), (e: Error) => ({ error: e.message })),
}));
const { POST } = await import("../src/app/api/alerts/[subAccountId]/read/route");

const SUB = "22222222-2222-4222-8222-222222222222";
const ID = "11111111-1111-4111-8111-111111111111";
const post = (body: unknown, headers: Record<string, string> = {}, sub = SUB) =>
  POST(new Request("https://app.test/x", { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers }, body: JSON.stringify(body) }), { params: Promise.resolve({ subAccountId: sub }) });

beforeEach(() => void mark.mockReset().mockResolvedValue(undefined));

describe("POST /api/alerts/<account>/read", () => {
  it("marks the given alerts read as the person", async () => {
    const res = await post({ ids: [ID] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, data: null });
    expect(mark).toHaveBeenCalledExactlyOnceWith("tx", SUB, [ID]);
  });

  it("refuses other sites, other content types and bad ids", async () => {
    expect((await post({ ids: [ID] }, { "sec-fetch-site": "cross-site" })).status).toBe(400);
    expect((await post({ ids: [ID] }, { "content-type": "text/plain" })).status).toBe(400);
    expect((await post({ ids: ["x"] })).status).toBe(400);
    expect((await post({ ids: [] })).status).toBe(400);
    expect((await post({ ids: [ID] }, {}, "nope")).status).toBe(400);
    expect(mark).not.toHaveBeenCalled();
  });

  it("reports a failure instead of hiding it", async () => {
    mark.mockRejectedValue(new Error("This alert couldn't be dismissed."));
    const res = await post({ ids: [ID] });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "This alert couldn't be dismissed." });
  });
});
