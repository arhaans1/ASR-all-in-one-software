import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";

/**
 * Whether the signed-in person is ASR support staff (app.is_support_staff()). Its own small module, not kb.ts: the
 * session helpers every page loads use it, and kb.ts brings the built-in help articles (~740 KB) and the doc converters
 * with it, which then ran on every cold start.
 */
export async function isSupportStaff(tx: UserTx): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`select app.is_support_staff() as ok`);
  return rows[0]?.ok === true;
}
