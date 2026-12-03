import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";

/**
 * Two-step sign-in (docs/ARCHITECTURE.md "Two-step sign-in"). People who added an authenticator app
 * must confirm a code after their password (or link, or Google) before they can use the app.
 */

/** Has the signed-in person a verified second factor? Read from Supabase Auth's own table. */
export async function mfaRequired(tx: UserTx): Promise<boolean> {
  const [row] = await tx.execute<{ required: boolean }>(sql`select app.mfa_required() as required`);
  return row?.required === true;
}

/** A six-digit authenticator code, spaces and dashes removed; null when it isn't one. */
export function cleanTotpCode(raw: string): string | null {
  const code = raw.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(code) ? code : null;
}
