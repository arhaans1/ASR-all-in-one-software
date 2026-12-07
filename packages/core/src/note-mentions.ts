import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { listHostCandidates } from "./calendars";

/**
 * @mentions in internal notes (docs/CONVERSATIONS.md "Mention a teammate in a note"), like GoHighLevel's internal
 * comments: writing "@Asha Rao" in a note alerts Asha in the app (and by email, from the every-minute tick).
 */

export const NOTE_MENTIONS_MAX = 20;

/** The team members a note names as "@Full name" (any case; the longest name wins when one name starts another). */
export function mentionedTeam(body: string, team: { userId: string; name: string }[]): string[] {
  const text = body.toLowerCase();
  const found = new Set<string>();
  const taken: [number, number][] = [];
  for (const m of [...team].filter((t) => t.name.trim()).sort((a, b) => b.name.length - a.name.length)) {
    const needle = `@${m.name.trim().toLowerCase()}`;
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
      const end = at + needle.length;
      // A whole name: followed by the end, a space or punctuation (not "@Asha" inside "@Ashalata").
      if (end < text.length && /[\p{L}\p{N}_]/u.test(text[end]!)) continue;
      if (taken.some(([s, e]) => at < e && end > s)) continue;
      taken.push([at, end]);
      found.add(m.userId);
      break;
    }
    if (found.size >= NOTE_MENTIONS_MAX) break;
  }
  return [...found];
}

/**
 * After a note is saved: alerts the people it mentions who can open this account's conversations (not the writer).
 * `app.notify_note_mentions` checks the note is the signed-in person's own, new, and not announced already.
 */
export async function notifyNoteMentions(tx: UserTx, subAccountId: string, messageId: string, body: string): Promise<number> {
  if (!body.includes("@")) return 0;
  const ids = mentionedTeam(body, await listHostCandidates(tx, subAccountId));
  if (!ids.length) return 0;
  const rows = await tx.execute<{ n: number }>(sql`select app.notify_note_mentions(${messageId}::uuid, ${`{${ids.join(",")}}`}::uuid[]) as n`);
  return Number(rows[0]?.n ?? 0);
}
