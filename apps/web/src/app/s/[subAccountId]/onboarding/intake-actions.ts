"use server";

import {
  applyIntakeTaxProfile,
  checkIntakeUpload,
  connectIntakeGateway,
  dimensions,
  MEDIA_BUCKET,
  mediaUploadPath,
  registerIntakeUpload,
  removeIntakeUpload,
  saveIntakeLogin,
  saveIntakeSection,
  submitIntake,
  syncIntakeSteps,
  type IntakeSecretKind,
  type IntakeStatus,
  type IntakeUpload,
  UserFacingError,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** What the form needs back after a save: the new completion, and the steps that ticked themselves. */
export type IntakeSaveResult = { status: IntakeStatus; completion: number; ticked: string[]; note?: string };

async function scopeFor(sub: string) {
  const ctx = await requireModule(sub, "onboarding");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

function refreshSteps(sub: string, ticked: string[]) {
  if (!ticked.length) return;
  revalidatePath(`/s/${sub}/onboarding`);
  revalidatePath(`/s/${sub}/projects`, "layout");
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
      return { status, ticked };
    });
  });
}

/** The client says they're done (they can still change answers). */
export async function submitIntakeAction(sub: string): Promise<DataResult<IntakeSaveResult>> {
  return runDataAction(async () => {
    const scope = await scopeFor(sub);
    return asUser(async (tx) => {
      const { status, completion } = await submitIntake(tx, scope);
      const ticked = await syncIntakeSteps(tx, sub);
      refreshSteps(sub, ticked);
      revalidatePath(`/s/${sub}/onboarding`);
      return { status, completion, ticked };
    });
  });
}

/**
 * Logo, photos and testimonial images: stored with the person's own Supabase session (Storage RLS lets people with the
 * Client onboarding form add files to the brand and testimonials folders only), then recorded in the media library.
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
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.storage.from(MEDIA_BUCKET).upload(path, new Uint8Array(bytes), { contentType: file.type, upsert: false });
    if (error) {
      console.error("intake upload failed", error.message);
      throw new UserFacingError("Upload failed. Please try again.");
    }
    const res = await asUser((tx) => registerIntakeUpload(tx, scope, { kind, path, name: file.name, mime: file.type, sizeBytes: file.size, width: size.width, height: size.height }));
    refreshSteps(sub, res.ticked);
    return res;
  }, "uploadIntakeFile");
}

/** Testimonial videos skip the server: a one-time upload address made with the person's own session (Storage RLS applies). */
export async function startIntakeVideoAction(sub: string, input: { kind: string; mime: string; size: number }): Promise<DataResult<{ path: string; signedUrl: string }>> {
  return runDataAction(async () => {
    await scopeFor(sub);
    const { folder, video } = checkIntakeUpload(input.kind, input.mime, input.size);
    if (!video) throw new UserFacingError("Images upload with the other button.");
    const path = mediaUploadPath(sub, folder, input.mime === "video/quicktime" ? "video.mov" : "video.mp4");
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path);
    if (error || !data) {
      console.error("intake video upload url failed", error?.message);
      throw new UserFacingError("The upload couldn't start. Please try again.");
    }
    return { path, signedUrl: data.signedUrl };
  }, "startIntakeVideo");
}

export async function finishIntakeVideoAction(sub: string, input: { kind: string; path: string; name: string; mime: string; size: number }): Promise<DataResult<{ upload: IntakeUpload; ticked: string[] }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(sub);
    const res = await asUser((tx) => registerIntakeUpload(tx, scope, { kind: input.kind, path: input.path, name: input.name, mime: input.mime, sizeBytes: input.size }));
    refreshSteps(sub, res.ticked);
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
