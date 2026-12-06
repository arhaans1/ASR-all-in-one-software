"use server";

import { setProjectStatus } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireAgency } from "@/lib/session";

/** The project board: a card dragged to another column (or moved with its menu). RLS checks the projects module. */
export async function setProjectStatusAction(agencyId: string, subAccountId: string, projectId: string, status: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => setProjectStatus(tx, subAccountId, projectId, status));
    revalidatePath(`/agency/${agencyId}/projects`);
    revalidatePath(`/s/${subAccountId}/projects/${projectId}`);
    return null;
  });
}
