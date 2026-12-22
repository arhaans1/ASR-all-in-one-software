"use server";

import {
  browseDrive,
  canImportFromDrive,
  cancelDriveImport,
  disconnectDrive,
  driveConnection,
  driveImportFiles,
  isDriveId,
  listDriveImports,
  openDrive,
  startDriveImport,
  UserFacingError,
  type DriveConnection,
  type DriveEntry,
  type DriveImport,
  type DriveView,
} from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireMediaLibrary, requireUser } from "@/lib/session";

/**
 * "Import from Google Drive" in the Library (docs/DRIVE-IMPORT.md), for the agency's own team. The Google token is only
 * read with the service role after the person's own read of their connection (openDrive), and never leaves the server.
 */
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function team(subAccountId: string) {
  const ctx = await requireMediaLibrary(subAccountId);
  const user = await requireUser();
  // "Log in as" shows what someone sees; it doesn't open their Google Drive.
  if (user.imp || !(await asUser((tx) => canImportFromDrive(tx, { userId: ctx.userId, agencyId: ctx.agency.id, agencyTeam: ctx.agencyTeam, email: user.email })))) {
    throw new UserFacingError("Google Drive imports are for the agency's own team.");
  }
  return ctx;
}

export type DriveStatus = { connection: DriveConnection | null; imports: DriveImport[] };
export async function driveStatusAction(subAccountId: string): Promise<DataResult<DriveStatus>> {
  return runDataAction(async () => {
    const ctx = await team(subAccountId);
    return asUser(async (tx) => ({ connection: await driveConnection(tx, ctx.userId), imports: await listDriveImports(tx, subAccountId) }));
  }, "driveStatus");
}

export async function driveBrowseAction(subAccountId: string, view: DriveView, pageToken?: string): Promise<DataResult<{ entries: DriveEntry[]; next: string | null }>> {
  return runDataAction(async () => {
    const ctx = await team(subAccountId);
    if ("folderId" in view && view.folderId !== "root" && !isDriveId(view.folderId)) throw new UserFacingError("That isn't a Drive folder.");
    if ("search" in view && !view.search.trim()) return { entries: [], next: null };
    return browseDrive(await openDrive(asUser, service, ctx.userId), view, pageToken);
  }, "driveBrowse");
}

export async function driveStartAction(subAccountId: string, input: { sources: { id: string; name: string; folder: boolean }[]; folderId: string | null }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await team(subAccountId);
    if (input.folderId !== null && !UUID.test(input.folderId)) throw new UserFacingError("That folder isn't in this Library.");
    return asUser((tx) => startDriveImport(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input));
  }, "driveStart");
}

export async function driveCancelAction(subAccountId: string, jobId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await team(subAccountId);
    if (!UUID.test(jobId)) throw new UserFacingError("That import isn't here.");
    await asUser((tx) => cancelDriveImport(tx, jobId));
    return null;
  }, "driveCancel");
}

export type DriveFileRow = Awaited<ReturnType<typeof driveImportFiles>>[number];
export async function driveFilesAction(subAccountId: string, jobId: string, offset = 0): Promise<DataResult<DriveFileRow[]>> {
  return runDataAction(async () => {
    await team(subAccountId);
    if (!UUID.test(jobId)) throw new UserFacingError("That import isn't here.");
    return asUser((tx) => driveImportFiles(tx, subAccountId, jobId, { onlyProblems: true, limit: 200, offset: Math.max(0, Math.floor(offset)) }));
  }, "driveFiles");
}

export async function driveDisconnectAction(subAccountId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await team(subAccountId);
    await disconnectDrive(asUser, service, ctx.userId);
    return null;
  }, "driveDisconnect");
}
