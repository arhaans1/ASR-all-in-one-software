"use server";

import { checkDriveVideo, driveFileId, type DriveVideoCheck } from "@asr/core";
import { runDataAction, type DataResult } from "@/lib/actions";
import { requireUser } from "@/lib/session";

/**
 * For the hint under video link fields: whether a Google Drive link will play in the app's own player (public, a
 * video). Signed-in people only; other links give null (nothing to check).
 */
export async function checkVideoLinkAction(url: string): Promise<DataResult<DriveVideoCheck | null>> {
  return runDataAction(async () => {
    await requireUser();
    const id = driveFileId(typeof url === "string" ? url.slice(0, 2000) : "");
    return id ? checkDriveVideo(id) : null;
  }, "checkVideoLink");
}
