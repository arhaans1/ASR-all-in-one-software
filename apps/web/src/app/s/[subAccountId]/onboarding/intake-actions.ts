"use server";

import {
  applyIntakeTaxProfile,
  completeOnboarding,
  connectIntakeGateway,
  removeIntakeUpload,
  saveIntakeLogin,
  saveIntakeSection,
  seesClientSide,
  submitOnboarding,
  syncIntakeSteps,
  type IntakeSecretKind,
  type IntakeStatus,
  UserFacingError,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { sendCommWebhooksSoon } from "@/lib/comm-webhooks";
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
      if (r.chatMessageId) {
        revalidatePath(`/s/${sub}/team-chat`);
        sendCommWebhooksSoon(); // after the response, so after this is saved
      }
      return { status: r.status, completion: r.completion, ticked: r.ticked, unlocked: r.unlocked };
    });
  });
}

/** Takes a file back out (archived in the library). Steps that already ticked stay ticked. */
export async function removeIntakeFileAction(sub: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scopeFor(sub);
    await asUser((tx) => removeIntakeUpload(tx, sub, id));
    return null;
  }, "removeIntakeFile");
}
