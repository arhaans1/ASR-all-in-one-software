"use server";

import {
  AI_PROVIDER_KEYS,
  clearPlatformSupportAi,
  getSupportThread,
  markSupportNotificationsRead,
  openSupportTicket,
  removeSupportStaff,
  replyAsAgency,
  replyAsCustomer,
  replyAsStaff,
  saveAgencySupportSettings,
  setClientChatAccounts,
  setPlatformSupportAi,
  setSupportStaff,
  solveAsCustomer,
  updateAgencyThread,
  updateSupportThread,
  UserFacingError,
  type AiProvider,
  type SupportPriority,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

/**
 * Support tickets (docs/SUPPORT.md). Every check is in the database (app.support_* functions): who may raise a ticket,
 * reply on it, or answer it (ASR's staff on ASR's desk, the agency's team on its own desk).
 */

/** New ticket from a client account (subAccountId fixed) or the agency (the "About" field picks a client account). */
export async function openTicketAction(base: string, agencyId: string, subAccountId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const about = formText(form, "about");
  const result = await runAction(async () => {
    // The agency's own ticket to ASR (a client account's comes from its own Help).
    if (subAccountId === null) await assertAgencySection(agencyId, "help");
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

/** The agency's support for its client accounts: tickets on or off, where they're emailed, and the client chat. */
export async function saveAgencySupportAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "client_tickets");
    await asUser(async (tx) => {
      await saveAgencySupportSettings(tx, agencyId, {
        clientSupport: formText(form, "client_support") === "off" ? "off" : "agency",
        supportEmail: formText(form, "support_email").trim() || null,
        clientChat: form.get("client_chat") === "on",
      });
      // Which client accounts get the chat (the form lists them when there are any).
      if (form.get("chat_clients") === "1") {
        await setClientChatAccounts(tx, agencyId, form.getAll("chat_client").map(String));
      }
    });
    revalidatePath(`/agency/${agencyId}/help`, "layout");
    return { message: "Saved" };
  }, "supportSaveAgencySettings");
}

// ── The agency's desk ────────────────────────────────────────────────────────────────────────────────────────────

export async function agencyReplyAction(agencyId: string, threadId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "client_tickets");
    const internal = form.get("internal") === "on";
    await asUser((tx) => replyAsAgency(tx, threadId, formText(form, "body"), { internal, status: internal ? undefined : status(formText(form, "status")) }));
    revalidatePath(`/agency/${agencyId}/help/clients`, "layout");
    return { message: internal ? "Note added" : "Sent" };
  }, "supportAgencyReply");
}

export async function agencyUpdateAction(agencyId: string, threadId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await assertAgencySection(agencyId, "client_tickets");
    const assigned = formText(form, "assigned");
    const priority = formText(form, "priority");
    await asUser((tx) =>
      updateAgencyThread(tx, threadId, {
        status: status(formText(form, "status")),
        priority: priority === "high" || priority === "normal" ? priority : undefined,
        assignTo: form.has("assigned") ? (assigned || null) : undefined,
      }),
    );
    revalidatePath(`/agency/${agencyId}/help/clients`, "layout");
    return { message: "Saved" };
  }, "supportAgencyUpdate");
}

/** From a client's ticket: the agency asks ASR's support about it (a new ticket on ASR's desk, about that client account). */
export async function askAsrAboutAction(agencyId: string, threadId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    await assertAgencySection(agencyId, "client_tickets");
    const question = formText(form, "body").trim();
    if (!question) throw new UserFacingError("Write what you'd like to ask ASR support.");
    id = await asUser(async (tx) => {
      const found = await getSupportThread(tx, threadId);
      if (!found || found.thread.desk !== "agency" || found.thread.agencyId !== agencyId) throw new UserFacingError("That ticket doesn't exist.");
      const { thread, messages } = found;
      const first = messages.find((m) => m.authorKind === "customer")?.body ?? "";
      const body = `${question}\n\n--- From ${thread.subAccountName ?? "a client account"}'s ticket #${thread.number} ---\n${thread.subject}\n\n${first}`.slice(0, 20_000);
      return (await openSupportTicket(tx, { agencyId, subAccountId: thread.subAccountId, subject: `Client ticket #${thread.number}: ${thread.subject}`.slice(0, 200), body })).id;
    });
  }, "supportAskAsrAbout");
  if (result?.error || !id) return result;
  redirect(`/agency/${agencyId}/help/tickets/${id}`);
}

// ── ASR's help chat AI (super admin) ─────────────────────────────────────────────────────────────────────────────

export async function setSupportAiAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const provider = formText(form, "provider") as AiProvider;
    if (!AI_PROVIDER_KEYS.includes(provider)) throw new UserFacingError("Choose a provider.");
    await asUser((tx) => setPlatformSupportAi(tx, { provider, model: formText(form, "model"), apiKey: formText(form, "api_key") }));
    revalidatePath("/admin/support/ai");
    return { message: "Saved" };
  }, "supportSetAi");
}

export async function clearSupportAiAction(_: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => clearPlatformSupportAi(tx));
    revalidatePath("/admin/support/ai");
    return { message: "Removed" };
  }, "supportClearAi");
}
