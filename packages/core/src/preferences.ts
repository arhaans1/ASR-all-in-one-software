/** A person's own settings (RLS: only their row). */
import { userPreferences, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { dashboardLayout } from "./dashboard";

export const preferencesPatch = z
  .object({
    dealCard: z.array(z.string().max(80)).max(20).optional(),
    theme: z.enum(["light", "dark", "system"]).optional(),
    /** The Dashboard's widget order and hidden widgets (docs/REPORTING.md "Dashboard"). */
    dashboard: dashboardLayout.optional(),
  })
  .strict();
export type PreferencesPatch = z.infer<typeof preferencesPatch>;

export async function getPreferences(tx: UserTx, userId: string): Promise<Record<string, unknown>> {
  const [row] = await tx.select({ prefs: userPreferences.prefs }).from(userPreferences).where(eq(userPreferences.userId, userId));
  return row?.prefs ?? {};
}

/** Merges the given settings into the person's saved ones. */
export async function savePreferences(tx: UserTx, userId: string, patch: z.input<typeof preferencesPatch>) {
  const d = preferencesPatch.parse(patch);
  await tx
    .insert(userPreferences)
    .values({ userId, prefs: d })
    .onConflictDoUpdate({ target: userPreferences.userId, set: { prefs: sql`${userPreferences.prefs} || ${JSON.stringify(d)}::jsonb` } });
}
