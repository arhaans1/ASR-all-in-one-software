"use server";

import {
  markSupportNotificationsRead,
  openSupportTicket,
  removeSupportStaff,
  replyAsCustomer,
  replyAsStaff,
  setClientSupport,
  setSupportStaff,
  solveAsCustomer,
  updateSupportThread,
  UserFacingError,
  type SupportPriority,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser } from "@/lib/session";

/**
 * Support tickets (docs/SUPPORT.md). Every check is in the database (app.support_* functions): who may raise a ticket,
 * reply on it, or answer as staff.
 */

/** New ticket from a client account (subAccountId fixed) or the agency (the "About" field picks a client account). */
export async function openTicketAction(base: string, agencyId: string, subAccountId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const about = formText(form, "about");
  const result = await runAction(async () => {
    const sub = subAccountId ?? (/^[0-9a-f-]{36}$/i.test(about) ? about : null);
    const subject = formText(form, "subject").trim();
    if (!subject) throw new UserFacingError("Give the ticket a subject.");
    const priority: SupportPriority = form.get("high") === "on" ? "high" : "normal";
    id = (await asUser((tx) => openSupportTicket(tx, { agencyId, subAccountId: sub, subject, body: formText(form, "body"), priority }))).id;
  }, "openSupportTicket");
  if (result?.error || !id) return result;
  revalidatePath(base);
  redirect(`${base}/${id}`);
}

export async function customerReplyAction(threadId: string, path: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => replyAsCustomer(tx, threadId, formText(form, "body")));
    revalidatePath(path);
    return { message: "Sent" };
  }, "supportCustomerReply");
}

export async function customerSolveAction(threadId: string, path: string, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => solveAsCustomer(tx, threadId));
    revalidatePath(path);
  }, "supportCustomerSolve");
}

const STATUSES = ["open", "pending", "solved"] as const;
const status = (v: string) => (STATUSES as readonly string[]).includes(v) ? (v as (typeof STATUSES)[number]) : undefined;

export async function staffReplyAction(threadId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const internal = form.get("internal") === "on";
    await asUser((tx) => replyAsStaff(tx, threadId, formText(form, "body"), { internal, status: internal ? undefined : status(formText(form, "status")) }));
    revalidatePath(`/admin/support/${threadId}`);
    revalidatePath("/admin/support");
    return { message: internal ? "Note added" : "Sent" };
  }, "supportStaffReply");
}

/** Status, priority and who it's assigned to ("" = nobody). */
export async function staffUpdateAction(threadId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const assigned = formText(form, "assigned");
    const priority = formText(form, "priority");
    await asUser((tx) =>
      updateSupportThread(tx, threadId, {
        status: status(formText(form, "status")),
        priority: priority === "high" || priority === "normal" ? priority : undefined,
        assignTo: form.has("assigned") ? (assigned || null) : undefined,
      }),
    );
    revalidatePath(`/admin/support/${threadId}`);
    revalidatePath("/admin/support");
    return { message: "Saved" };
  }, "supportUpdateThread");
}

export async function markNotificationsReadAction(_: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => markSupportNotificationsRead(tx));
    revalidatePath("/admin/support");
  }, "supportNotificationsRead");
}

export async function addStaffAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const role = formText(form, "role") === "admin" ? "admin" : "support";
    await asUser((tx) => setSupportStaff(tx, formText(form, "email"), role));
    revalidatePath("/admin/support/staff");
    return { message: "Added to the team" };
  }, "supportAddStaff");
}

export async function removeStaffAction(userId: string, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => removeSupportStaff(tx, userId));
    revalidatePath("/admin/support/staff");
  }, "supportRemoveStaff");
}

export async function setClientSupportAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => setClientSupport(tx, agencyId, formText(form, "client_support") === "off" ? "off" : "asr"));
    revalidatePath(`/agency/${agencyId}/help`, "layout");
    return { message: "Saved" };
  }, "supportSetClientSupport");
}
