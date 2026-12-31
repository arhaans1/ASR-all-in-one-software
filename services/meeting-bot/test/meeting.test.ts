import { describe, expect, it } from "vitest";
import type { MeetView } from "../src/meet-page";
import { attend, type Call, type Known, type Rules } from "../src/meeting";

/** The course of one meeting, against a made-up page and clock. */

const T0 = Date.parse("2026-01-01T10:00:00Z");
const job = { botName: "ASR Notetaker", startsAt: new Date(T0).toISOString(), endsAt: new Date(T0 + 30 * 60_000).toISOString() };
const rules: Rules = { waitMinutes: 15, maxMinutes: 150, aloneSeconds: 120, lookEveryMs: 1000 };
const v = (phase: MeetView["phase"], people: string[] | null = [], more: Partial<MeetView> = {}): MeetView => ({ phase, people, nameless: 0, own: [], captions: [], captionsOn: true, guest: false, speaking: [], ...more });

/** `at`: what the page shows, by seconds since the start. */
function play(at: (s: number) => MeetView, o: { stopAt?: number; recorderEndsAt?: number; own?: { names: string[]; signedIn: boolean }; signInEnded?: boolean } = {}) {
  let now = T0;
  const did: string[] = [];
  const saved: Known[] = [];
  const sec = () => (now - T0) / 1000;
  const call: Call = {
    look: async () => at(sec()),
    stepIn: async () => void did.push("step"),
    captions: async () => void did.push("captions"),
    notice: async () => void did.push("notice"),
    startRecording: async () => void did.push("record"),
    recorderEnded: () => sec() >= (o.recorderEndsAt ?? Infinity),
    own: () => o.own ?? { names: [], signedIn: false },
    signInEnded: () => o.signInEnded ?? false,
    see: async () => ({ text: "", shot: null }),
    save: async (k) => void saved.push(k),
  };
  const outcome = attend(job, call, rules, { stopping: () => sec() >= (o.stopAt ?? Infinity), onRecording: () => did.push("on"), clock: { now: () => now, sleep: async (ms) => void (now += ms) } });
  return outcome.then((r) => ({ r, did, saved, sec: sec() }));
}
const ME = "ASR Notetaker";

describe("attending a meeting", () => {
  it("leaves its own names out, also one the page tells it later", async () => {
    const { r } = await play((s) => (s < 60 ? v("in_call", ["ASR Team Operations", "Agency Bot", "Asha"], { own: s < 10 ? [] : ["Agency Bot"], speaking: ["Agency Bot", "Asha"] }) : v("ended")), { own: { names: ["ASR Team Operations"], signedIn: true } });
    expect(r).toMatchObject({ kind: "recorded", known: { participants: ["Asha"] } });
    expect(r.kind === "recorded" && [...new Set(r.known.turns.map((t) => t.n))]).toEqual(["Asha"]);
  });

  it("doesn't leave people whose names it can't read, until the meeting's time is over", async () => {
    const { r, sec } = await play(() => v("in_call", [ME], { nameless: 1 }));
    expect(r).toMatchObject({ kind: "recorded", why: "alone", known: { participants: [] } });
    expect(sec).toBeGreaterThan(45 * 60);
  });

  it("asks to join, waits, records, and leaves two minutes after everyone else", async () => {
    const { r, did, saved, sec } = await play((s) =>
      s < 2 ? v("loading") : s < 4 ? v("prejoin") : s < 60 ? v("waiting") : s < 600 ? v("in_call", [ME, "Asha", "Ravi (Host)"], { captionsOn: s > 70, captions: [{ key: "1", name: "Asha", text: String(s) }] }) : v("in_call", [ME]));
    expect(r).toMatchObject({ kind: "recorded", why: "alone", known: { startedAt: new Date(T0 + 60_000).toISOString(), participants: ["Asha", "Ravi"] } });
    expect(did.slice(-5)).toEqual(expect.arrayContaining(["record", "on", "captions", "notice"]));
    expect(did.filter((d) => d === "notice")).toHaveLength(1);
    expect(did.filter((d) => d === "step").length).toBeGreaterThan(1);
    expect(sec).toBeGreaterThan(719);
    expect(sec).toBeLessThan(725);
    expect(saved.length).toBeGreaterThan(30);
    expect(r.kind === "recorded" && r.known.turns[0]).toMatchObject({ n: "Asha", s: 0 });
  });

  it("says why it didn't get in", async () => {
    for (const [phase, error] of [["denied", "denied"], ["blocked", "google_blocked"], ["no_answer", "not_admitted"], ["not_found", "meeting_not_found"], ["sign_in", "sign_in_required"]] as const) {
      expect((await play(() => v(phase))).r).toEqual({ kind: "failed", error, retry: false });
    }
    expect((await play(() => v("blocked"), { signInEnded: true })).r).toEqual({ kind: "failed", error: "google_signed_out", retry: false });
    expect((await play(() => v("denied"), { signInEnded: true })).r).toMatchObject({ error: "denied" });
    expect((await play(() => v("waiting"))).r).toEqual({ kind: "failed", error: "not_admitted", retry: false });
    expect((await play(() => v("loading"))).r).toEqual({ kind: "failed", error: "crash", retry: true });
  });

  it("isn't company for itself when it's signed in, whether it knows its account's name or not", async () => {
    const known = await play((s) => v("in_call", s < 300 ? ["ASR Team (You)", "Asha"] : ["ASR Team"]), { own: { names: ["ASR Team"], signedIn: true } });
    expect(known.r).toMatchObject({ kind: "recorded", why: "alone", known: { participants: ["Asha"] } });
    expect(known.sec).toBeLessThan(425);
    const unknown = { own: { names: [], signedIn: true } };
    expect((await play((s) => v("in_call", s < 300 ? ["ASR Team", "Asha"] : ["ASR Team"]), unknown)).r).toMatchObject({ kind: "recorded", why: "alone" });
    expect((await play(() => v("in_call", ["ASR Team"]), unknown)).r).toMatchObject({ error: "nobody_joined" });
  });

  it("keeps nothing when nobody else came", async () => {
    const { r, sec, did } = await play(() => v("in_call", [ME]));
    expect(r).toEqual({ kind: "failed", error: "nobody_joined", retry: false });
    expect(sec).toBeGreaterThan(899);
    expect(did).not.toContain("notice");
  });

  it("stays till a while after the planned end when it can't tell who's there", async () => {
    const { r, sec } = await play(() => v("in_call", null));
    expect(r).toMatchObject({ kind: "recorded", why: "alone" });
    expect(sec).toBeGreaterThan(45 * 60);
  });

  it("leaves when asked, at the end, when it runs too long, or when the page or the recorder is gone, keeping what it has", async () => {
    const on = () => v("in_call", [ME, "Asha"]);
    expect((await play(on, { stopAt: 100 })).r).toMatchObject({ kind: "recorded", why: "asked" });
    expect((await play((s) => (s < 300 ? on() : v("ended")))).r).toMatchObject({ kind: "recorded", why: "ended" });
    expect((await play(on)).r).toMatchObject({ kind: "recorded", why: "too long" });
    expect((await play(on, { recorderEndsAt: 200 })).r).toMatchObject({ kind: "recorded", why: "recorder" });
    expect((await play((s) => { if (s > 200) throw new Error("gone"); return on(); })).r).toMatchObject({ kind: "recorded", why: "page gone" });
    expect((await play(() => v("waiting"), { stopAt: 10 })).r).toEqual({ kind: "failed", error: "crash", retry: true });
  });
});
