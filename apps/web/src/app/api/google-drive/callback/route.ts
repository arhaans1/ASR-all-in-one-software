import { canImportFromDrive, DRIVE_CALLBACK_PATH, exchangeDriveCode, saveDriveConnection, UserFacingError, verifyDriveState } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireMediaLibrary, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Google sends the person back here. The person who finishes must be the one who started; only the listed Google accounts
 * are accepted (exchangeDriveCode), and the refresh token is sealed when saved and never logged.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const state = verifyDriveState(url.searchParams.get("state") ?? "");
  if (!state) return new Response("This link has expired. Please try connecting again.", { status: 400 });
  const ctx = await requireMediaLibrary(state.subAccountId);
  const user = await requireUser();
  if (user.imp || ctx.userId !== state.userId) return new Response("Not allowed", { status: 403 });
  if (!(await asUser((tx) => canImportFromDrive(tx, { userId: ctx.userId, agencyId: ctx.agency.id, agencyTeam: ctx.agencyTeam, email: user.email })))) return new Response("Not allowed", { status: 403 });
  const origin = await requestOrigin();
  const back = (q: Record<string, string>) => NextResponse.redirect(`${origin}/s/${state.subAccountId}/media?${new URLSearchParams({ ...(state.folderId ? { f: state.folderId } : {}), ...q })}`);
  const code = url.searchParams.get("code");
  if (!code) return back({ drive: "cancelled" });
  try {
    const grant = await exchangeDriveCode(code, `${origin}${DRIVE_CALLBACK_PATH}`);
    await asUser((tx) => saveDriveConnection(tx, grant));
    return back({ drive: "connected" });
  } catch (error) {
    if (error instanceof UserFacingError) return back({ drive: "error", msg: error.message.slice(0, 250) });
    console.error("google-drive: connect failed", error instanceof Error ? error.message.replace(/(token|code)=[^&\s]+/g, "$1=…").slice(0, 300) : "error");
    return back({ drive: "error" });
  }
}
