import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { toHinglish } from "@/lib/voice-typing/hinglish";
import { VOICE_LANGUAGES, type VoiceLanguage } from "@/lib/voice-typing/languages";
import { loadSilero, SILERO_CHUNK, speechOdds } from "@/lib/voice-typing/silero";
import { heardIn, writtenDown } from "@/lib/voice-typing/speech";
import manifest from "@/lib/voice-typing/voice-files.json";
import { roomTone, silence, sileroFile, sileroGz, speech, thumps } from "./fixtures/voice-typing/sounds";

// Voice typing writes nothing when nobody spoke (docs/COMM-HUB.md "Voice typing"), with the real speech detector and a
// recogniser that, like the Hindi pack, always has something to say.
const silero = loadSilero(sileroFile());
const MADE_UP: Record<VoiceLanguage, string> = { hinglish: "और यह एक बहुत ब", hindi: "और यह एक बहुत ही।", english: "And this is a very" };
const written = (sound: Float32Array, says: string) => writtenDown(speechOdds(silero, sound), sound, () => says);

const QUIET: [string, Float32Array][] = [
  ["silence", silence(3)],
  ["a very short tap", silence(0.02)],
  ["room tone", roomTone(3)],
  ["faint room tone", roomTone(3, 0.0005, 2)],
  ["loud noise", roomTone(3, 0.05, 3)],
  // TinyASR's own detector takes these for speech, and its Hindi pack writes "और यह एक बहुत ब" ("Aur yeh ek bahut ba").
  ["a far knock (11)", thumps(3, 0.003, 11)],
  ["a far knock (19)", thumps(3, 0.003, 19)],
  ["a far knock (21)", thumps(3, 0.003, 21)],
  ["a far knock (22)", thumps(3, 0.003, 22)],
];

describe("voice typing: nobody spoke", () => {
  it("tests with the detector the app downloads", () => {
    expect(createHash("sha256").update(sileroGz()).digest("hex")).toBe(manifest.files.vad.sha256);
    // The knocks do fool a detector asked for a single moment of speech.
    expect(Math.max(...speechOdds(silero, thumps(3, 0.003, 22)))).toBeGreaterThan(0.5);
  });

  for (const language of Object.keys(VOICE_LANGUAGES) as VoiceLanguage[])
    it.each(QUIET)(`writes nothing in ${language}: %s`, (_, sound) => {
      const decode = vi.fn(() => MADE_UP[language]);
      expect(writtenDown(speechOdds(silero, sound), sound, decode)).toBe("");
      expect(decode).not.toHaveBeenCalled();
    });
});

describe("voice typing: somebody spoke", () => {
  const said = "मेरा payment pending है, can you check?";

  it("writes it down, whole", () => {
    expect(written(speech(), said)).toBe(said);
    expect(toHinglish(written(speech(), said))).toBe("Mera payment pending hai, can you check?");
  });

  it("also from a quiet microphone", () => {
    expect(written(speech().map((v) => v * 0.01), said)).toBe(said);
  });

  it("gives the recogniser only the speech, with a little around it", () => {
    const words = speech();
    const sound = new Float32Array(words.length + 10 * 16_000);
    sound.set(roomTone(10, 0.001));
    sound.set(words, 5 * 16_000);
    const decode = vi.fn((_heard: Float32Array, _beam: number) => said);
    expect(writtenDown(speechOdds(silero, sound), sound, decode)).toBe(said);
    const heard = decode.mock.calls[0]![0].length / 16_000;
    expect(heard).toBeGreaterThan(words.length / 16_000);
    expect(heard).toBeLessThan(words.length / 16_000 + 1.5);
  });

  it("reads again, then the whole take, when nothing came out", () => {
    const sound = speech();
    const decode = vi.fn((_heard: Float32Array, _beam: number) => "");
    expect(writtenDown(speechOdds(silero, sound), sound, decode)).toBe("");
    expect(decode.mock.calls.map(([, beam]) => beam)).toEqual([1, 4, 1]);
    expect(decode.mock.calls[2]![0]).toBe(sound);
  });
});

/** Odds as the detector gives them: `[how many, odds]`, and sound of one loudness under them. */
const odds = (...runs: [number, number][]) => runs.flatMap(([n, p]) => Array<number>(n).fill(p));
const sounding = (o: number[], level = 0.05) => new Float32Array(o.length * SILERO_CHUNK).fill(level);
const says = (o: number[], text: string, level?: number) => writtenDown(o, sounding(o, level), () => text);

describe("voice typing: is it speech?", () => {
  it("needs about 0.3 s of it, mostly beyond doubt", () => {
    expect(says(odds([20, 0.02], [8, 0.98], [20, 0.02]), "हाँ.")).toBe("");
    expect(says(odds([20, 0.02], [9, 0.98], [20, 0.02]), "हाँ.")).toBe("हाँ.");
    expect(says(odds([20, 0.02], [40, 0.7], [20, 0.02]), "हाँ.")).toBe("");
    // A cough: long, and a third of it sure.
    expect(says(odds([5, 0.1], [22, 0.6], [10, 0.95], [5, 0.1]), "अच्छा.")).toBe("");
  });

  it("needs a word or two to be louder than a quiet room, and a sentence less so", () => {
    expect(says(odds([20, 0.98], [20, 0.02]), "Yes.", 0.001)).toBe("");
    expect(says(odds([20, 0.98], [20, 0.02]), "Yes.", 0.003)).toBe("Yes.");
    expect(says(odds([100, 0.98], [20, 0.02]), "Please call me.", 0.0005)).toBe("Please call me.");
    expect(says(odds([100, 0.98], [20, 0.02]), "Please call me.", 0.0001)).toBe("");
  });

  it("leaves out a blip far from the speech, and keeps one next to it", () => {
    const far = odds([40, 0.98], [60, 0.02], [2, 0.6], [60, 0.02]);
    expect(heardIn(far, sounding(far)).parts).toEqual([[0, 59 * SILERO_CHUNK]]);
    const next = odds([40, 0.98], [8, 0.02], [2, 0.6], [60, 0.02]);
    expect(heardIn(next, sounding(next))).toMatchObject({ parts: [[0, 69 * SILERO_CHUNK]], voiced: 42 * 0.032 });
  });
});

describe("voice typing: made-up words in very little speech", () => {
  const little = odds([10, 0.02], [18, 0.98], [10, 0.02]); // 0.58 s
  it.each(["और यह एक बहुत ब", "और यह एक बहुत ही।", "अब यह एक बहुत बड़ा", "और फिर आपको बता", "हाँ जी ब", "ok ok ok"])("drops %s", (text) => {
    expect(says(little, text)).toBe("");
  });
  it.each(["हाँ.", "ठीक है.", "Yes...", "Okay done.", "जी हाँ", "5 बजे.", "haan theek hai"])("keeps %s", (text) => {
    expect(says(little, text)).toBe(text);
  });
  it("believes the same words when there was time to say them", () => {
    expect(says(odds([60, 0.98], [10, 0.02]), "और यह एक बहुत ही अच्छा दिन है।")).toBe("और यह एक बहुत ही अच्छा दिन है।");
    expect(says(odds([60, 0.98], [10, 0.02]), "और यह एक बहुत ही")).toBe("और यह एक बहुत ही");
  });
});

it("refuses a detector file it can't read", () => {
  expect(() => loadSilero(new Uint8Array([1, 2, 3]))).toThrow("silero_vad.onnx");
});
