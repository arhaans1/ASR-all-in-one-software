"use server";

import { customReportFromParams, deleteCustomReport, saveCustomReport, setReportPinned } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const FIELDS = ["source", "measure", "groupBy", "chart", "days", "range", "from", "to", "pipelineId", "dealStatus", "calendarId", "appointmentStatus", "tag", "productId"];

/** Save (or update) a custom report from the builder; opens it. RLS: Reporting; the author or an admin updates. */
export async function saveCustomReportAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "reporting");
    const definition = customReportFromParams(Object.fromEntries(FIELDS.map((k) => [k, formText(form, k) || undefined])));
    id = await asUser((tx) =>
      saveCustomReport(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { id: formText(form, "id") || null, name: formText(form, "name"), definition }),
    );
    revalidatePath(`/s/${subAccountId}/reporting/custom`);
  });
  if (state?.error) return state;
  redirect(`/s/${subAccountId}/reporting/custom/${id}`);
}

export async function deleteCustomReportAction(subAccountId: string, reportId: string, _: ActionState, _form: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    await requireModule(subAccountId, "reporting");
    await asUser((tx) => deleteCustomReport(tx, subAccountId, reportId));
    revalidatePath(`/s/${subAccountId}/reporting/custom`);
  });
  if (state?.error) return state;
  redirect(`/s/${subAccountId}/reporting/custom`);
}

/** Show a saved report on the person's own Dashboard, or take it off (their preferences). */
export async function pinCustomReportAction(subAccountId: string, reportId: string, pinned: boolean, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "reporting");
    await asUser((tx) => setReportPinned(tx, subAccountId, ctx.userId, reportId, pinned));
  });
  if (state?.ok) {
    revalidatePath(`/s/${subAccountId}/reporting/custom/${reportId}`);
    revalidatePath(`/s/${subAccountId}/dashboard`);
  }
  return state;
}
