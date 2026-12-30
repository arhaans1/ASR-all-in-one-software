import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { insertSpoken } from "@/lib/voice-typing/insert-text";
import { toHinglish } from "@/lib/voice-typing/hinglish";
import { savedVoiceLanguage, saveVoiceLanguage } from "@/lib/voice-typing/languages";
import { VOICE_TOO_OLD, voiceFilesBase, voiceTypingProblem } from "@/lib/voice-typing/support";
import manifest from "@/lib/voice-typing/voice-files.json";
import { takeTime, VOICE_IDLE, VOICE_TAKE_MAX_MS, voiceReducer, type VoiceEvent, type VoiceState } from "@/lib/voice-typing/voice-state";
// @ts-expect-error a build script without types
import { bucketFromEnv, copyToBucket } from "../scripts/voice-files.mjs";

const run = (events: VoiceEvent[], from: VoiceState = VOICE_IDLE) => events.reduce(voiceReducer, from);

describe("voice typing: one take", () => {
  it("goes from the tap to the words", () => {
    let s = run([{ type: "tap", take: 1 }]);
    expect(s).toMatchObject({ phase: "asking", take: 1 });
    s = run([{ type: "granted", take: 1 }, { type: "tick", take: 1, ms: 1200 }], s);
    expect(s).toMatchObject({ phase: "recording", ms: 1200 });
    s = run([{ type: "stop", take: 1 }, { type: "written", take: 1, part: 0.5 }], s);
    expect(s).toMatchObject({ phase: "writing", written: 0.5 });
    expect(run([{ type: "done", take: 1 }], s)).toEqual({ ...VOICE_IDLE, take: 1 });
  });

  it("shows the first download while recording and after it", () => {
    let s = run([{ type: "tap", take: 1 }, { type: "granted", take: 1 }, { type: "download", take: 1, part: 0.4 }]);
    expect(s).toMatchObject({ phase: "recording", download: 0.4 });
    s = run([{ type: "stop", take: 1 }, { type: "download", take: 1, part: 0.9 }], s);
    expect(s).toMatchObject({ phase: "writing", download: 0.9 });
    expect(run([{ type: "download", take: 1, part: null }], s).download).toBeNull();
  });

  it("Cancel at any step goes back, and what comes later changes nothing", () => {
    const steps: VoiceEvent[] = [{ type: "tap", take: 1 }, { type: "granted", take: 1 }, { type: "stop", take: 1 }];
    for (let n = 1; n <= steps.length; n++) {
      const s = run([...steps.slice(0, n), { type: "cancel" }]);
      expect(s).toEqual({ ...VOICE_IDLE, take: 1 });
      expect(run([{ type: "granted", take: 1 }, { type: "tick", take: 1, ms: 900 }, { type: "failed", take: 1, error: "late" }, { type: "done", take: 1 }], s)).toBe(s);
    }
  });

  it("ignores an earlier take's answers", () => {
    const s = run([{ type: "tap", take: 1 }, { type: "cancel" }, { type: "tap", take: 2 }]);
    expect(run([{ type: "granted", take: 1 }, { type: "failed", take: 1, error: "old" }], s)).toBe(s);
  });

  it("keeps a problem until the next tap, or until it's put away", () => {
    const s = run([{ type: "tap", take: 1 }, { type: "failed", take: 1, error: "Microphone access is blocked." }]);
    expect(s).toMatchObject({ phase: "idle", error: "Microphone access is blocked." });
    expect(run([{ type: "tap", take: 2 }], s)).toMatchObject({ phase: "asking", error: null });
    expect(run([{ type: "cancel" }], s).error).toBeNull();
  });

  it("a second tap, or steps out of order, do nothing", () => {
    const asking = run([{ type: "tap", take: 1 }]);
    expect(run([{ type: "tap", take: 2 }, { type: "stop", take: 1 }, { type: "tick", take: 1, ms: 5 }, { type: "done", take: 1 }], asking)).toBe(asking);
  });

  it("stays under two minutes", () => {
    expect(VOICE_TAKE_MAX_MS).toBeLessThan(120_000);
    const s = run([{ type: "tap", take: 1 }, { type: "granted", take: 1 }, { type: "tick", take: 1, ms: 500_000 }]);
    expect(takeTime(s.ms)).toBe("1:59");
    expect(takeTime(7_900)).toBe("0:07");
  });
});

