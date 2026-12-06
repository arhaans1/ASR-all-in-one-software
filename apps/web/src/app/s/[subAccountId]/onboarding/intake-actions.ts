"use server";

import {
  applyIntakeTaxProfile,
  connectIntakeGateway,
  saveIntakeLogin,
  saveIntakeSection,
  submitIntake,
  syncIntakeSteps,
  type IntakeSecretKind,
  type IntakeStatus,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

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
