import { canImportFromDrive, driveAuthorizeUrl, DRIVE_CALLBACK_PATH, signDriveState } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireMediaLibrary, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Starts Google's consent screen for "Import from Google Drive" (docs/DRIVE-IMPORT.md "Connecting"): read-only, for the
 * agency's own team. The signed state says who started it, from which Library folder, for 10 minutes.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const sub = url.searchParams.get("sub") ?? "";
  const folder = url.searchParams.get("folder") ?? "";
  if (!UUID.test(sub)) return new Response("Not found", { status: 404 });
  const ctx = await requireMediaLibrary(sub);
  const user = await requireUser();
  if (user.imp || !(await asUser((tx) => canImportFromDrive(tx, { userId: ctx.userId, agencyId: ctx.agency.id, agencyTeam: ctx.agencyTeam, email: user.email })))) return new Response("Not allowed", { status: 403 });
  const state = signDriveState({ subAccountId: sub, userId: ctx.userId, folderId: UUID.test(folder) ? folder : null });
  return NextResponse.redirect(driveAuthorizeUrl(`${await requestOrigin()}${DRIVE_CALLBACK_PATH}`, state));
}