describe("voice typing: putting the words in", () => {
  const at = (marked: string, spoken: string, max = 5000) => {
    const start = marked.indexOf("|");
    const end = marked.lastIndexOf("|");
    const value = marked.replaceAll("|", "");
    const r = insertSpoken(value, start, end > start ? end - 1 : start, spoken, max);
    return r.value.slice(0, r.caret) + "|" + r.value.slice(r.caret);
  };
  it("goes in at the cursor with the spaces it needs", () => {
    expect(at("|", " Kal milte hain. ")).toBe("Kal milte hain.|");
    expect(at("Hi Rahul,|", "kal ka plan?")).toBe("Hi Rahul, kal ka plan?|");
    expect(at("Hi | thanks", "Rahul")).toBe("Hi Rahul| thanks");
    expect(at("Hi|thanks", "Rahul")).toBe("Hi Rahul| thanks");
    expect(at("(|)", "aaj")).toBe("(aaj|)");
    expect(at("Line one\n|", "line two")).toBe("Line one\nline two|");
    expect(at("Send it|.", "today")).toBe("Send it today|.");
  });
  it("replaces the selection", () => expect(at("Meet |tomorrow| at 5", "on Monday")).toBe("Meet on Monday| at 5"));
  it("stays next to formatting markers", () => {
    expect(insertSpoken("*" + "*", 1, 1, "kal aana", 100).value).toBe("*kal aana*");
    expect(insertSpoken("hi ____ ok", 5, 5, "kal", 100).value).toBe("hi __kal__ ok");
    expect(insertSpoken("*hi* *you*", 5, 5, "kal", 100).value).toBe("*hi* kal *you*");
    expect(insertSpoken("*hi*", 4, 4, "kal", 100).value).toBe("*hi* kal");
  });
  it("changes nothing without words", () => expect(insertSpoken("abc", 1, 1, "  ", 10)).toEqual({ value: "abc", caret: 1, cut: false }));
  it("keeps to the message's limit, at a word", () => {
    expect(insertSpoken("12345", 5, 5, "one two three", 13)).toEqual({ value: "12345 one two", caret: 13, cut: true });
    expect(insertSpoken("12345", 5, 5, "one two three", 12)).toEqual({ value: "12345 one", caret: 9, cut: true });
    expect(insertSpoken("12345", 5, 5, "one", 5)).toEqual({ value: "12345", caret: 5, cut: true });
  });
});

describe("voice typing: Hinglish in Roman letters", () => {
  // Left: what TinyASR's Hindi model wrote for these sentences.
  it.each([
    ["कल का meeting 5 बजे है, please सब लोग join करना.", "Kal ka meeting 5 baje hai, please sab log join karna."],
    ["मेरा payment pending है can you check?", "Mera payment pending hai can you check?"],
    ["क्लाइंट को प्रपोज़ल भेज दो और फॉलोअप कर लेना.", "Client ko proposal bhej do aur follow-up kar lena."],
    ["Landing page पर form काम नहीं कर रहा है, please fix it.", "Landing page par form kaam nahi kar raha hai, please fix it."],
    ["मुझे invoice email कर दीजिए, thank you.", "Mujhe invoice email kar dijiye, thank you."],
    ["सर, webinar की recording कब मिलेगी?", "Sir, webinar ki recording kab milegi?"],
    ["ठीक है, मैं टमोरो मॉर्निंग कॉल करता हूँ.", "Theek hai, main tomorrow morning call karta hoon."],
    ["आज टीम के साथ discussion हुआ, next week launch करेंगे.", "Aaj team ke saath discussion hua, next week launch karenge."],
    ["WhatsApp पर मैसेज नहीं आ रहा, एक बार चेक कर लो.", "WhatsApp par message nahi aa raha, ek baar check kar lo."],
    ["आप कैसे हैं, कल हम बाज़ार जाएंगे और सब्जी खरीदेंगे.", "Aap kaise hain, kal hum bazaar jayenge aur sabji kharidenge."],
  ])("%s", (said, written) => expect(toHinglish(said)).toBe(written));

  it("by rule, for words on no list", () =>
    expect(toHinglish("समझना बताइए लड़की दुकान तैयार पढ़ाई सोमवार विचार विज्ञान दूध संपर्क अंदर मिलते रखना बच्चा")).toBe(
      "Samajhna bataiye ladki dukan taiyar padhai somwar vichar vigyan doodh sampark andar milte rakhna baccha",
    ));
  it("leaves English alone, and turns Hindi digits and full stops", () => {
    expect(toHinglish("Can you check my payment? It's pending.")).toBe("Can you check my payment? It's pending.");
    expect(toHinglish("५ बजे। ठीक है।")).toBe("5 baje. Theek hai.");
  });
  it("never leaves Devanagari behind", () => expect(toHinglish("ऋषि क्षत्रिय अः ॐ श्रीमान् त्र्यंबक ड़ ँ ऽ")).not.toMatch(/[ऀ-ॿ]/));
});

