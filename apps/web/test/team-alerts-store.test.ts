import { beforeEach, describe, expect, it, vi } from "vitest";

// Dismissing alerts (docs/ONBOARDING-REVAMP.md "Dismissing alerts"): what this tab hides, sends and sends again.
const ID = "11111111-1111-4111-8111-111111111111";
const saved = new Map<string, string>();
const fetchMock = vi.fn();
type Store = typeof import("../src/lib/team-alerts-store");
/** The page as after a (re)load: the module starts over, sessionStorage stays. */
const load = async (): Promise<Store> => {
  vi.resetModules();
  return import("../src/lib/team-alerts-store");
};

beforeEach(() => {
  saved.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("dismissing alerts", () => {
  it("hides at once and sends a keepalive request, not a server action", async () => {
    const s = await load();
    fetchMock.mockResolvedValue(Response.json({ ok: true, data: null }));
    const done = s.readAlerts("sub", [ID]);
    expect(s.alertsState().hidden.has(ID)).toBe(true);
    await done;
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/alerts/sub/read", expect.objectContaining({ method: "POST", keepalive: true, body: JSON.stringify({ ids: [ID] }) }));
    expect(s.alertsState().hidden.has(ID)).toBe(true);
    expect(s.alertsState().failed.size).toBe(0);
    expect(saved.get("asr-alerts-read")).toBe("{}");
  });

  it.each([
    ["the server refuses", () => Promise.resolve(Response.json({ error: "No." }, { status: 500 })), "No."],
    ["the connection is down", () => Promise.reject(new TypeError("Failed to fetch")), "couldn't be dismissed"],
    ["the session ended (the sign-in page answers)", () => Promise.resolve(new Response("<html>")), "couldn't be dismissed"],
  ])("puts the alert back with a message when %s", async (_n, answer, message) => {
    const s = await load();
    fetchMock.mockImplementation(answer);
    await s.readAlerts("sub", [ID]);
    expect(s.alertsState().hidden.has(ID)).toBe(false);
    expect(s.alertsState().failed.get(ID)).toContain(message);
  });

  it("a reload before the answer hides it again and sends it again; arrived ones are forgotten", async () => {
    let s = await load();
    fetchMock.mockReturnValue(new Promise(() => undefined));
    void s.readAlerts("sub", [ID, "gone"]);
    s = await load();
    expect(s.alertsState().hidden.size).toBe(0);
    fetchMock.mockReset().mockResolvedValue(Response.json({ ok: true }));
    s.resumeAlertReads("sub", [ID]);
    expect([...s.alertsState().hidden]).toEqual([ID]);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ ids: [ID] });
    await vi.waitFor(() => expect(saved.get("asr-alerts-read")).toBe("{}"));
  });

  it("confirmed while the next page was already being made: that page hides it and sends it again, a later one shows it if it's back", async () => {
    let s = await load();
    fetchMock.mockImplementation(async () => Response.json({ ok: true }));
    await s.readAlerts("sub", [ID]);
    const answered = Date.now();
    // Reloaded just before the answer: the page still lists the alert.
    vi.stubGlobal("performance", { timeOrigin: answered - 50 });
    s = await load();
    fetchMock.mockClear();
    s.resumeAlertReads("sub", [ID]);
    expect(s.alertsState().hidden.has(ID)).toBe(true);
    // Sent again: hidden here always means marked read, even if it had just become unread again.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(saved.get("asr-alerts-read")).toBe("{}"));
    // A page asked for well after it: an alert listed there is unread again.
    vi.stubGlobal("performance", { timeOrigin: answered + 60_000 });
    s = await load();
    s.resumeAlertReads("sub", [ID]);
    expect(s.alertsState().hidden.has(ID)).toBe(false);
  });

  it("a request cut off by leaving the page is still sent by the next one", async () => {
    let s = await load();
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await s.readAlerts("sub", [ID]);
    s = await load();
    fetchMock.mockReset().mockResolvedValue(Response.json({ ok: true }));
    s.resumeAlertReads("sub", [ID]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(s.alertsState().hidden.has(ID)).toBe(true);
    await vi.waitFor(() => expect(saved.get("asr-alerts-read")).toBe("{}"));
  });

  it("a conversation's next message shows, though the last one was dismissed", async () => {
    const s = await load();
    fetchMock.mockResolvedValue(Response.json({ ok: true }));
    const first = s.alertKey({ id: ID, kind: "conversation_message", at: 1 });
    await s.readAlerts("sub", [first]);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ ids: [ID] });
    expect(s.alertsState().hidden.has(first)).toBe(true);
    expect(s.alertsState().hidden.has(s.alertKey({ id: ID, kind: "conversation_message", at: 2 }))).toBe(false);
  });
});
