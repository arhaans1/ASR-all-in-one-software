import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";

// Its own module: sheet comments use it too, and doc-comments.ts loads the doc converters (marked, sanitize-html,
// turndown), which the Library would otherwise load with the sheets' actions (docs/ARCHITECTURE.md "Heavy modules stay
// out of the shell").

/** The people who can be @mentioned on a doc: everyone who works in the account (and the agency) and can open its docs. */
export async function docMentionCandidates(tx: UserTx, subAccountId: string): Promise<{ userId: string; name: string }[]> {
  const rows = await tx.execute<{ user_id: string; name: string }>(sql`select user_id, name from app.doc_mention_candidates(${subAccountId}::uuid)`);
  return rows.map((r) => ({ userId: r.user_id, name: r.name })).sort((a, b) => a.name.localeCompare(b.name));
}