describe("voice typing: what the browser can do", () => {
  const good = () => {
    const f = function () {};
    return { isSecureContext: true, DecompressionStream: f, Worker: f, MediaRecorder: f, OfflineAudioContext: f, navigator: { mediaDevices: { getUserMedia: f } } };
  };
  const problem = (over = {}) => voiceTypingProblem({ ...good(), ...over } as never);
  it("runs here, and says why not elsewhere", () => {
    expect(problem()).toBeNull();
    expect(problem({ isSecureContext: false })).toMatch(/https/);
    for (const gone of ["DecompressionStream", "MediaRecorder", "Worker", "OfflineAudioContext"]) expect(problem({ [gone]: undefined }), gone).toBe(VOICE_TOO_OLD);
    const no = vi.spyOn(WebAssembly, "validate").mockReturnValue(false);
    expect(problem()).toBe(VOICE_TOO_OLD);
    no.mockRestore();
  });

  it("remembers each person's language on this device", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    expect(savedVoiceLanguage("a")).toBe("hinglish");
    saveVoiceLanguage("a", "hindi");
    expect(savedVoiceLanguage("a")).toBe("hindi");
    expect(savedVoiceLanguage("b")).toBe("hinglish");
    kept.set("asr-voice-language:b", "toString");
    expect(savedVoiceLanguage("b")).toBe("hinglish");
    vi.unstubAllGlobals();
    expect(savedVoiceLanguage("a")).toBe("hinglish");
  });
});

describe("voice typing's files", () => {
  it("have an address that names their version", () => {
    expect(manifest.folder).toContain(manifest.commit.slice(0, 12));
    expect(voiceFilesBase("https://files.example.com", "https://crm.example.com")).toBe(`https://files.example.com/${manifest.folder}`);
    expect(voiceFilesBase("", "https://crm.example.com")).toBe(`https://crm.example.com/_asr/${manifest.folder}`);
  });
  it("come with their licence", () => {
    const notices = readFileSync(new URL("../public/third-party-notices.txt", import.meta.url), "utf8");
    expect(notices).toContain(manifest.commit);
    expect(notices).toContain("Apache License");
    expect(manifest.files.license.file).toBe("LICENSE");
  });

  const data = new TextEncoder().encode("model");
  const small = { ...manifest, files: { hindi: { source: "models/m.gz", file: "m.gz", type: "application/octet-stream", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") } } };
  const env = { R2_ENDPOINT: "https://r2.test", R2_ACCESS_KEY_ID: "k", R2_SECRET_ACCESS_KEY: "s", R2_PUBLIC_BUCKET: "pub", NEXT_PUBLIC_R2_PUBLIC_URL: "https://files.test" };
  const signer = { sign: async (url: string, init: { headers?: Record<string, string> }) => ({ url, headers: init.headers ?? {} }) };
  const web = (stored: Map<string, RequestInit>, source: Uint8Array<ArrayBuffer> = data) => async (url: string, init: RequestInit = {}) => {
    if (url.startsWith("https://raw.githubusercontent.com/")) return new Response(source);
    if (init.method === "PUT") return stored.set(url, init), new Response(null);
    return stored.has(url) ? new Response(null, { headers: { "content-length": String(data.length) } }) : new Response(null, { status: 404 });
  };
  it("are copied to the public bucket once, cached for good", async () => {
    const stored = new Map<string, RequestInit>();
    expect(await copyToBucket(small, bucketFromEnv(env), web(stored), signer)).toEqual(["m.gz"]);
    expect(stored.get(`https://r2.test/pub/${manifest.folder}/m.gz`)!.headers).toEqual({ "content-type": "application/octet-stream", "cache-control": "public, max-age=31536000, immutable" });
    expect(await copyToBucket(small, bucketFromEnv(env), web(stored), signer)).toEqual([]);
  });
  it("aren't stored when they aren't the ones we expect", async () => {
    const stored = new Map<string, RequestInit>();
    await expect(copyToBucket(small, bucketFromEnv(env), web(stored, new TextEncoder().encode("other")), signer)).rejects.toThrow("not the file we expect");
    expect(stored.size).toBe(0);
  });
  it("stay put without every R2 setting", () => {
    for (const k of Object.keys(env)) expect(bucketFromEnv({ ...env, [k]: undefined }), k).toBeNull();
  });
});
