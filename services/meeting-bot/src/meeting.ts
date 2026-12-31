import type { MeetView } from "./meet-page";
import { tidyName, TurnTracker, type SpeakerTurn } from "./turns";
import type { Job } from "./api";

/** The meeting's page and its recorder, as the steps below need them (browser.ts; tests use made-up ones). */
export type Call = {
  look: () => Promise<MeetView>;
  stepIn: () => Promise<void>;
  captions: () => Promise<void>;
  notice: () => Promise<void>;
  startRecording: () => Promise<void>;
  recorderEnded: () => boolean;
  /** Names of its own tile besides the job's: its Google account's. Empty and `signedIn`: not known. */
  own: () => { names: string[]; signedIn: boolean };
  /** It has a Google sign-in, but the page took it for a guest. */
  signInEnded: () => boolean;
  /** What the page shows, after joining didn't work. */
  see: () => Promise<Seen>;
  /** Keeps what's known so far on disk, for a crash. */
  save: (known: Known) => Promise<void>;
};
export type Seen = { text: string; shot: string | null };
export type Known = { startedAt: string; participants: string[]; turns: SpeakerTurn[] };
export type Outcome = { kind: "recorded"; known: Known; why: string } | { kind: "failed"; error: string; retry: boolean };

export type Rules = { waitMinutes: number; maxMinutes: number; aloneSeconds: number; lookEveryMs: number };
export type Clock = { now: () => number; sleep: (ms: number) => Promise<unknown> };
export const realClock: Clock = { now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

const REFUSED: Partial<Record<MeetView["phase"], { error: string; retry: boolean }>> = {
  denied: { error: "denied", retry: false },
  blocked: { error: "google_blocked", retry: false },
  removed: { error: "denied", retry: false },
  no_answer: { error: "not_admitted", retry: false },
  not_found: { error: "meeting_not_found", retry: false },
  sign_in: { error: "sign_in_required", retry: false },
  ended: { error: "nobody_joined", retry: false },
};

/** Names the notetaker's Google account goes by, besides the one it's read or set to have. */
const USUAL_NAMES = ["ASR Notetaker", "ASR Team Operations"];

/** One meeting from its door to its end: joins, records while others are there, and says how it went. */
export async function attend(job: Pick<Job, "botName" | "startsAt" | "endsAt">, call: Call, rules: Rules, o: { stopping: () => boolean; onRecording: () => void; clock?: Clock }): Promise<Outcome> {
  const clock = o.clock ?? realClock;
  const starts = Math.max(clock.now(), Date.parse(job.startsAt));
  const patience = starts + rules.waitMinutes * 60_000;

  // At the door.
  const opened = clock.now();
  // The page moves between addresses while it opens: a look that fails then is no answer.
  const lookIn = () => call.look().catch((): MeetView => ({ phase: "loading", people: null, nameless: 0, own: [], captions: [], captionsOn: false, guest: false, speaking: [] }));
  let view = await lookIn();
  while (view.phase !== "in_call") {
    if (o.stopping()) return { kind: "failed", error: "crash", retry: true };
    const no = REFUSED[view.phase];
    if (no) return { kind: "failed", ...no, ...(call.signInEnded() && (no.error === "google_blocked" || no.error === "sign_in_required") ? { error: "google_signed_out" } : {}) };
    if (clock.now() > patience) return { kind: "failed", error: "not_admitted", retry: false };
    if (view.phase === "loading" && clock.now() - opened > 120_000) return { kind: "failed", error: "crash", retry: true };
    if (view.phase !== "waiting") await call.stepIn();
    await clock.sleep(1_000);
    view = await lookIn();
  }

  // Inside.
  await call.startRecording();
  o.onRecording();
  const began = clock.now();
  const startedAt = new Date(began).toISOString();
  const own = call.own();
  const names = new Set([job.botName, "You", ...USUAL_NAMES, ...own.names].map((n) => tidyName(n).toLowerCase()));
  const self = (n: string) => names.has(n.toLowerCase());
  const tracker = new TurnTracker(self);
  const people = new Set<string>();
  const known = (): Known => {
    // Its own name may only have been learned on the way.
    const turns = tracker.turns().filter((t) => !self(t.n));
    return { startedAt, participants: [...new Set([...people, ...turns.map((t) => t.n)])].filter((n) => !self(n)).slice(0, 200), turns };
  };
  let met = false;
  let aloneSince: number | null = null;
  let saved = began;
  let captionsTried = -Infinity;
  let noticed = false;
  let misses = 0;
  const end = (why: string): Outcome => (met ? { kind: "recorded", known: known(), why } : { kind: "failed", error: "nobody_joined", retry: false });

  for (;;) {
    const now = clock.now();
    if (o.stopping()) return met ? end("asked") : { kind: "failed", error: "crash", retry: true };
    if (call.recorderEnded()) return known().turns.length || met ? { kind: "recorded", known: known(), why: "recorder" } : { kind: "failed", error: "crash", retry: true };
    if (now - began > rules.maxMinutes * 60_000) return end("too long");
    try {
      view = await call.look();
      misses = 0;
    } catch {
      // The page is reloading, or gone: what was recorded is kept.
      if (++misses > 20) return met ? end("page gone") : { kind: "failed", error: "crash", retry: true };
      await clock.sleep(rules.lookEveryMs);
      continue;
    }
    if (view.phase === "ended" || view.phase === "removed" || REFUSED[view.phase]) return end(view.phase);

    for (const n of view.own) names.add(tidyName(n).toLowerCase());
    tracker.look((now - began) / 1000, view.captions, view.speaking);
    const others = view.people?.map(tidyName).filter((n) => n && !self(n)) ?? null;
    others?.forEach((n) => people.size < 200 && people.add(n));
    // Signed in with a name we don't know: one of them is the bot.
    const unknown = own.signedIn && !own.names.length && view.people?.length === others?.length;
    const seen = others !== null && others.length > (unknown ? 1 : 0);
    // Somebody whose name we can't read may well be company.
    const company = others === null || (!seen && view.nameless > 0) ? null : seen;
    if (company || tracker.turns().length) met = true;
    // Tiles we can't read count as company while the meeting is planned to last, and a while after.
    if (company === null && now > Date.parse(job.startsAt)) met = true;
    const alone = company === false || (company === null && now > Date.parse(job.endsAt) + rules.waitMinutes * 60_000);
    aloneSince = alone ? (aloneSince ?? now) : null;
    if (aloneSince !== null && met && now - aloneSince > rules.aloneSeconds * 1000) return end("alone");
    if (!met && now > patience) return end("nobody came");

    if (!view.captionsOn && now - captionsTried > 15_000) {
      captionsTried = now;
      await call.captions().catch(() => undefined);
    }
    if (met && !noticed) {
      noticed = true;
      await call.notice().catch(() => undefined);
    }
    if (now - saved > 15_000) {
      saved = now;
      await call.save(known()).catch(() => undefined);
    }
    await clock.sleep(rules.lookEveryMs);
  }
}
