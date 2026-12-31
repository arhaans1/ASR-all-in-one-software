import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { recordArgs } from "../src/audio";
import { readSettings } from "../src/settings";
import { tidyName, TurnTracker } from "../src/turns";

describe("who spoke when", () => {
  it("makes turns from captions that grow, a little before they show", () => {
    const t = new TurnTracker((n) => n === "ASR Notetaker");
    for (let at = 10; at <= 14; at += 0.5) t.look(at, [{ key: "1", name: "Asha", text: `w${at}` }], []);
    t.look(14.5, [{ key: "1", name: "Asha", text: "w14" }], []); // Nothing new.
    t.look(15, [{ key: "1", name: "Asha", text: "w14" }, { key: "2", name: "Ravi (Host)", text: "hi" }], []);
    t.look(30, [{ key: "3", name: "Asha", text: "back" }, { key: "4", name: "ASR Notetaker", text: "x" }], []);
    expect(t.turns()).toEqual([{ s: 9, e: 13.7, n: "Asha" }, { s: 14, e: 14.7, n: "Ravi" }, { s: 29, e: 29.7, n: "Asha" }]);
  });

  it("goes by the microphone marks only while there are no captions", () => {
    const t = new TurnTracker((n) => n === "Bot");
    t.look(1, [{ key: "1", name: "Asha", text: "a" }], ["Ravi"]);
    expect(t.turns().map((x) => x.n)).toEqual(["Asha"]);
    t.look(40, [], ["Ravi", "Bot"]);
    expect(t.turns().map((x) => x.n)).toEqual(["Asha", "Ravi"]);
  });

  it("tidies names", () => {
    expect(tidyName(" Asha  Rao (You) ")).toBe("Asha Rao");
    expect(tidyName("Ravi (Sales)")).toBe("Ravi (Sales)");
    expect(tidyName("Ravi (Sales) (Presenting, annotating)")).toBe("Ravi (Sales)");
    expect(tidyName("Ravi (Sales)'s presentation")).toBe("Ravi (Sales)");
  });
});

describe("settings", () => {
  const secret = "s".repeat(32);
  it("says what's missing, and never takes a plain http address", () => {
    expect(readSettings({}).missing).toMatch(/MEETING_BOT_SECRET/);
    expect(readSettings({ MEETING_BOT_SECRET: "short" }).missing).toMatch(/32 characters/);
    expect(readSettings({ MEETING_BOT_SECRET: secret, ASR_API_URL: "http://crm.example.com" }).missing).toMatch(/https/);
    expect(readSettings({ MEETING_BOT_SECRET: secret, MEETING_BOT_CAPACITY: "900" }).settings).toMatchObject({ api: "https://crm.asrmediapro.com", capacity: 20, format: "webm", kbps: 20, googleState: null });
  });
  it("keeps the longest recording under Groq's 25 MB", () => {
    const { settings: s } = readSettings({ MEETING_BOT_SECRET: secret });
    expect((s!.kbps * 1000 * s!.maxMinutes * 60) / 8).toBeLessThan(24 * 1024 * 1024);
    expect(recordArgs("x", "/a.webm", "webm", 20).join(" ")).toContain("-i x.monitor -ac 1 -ar 48000 -c:a libopus -b:a 20k");
    expect(recordArgs("x", "/a.mp3", "mp3", 24).join(" ")).toContain("libmp3lame");
  });
  it("ships the Chromium that fits its Playwright", () => {
    const at = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    const { dependencies } = JSON.parse(at("package.json")) as { dependencies: Record<string, string> };
    expect(at("Dockerfile")).toContain(`playwright:v${dependencies["playwright-core"]}-`);
  });
});
