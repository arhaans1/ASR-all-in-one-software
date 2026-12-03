import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { cleanTracking, type TrackingValues } from "./tracking";

/** Where a conversion's tracking is kept (see app.save_conversion_tracking, migration 0167). */
export type ConversionKind = "appointment" | "webinar_registration" | "order" | "subscription" | "trigger_link";

/**
 * Stores the visitor's tracking on a webinar registration, booking, order or subscription and gives
 * the contact the same write rules as forms (orders and subscriptions: once the payment is
 * confirmed). Trigger links: `id` is the link and `contactId` the contact from the signed link.
 * Trusted server step (withService).
 */
export async function saveConversionTracking(tx: UserTx, kind: ConversionKind, id: string, tracking: TrackingValues, contactId?: string | null) {
  const clean = cleanTracking(tracking);
  if (!Object.keys(clean).length) return;
  await tx.execute(sql`select app.save_conversion_tracking(${kind}, ${id}::uuid, ${JSON.stringify(clean)}::jsonb, ${contactId ?? null}::uuid)`);
}
