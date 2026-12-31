import { hostname } from "node:os";

/** The bot's settings (deploy/meeting-bot/.env.example). It never has a database login or R2's keys: only the shared secret. */
export type Settings = {
  api: string;
  secret: string;
  worker: string;
  capacity: number;
  dataDir: string;
  format: "webm" | "mp3";
  kbps: number;
  /** Longest recording. At 20 kbit/s, 150 minutes stay under the 25 MB Groq takes. */
  maxMinutes: number;
  /** How long to wait to be let in, and for somebody else to come, after the meeting's start. */
  waitMinutes: number;
  chatNotice: boolean;
  /** A signed-in Google session (Playwright storage state), or null to join as a guest. */
  googleState: string | null;
  /** That account's name as Meet shows it, when the bot can't read it by itself. */
  googleName: string | null;
  chromium: string | undefined;
};

export function readSettings(env: Record<string, string | undefined> = process.env): { settings: Settings; missing: null } | { settings: null; missing: string } {
  const secret = env.MEETING_BOT_SECRET?.trim() ?? "";
  const api = (env.ASR_API_URL?.trim() || "https://crm.asrmediapro.com").replace(/\/+$/, "");
  if (secret.length < 32) return { settings: null, missing: "MEETING_BOT_SECRET (at least 32 characters, the same as in Vercel)" };
  if (!/^https:\/\//.test(api) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(api)) return { settings: null, missing: "ASR_API_URL (an https address)" };
  const num = (v: string | undefined, or: number, min: number, max: number) => {
    const n = Number(v?.trim() || or);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : or;
  };
  return {
    missing: null,
    settings: {
      api,
      secret,
      worker: (env.MEETING_BOT_NAME?.trim() || hostname()).slice(0, 80),
      capacity: num(env.MEETING_BOT_CAPACITY, 4, 1, 20),
      dataDir: env.MEETING_BOT_DATA?.trim() || "/data",
      format: env.MEETING_BOT_FORMAT?.trim() === "mp3" ? "mp3" : "webm",
      kbps: num(env.MEETING_BOT_KBPS, 20, 12, 64),
      maxMinutes: num(env.MEETING_BOT_MAX_MINUTES, 150, 10, 480),
      waitMinutes: num(env.MEETING_BOT_WAIT_MINUTES, 15, 2, 60),
      chatNotice: env.MEETING_BOT_CHAT_NOTICE?.trim() !== "off",
      googleState: env.MEETING_BOT_GOOGLE_STATE?.trim() || null,
      googleName: env.MEETING_BOT_GOOGLE_NAME?.trim().slice(0, 120) || null,
      chromium: env.CHROMIUM_PATH?.trim() || undefined,
    },
  };
}
