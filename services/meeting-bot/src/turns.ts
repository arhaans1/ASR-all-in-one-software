export type SpeakerTurn = { s: number; e: number; n: string };

/** Meet's captions come about this long after the words were said. */
const CAPTION_LAG = 1;
/** A person quiet for longer than this starts a new turn. */
const GAP = 2.5;
const MAX_TURNS = 20_000;

/**
 * Who spoke when, in seconds from the start of the recording. Fed with what the meeting page shows twice a second: a
 * person whose caption grew has just been speaking. While no captions come, the microphone marks on people's tiles are used.
 */
export class TurnTracker {
  private seen = new Map<string, string>();
  private open = new Map<string, SpeakerTurn>();
  private done: SpeakerTurn[] = [];
  private lastCaption = -Infinity;

  constructor(private readonly self: (name: string) => boolean) {}

  /** `at`: seconds into the recording. */
  look(at: number, captions: { key: string; name: string; text: string }[], speaking: string[]) {
    const now = new Set<string>();
    for (const c of captions) {
      const name = tidyName(c.name);
      const key = `${c.key}:${name}`;
      if (!name || this.self(name) || this.seen.get(key) === c.text) continue;
      const known = this.seen.has(key);
      this.seen.set(key, c.text);
      if (c.text.trim() || known) now.add(name);
    }
    if (now.size) this.lastCaption = at;
    for (const n of now) this.heard(n, at, CAPTION_LAG);
    if (at - this.lastCaption > 20) for (const n of speaking.map(tidyName)) if (n && !this.self(n)) this.heard(n, at, 0.5);
  }

  private heard(name: string, at: number, lag: number) {
    const e = round(Math.max(0, at - lag * 0.3));
    const t = this.open.get(name);
    if (t && at - lag - t.e < GAP) return void (t.e = Math.max(t.e, e));
    if (t) this.close(t);
    this.open.set(name, { s: round(Math.max(0, at - lag)), e, n: name });
  }

  private close(t: SpeakerTurn) {
    if (this.done.length < MAX_TURNS) this.done.push(t);
  }

  turns(): SpeakerTurn[] {
    return [...this.done, ...this.open.values()].sort((a, b) => a.s - b.s).slice(0, MAX_TURNS);
  }
}

const round = (n: number) => Math.round(n * 10) / 10;

/** A name as Meet shows it, without "(You)" and the like. A shared screen is its presenter. */
export const tidyName = (n: string) => n.replace(/(\s*\((you|host|meeting host|presenting|presentation)\b[^)]*\))+\s*$/i, "").replace(/['’]s (presentation|screen)\s*$/i, "").replace(/\s+/g, " ").trim().slice(0, 120);
