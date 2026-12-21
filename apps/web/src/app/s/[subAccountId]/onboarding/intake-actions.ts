"use server";

import {
  applyIntakeTaxProfile,
  checkIntakeUpload,
  completeOnboarding,
  connectIntakeGateway,
  dimensions,
  libraryStorage,
  limitLabel,
  MEDIA_VIDEO_MIME,
  mediaUploadPath,
  registerIntakeUpload,
  removeIntakeUpload,
  saveIntakeLogin,
  saveIntakeSection,
  seesClientSide,
  submitOnboarding,
  syncIntakeSteps,
  type IntakeSecretKind,
  type IntakeStatus,
  type IntakeUpload,
  UPLOAD_LIMITS,
  UserFacingError,
  type FileStorage,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { checkDirectUpload, putServerFile, removeFile, startDirectUpload, type DirectUpload } from "@/lib/library-storage";
import { asUser, requireModule } from "@/lib/session";

/** What the form needs back after a save: the new completion, and the steps that ticked themselves. */
export type IntakeSaveResult = { status: IntakeStatus; completion: number; ticked: string[]; note?: string; unlocked?: boolean };

async function scopeFor(sub: string) {
  const ctx = await requireModule(sub, "onboarding");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

function refreshSteps(sub: string, ticked: string[]) {
  if (!ticked.length) return;
  revalidatePath(`/s/${sub}/dashboard`, "layout");
}

/**
 * Once the form is submitted and every required step is done, onboarding is complete: a locked account opens and the
 * team is alerted (docs/ONBOARDING-REVAMP.md "Onboarding lock"). Asked after the submit and whenever a step ticks.
 */
async function finishOnboarding(tx: Parameters<typeof completeOnboarding>[0], sub: string) {
  const r = await completeOnboarding(tx, sub);
  if (r.unlocked) revalidatePath(`/s/${sub}`, "layout");
  return r;
}

/** Autosave of one section (the form calls it a moment after the client stops typing). */
export async function saveIntakeSectionAction(sub: string, sectionKey: string, values: Record<string, unknown>): Promise<DataResult<IntakeSaveResult>> {
  return runDataAction(async () => {
    const scope = await scopeFor(sub);
    return asUser(async (tx) => {
      const saved = await saveIntakeSection(tx, scope, sectionKey, values);
      // GST details go into the business profile used on invoices (or wait for the team).
      const tax = sectionKey === "business" || sectionKey === "contact" ? await applyIntakeTaxProfile(tx, scope, saved.answers) : null;
      const ticked = await syncIntakeSteps(tx, sub);
      refreshSteps(sub, ticked);
      if (ticked.length && saved.status === "submitted") await finishOnboarding(tx, sub);
      return {
        status: saved.status,
        completion: saved.completion,
        ticked,
        note: sectionKey === "business" && tax === "pending" ? "Your GST details are saved. Our team adds them to your invoices." : undefined,
      };
    });
  });
}

/** Saves (or, with an empty value, removes) one login. The value is sealed and never sent back. */
export async function saveIntakeSecretAction(sub: string, kind: IntakeSecretKind, value: string): Promise<DataResult<{ ticked: string[] }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(sub);
    return asUser(async (tx) => {
      await saveIntakeLogin(tx, scope, kind, value);
      const ticked = await syncIntakeSteps(tx, sub);
      refreshSteps(sub, ticked);
      if (ticked.length) await finishOnboarding(tx, sub);
      return { ticked };
    });
  });
}

/** Connects Razorpay with the client's keys, or sends the sealed Key Secret to the team when they can't connect it themselves. */
export async function connectIntakeGatewayAction(sub: string, keyId: string, keySecret: string): Promise<DataResult<{ status: "connected" | "sent"; ticked: string[] }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(sub);
    return asUser(async (tx) => {
      const status = await connectIntakeGateway(tx, scope, { keyId, keySecret });
      const ticked = await syncIntakeSteps(tx, sub);
      refreshSteps(sub, ticked);
      if (ticked.length) await finishOnboarding(tx, sub);
      return { status, ticked };
    });
  });
}

/**
 * The client says they're done (they can still change answers). The first time, the client's own people also get a
 * line in Team Chat from them ("Onboarding submitted and completed."; submitOnboarding).
 */
