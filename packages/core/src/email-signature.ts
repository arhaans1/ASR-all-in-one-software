import { profiles, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { UserFacingError } from "./errors";

/** Longest email signature (also a database check). docs/CONVERSATIONS.md "Email signature". */
export const EMAIL_SIGNATURE_MAX = 1000;

/** The signed-in person's email signature, or null. */
export async function getEmailSignature(tx: UserTx): Promise<string | null> {
  const [row] = await tx.select({ signature: profiles.emailSignature }).from(profiles).where(eq(profiles.id, sql`(select auth.uid())`));
  return row?.signature?.trim() || null;
}

/** Saves the signed-in person's email signature (empty clears it). Only their own row (profiles_update). */
export async function saveEmailSignature(tx: UserTx, signature: string): Promise<string | null> {
  const value = signature.replace(/\r\n?/g, "\n").trim();
  if (value.length > EMAIL_SIGNATURE_MAX) throw new UserFacingError(`Keep the signature to ${EMAIL_SIGNATURE_MAX} characters.`);
  const rows = await tx
    .update(profiles)
    .set({ emailSignature: value || null })
    .where(eq(profiles.id, sql`(select auth.uid())`))
    .returning({ id: profiles.id });
  if (!rows.length) throw new UserFacingError("Couldn't save your signature. Sign in again and retry.");
  return value || null;
}

/** The message with the signature under it, after a blank line. */
export function withSignature(body: string, signature: string | null): string {
  const sig = signature?.trim();
  if (!sig) return body;
  return body.trim() ? `${body.trimEnd()}\n\n${sig}` : sig;
}
