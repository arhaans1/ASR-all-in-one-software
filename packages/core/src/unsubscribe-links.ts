/** Signed unsubscribe links for marketing email (/u/<token> page, one-click /api/unsubscribe/<token>). */
import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";

function unsubscribeKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("unsubscribe").digest();
}

export function unsubscribeToken(contactId: string) {
  return `${contactId}.${createHmac("sha256", unsubscribeKey()).update(contactId).digest("base64url").slice(0, 22)}`;
}

export function verifyUnsubscribeToken(token: string): string | null {
  const [id, sig] = token.split(".");
  if (!id || !sig || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const expected = unsubscribeToken(id).split(".")[1]!;
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id : null;
}

/** Public unsubscribe (withService), after checking the signed link. Returns the business name. */
export async function unsubscribe(tx: UserTx, token: string): Promise<string | null> {
  const id = verifyUnsubscribeToken(token);
  if (!id) return null;
  const [row] = await tx.execute<{ name: string | null }>(sql`select app.unsubscribe_contact(${id}) as name`);
  return row?.name ?? null;
}

/** The page link (asks once) and the one-click link (List-Unsubscribe-Post) for a contact. */
export function unsubscribeUrls(origin: string, contactId: string) {
  const token = unsubscribeToken(contactId);
  return { page: `${origin}/u/${token}`, oneClick: `${origin}/api/unsubscribe/${token}` };
}
