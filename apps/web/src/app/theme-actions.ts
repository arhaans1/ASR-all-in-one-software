"use server";

import { savePreferences } from "@asr/core";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireUser } from "@/lib/session";
import type { ThemeChoice } from "@/lib/theme";

/** Saves the person's light/dark choice to their preferences (follows them to other devices). */
export async function setThemeAction(theme: ThemeChoice): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const user = await requireUser();
    await asUser((tx) => savePreferences(tx, user.sub, { theme }));
    return null;
  });
}