export async function submitIntakeAction(sub: string): Promise<DataResult<IntakeSaveResult>> {
  return runDataAction(async () => {
    const ctx = await requireModule(sub, "onboarding");
    const scope = { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
    return asUser(async (tx) => {
      const r = await submitOnboarding(tx, scope, { clientSide: seesClientSide(ctx) });
      refreshSteps(sub, r.ticked);
      revalidatePath(`/s/${sub}/dashboard`, "layout");
      if (r.unlocked) revalidatePath(`/s/${sub}`, "layout");
      if (r.chatMessageId) revalidatePath(`/s/${sub}/team-chat`);
      return { status: r.status, completion: r.completion, ticked: r.ticked, unlocked: r.unlocked };
    });
  });
}

/**
 * Logo, photos and testimonial images: stored in Cloudflare R2 when it's set up, else with the person's own Supabase
 * session (Storage RLS: Library access, which the Client onboarding form gives; lib/library-storage.ts), then recorded
 * in the Library (filed by the agency's folder template).
 */
export async function uploadIntakeFileAction(sub: string, form: FormData): Promise<DataResult<{ upload: IntakeUpload; ticked: string[] }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(sub);
    const file = form.get("file");
    if (!(file instanceof File) || !file.size) throw new UserFacingError("Choose a file.");
    const { kind, folder, video } = checkIntakeUpload(form.get("kind"), file.type, file.size);
    if (video) throw new UserFacingError("Videos upload straight from your browser. Please try again.");
    if (file.size > 10 * 1024 * 1024) throw new UserFacingError("Images can be up to 10 MB here.");
    const bytes = Buffer.from(await file.arrayBuffer());
    const size = await dimensions(bytes).catch(() => null);
    if (!size?.width) throw new UserFacingError("That file isn't a readable image.");
    const path = mediaUploadPath(sub, folder, file.name);
    const storage = await putServerFile(sub, "media", path, new Uint8Array(bytes), file.type);
    const res = await asUser((tx) => registerIntakeUpload(tx, scope, { kind, path, storage, name: file.name, mime: file.type, sizeBytes: file.size, width: size.width, height: size.height })).catch(async (error) => {
      if (storage === "r2") await removeFile("media", storage, path);
      throw error;
    });
    refreshSteps(sub, res.ticked);
    if (res.ticked.length) await asUser((tx) => finishOnboarding(tx, sub));
    return res;
  }, "uploadIntakeFile");
}

/** Testimonial videos skip the server: a one-time upload address for one file (R2, or Supabase with the person's session). */
export async function startIntakeVideoAction(sub: string, input: { kind: string; mime: string; size: number }): Promise<DataResult<DirectUpload>> {
  return runDataAction(async () => {
    await scopeFor(sub);
    const { folder, video } = checkIntakeUpload(input.kind, input.mime, input.size, libraryStorage());
    if (!video) throw new UserFacingError("Images upload with the other button.");
    const path = mediaUploadPath(sub, folder, input.mime === "video/quicktime" ? "video.mov" : "video.mp4");
    return startDirectUpload(sub, "media", path, input.mime);
  }, "startIntakeVideo");
}

export async function finishIntakeVideoAction(sub: string, input: { kind: string; path: string; name: string; mime: string; size: number; storage?: FileStorage }): Promise<DataResult<{ upload: IntakeUpload; ticked: string[] }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(sub);
    if (!input.path.startsWith(`${sub}/`) || input.path.includes("..")) throw new UserFacingError("That file isn't in this account's library.");
    const storage: FileStorage = input.storage === "r2" ? "r2" : "supabase";
    const max = UPLOAD_LIMITS[storage].video;
    const size = (await checkDirectUpload("media", storage, input.path, { mimes: MEDIA_VIDEO_MIME, maxBytes: max, tooBig: `Videos can be up to ${limitLabel(max)}.` })) ?? input.size;
    const res = await asUser((tx) => registerIntakeUpload(tx, scope, { kind: input.kind, path: input.path, storage, name: input.name, mime: input.mime, sizeBytes: size })).catch(async (error) => {
      if (storage === "r2") await removeFile("media", storage, input.path);
      throw error;
    });
    refreshSteps(sub, res.ticked);
    if (res.ticked.length) await asUser((tx) => finishOnboarding(tx, sub));
    return res;
  }, "finishIntakeVideo");
}

/** Takes a file back out (archived in the library). Steps that already ticked stay ticked. */
export async function removeIntakeFileAction(sub: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(sub);
    await asUser((tx) => removeIntakeUpload(tx, sub, id));
    return null;
  }, "removeIntakeFile");
}
