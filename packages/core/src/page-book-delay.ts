import { funnelSteps, funnels, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { UserFacingError } from "./errors";
import { watchDelayMinutes } from "./funnel-settings";

/**
 * The "Book your call" delay of a funnel's watch page has one stored value: the funnel's `bookAfterMinutes`
 * (docs/FUNNELS.md "Paid VSL call booking"). It's edited on the watch page's video section in the page editor, which reads
 * and writes the funnel's value, and through MCP get/update_paid_vsl_funnel (`book_after_minutes`). A watch section's own
 * `unlockMinutes` only counts on a page outside a funnel; on a funnel's watch page it's cleared when the page is saved.
 */

/** The funnel's stored delay, read as app.vsl_watch_page reads it. Null: not set (the page's own number counts). */
export function storedBookDelay(settings: unknown): number | null {
  const v = settings && typeof settings === "object" ? (settings as Record<string, unknown>).bookAfterMinutes : undefined;
  const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : "";
  return /^[0-9]{1,4}(\.[0-9]{1,20})?$/.test(s) ? Number(s) : null;
}

export type WatchPageBookDelay = { funnelId: string; funnelName: string; minutes: number };

/** The funnel whose delay this page's watch section uses (the page is one of its steps), or null. Read through RLS. */
export async function watchPageBookDelay(tx: UserTx, subAccountId: string, pageId: string): Promise<WatchPageBookDelay | null> {
  const [r] = await tx
    .select({ funnelId: funnels.id, funnelName: funnels.name, settings: funnels.settings })
    .from(funnelSteps)
    .innerJoin(funnels, eq(funnels.id, funnelSteps.funnelId))
    .where(and(eq(funnelSteps.subAccountId, subAccountId), eq(funnelSteps.pageId, pageId)))
    .limit(1);
  const minutes = r ? storedBookDelay(r.settings) : null;
  return r && minutes !== null ? { funnelId: r.funnelId, funnelName: r.funnelName, minutes } : null;
}

/** Sets the funnel's delay (minutes, 0 to 600; "1:30" works too). Applies to its live watch page straight away. */
export async function setFunnelBookDelay(tx: UserTx, subAccountId: string, funnelId: string, raw: unknown): Promise<number> {
  const parsed = watchDelayMinutes.safeParse(raw);
  if (!parsed.success) throw new UserFacingError("Book button delay: use minutes (10 or 0.5) or m:ss (1:30), up to 600 minutes.");
  const minutes = parsed.data;
  const rows = await tx
    .update(funnels)
    .set({ settings: sql`coalesce(${funnels.settings}, '{}'::jsonb) || jsonb_build_object('bookAfterMinutes', ${minutes}::numeric)` })
    .where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, funnelId)))
    .returning({ id: funnels.id });
  if (rows.length === 0) throw new UserFacingError("That funnel no longer exists, or you can't change it.");
  return minutes;
}
