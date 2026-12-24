import type { UserTx } from "@asr/db";
import type { sql } from "drizzle-orm";
import { hasPgCode, UserFacingError } from "./errors";

/** Calling the hub's call functions (app.comm_*), with their refusals as messages people can read. */

/** The database's own checks as messages people see (42501 not allowed, 22023 bad input). */
export function friendly(error: unknown): never {
  if (hasPgCode(error, "42501") || hasPgCode(error, "22023")) {
    const raw = pgMessage(error);
    const text = hasPgCode(error, "42501") && (!raw || raw === "not allowed") ? "You can't do that here." : raw || "That didn't work.";
    throw new UserFacingError(sentence(text));
  }
  throw error;
}
export function pgMessage(error: unknown): string {
  const e = error as { message?: string; cause?: { message?: string } };
  return String(e.cause?.message ?? e.message ?? "").replace(/^.*?:\s*/, "").trim();
}
export function pgHint(error: unknown): string | undefined {
  const e = error as { hint?: string; cause?: { hint?: string } };
  return e.cause?.hint ?? e.hint;
}
export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? "" : ".");

export async function call<T>(tx: UserTx, query: ReturnType<typeof sql>): Promise<T> {
  try {
    const rows = await tx.execute<{ v: T }>(query);
    return rows[0]!.v;
  } catch (error) {
    friendly(error);
  }
}
