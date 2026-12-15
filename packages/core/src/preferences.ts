/** A person's own settings (RLS: only their row). */
import { userPreferences, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { dashboardLayout } from "./dashboard";

/** Pinned custom reports, across every account the person opens. */
export const DASHBOARD_REPORTS_MAX = 24;

export const preferencesPatch = z
  .object({
    dealCard: z.array(z.string().max(80)).max(20).optional(),
    theme: z.enum(["light", "dark", "system"]).optional(),
    /** The Dashboard's widget order and hidden widgets (docs/REPORTING.md "Dashboard"). */
    dashboard: dashboardLayout.optional(),
    /** Saved custom reports the person shows on their Dashboard, in order (docs/REPORTING.md "On your dashboard"). */
    dashboardReports: z.array(z.uuid()).max(DASHBOARD_REPORTS_MAX).optional(),
    /** My profile: the person's phone and time zone (docs/ARCHITECTURE.md "My profile"); checked by `myProfileInput`. */
    phone: z.string().max(24).optional(),
    timeZone: z.string().max(64).optional(),
    /** The account switcher's pinned client accounts and the ones opened last, newest first (account-switcher.ts). */
    accountPins: z.array(z.uuid()).max(100).optional(),
    recentAccounts: z.array(z.uuid()).max(5).optional(),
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
