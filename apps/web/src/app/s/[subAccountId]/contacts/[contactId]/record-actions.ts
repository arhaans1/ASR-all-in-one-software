"use server";

import {
  addContactEmail,
  addNote,
  bulkAddTag,
  bulkRemoveTag,
  cleanFilter,
  contactActivity,
  contactIdsPage,
  contactSortCookie,
  CONTACT_EDIT_FIELDS,
  deliverMessage,
  getContact,
  makeContactEmailPrimary,
  openConversation,
  parseContactSort,
  pinNote,
  queueMessage,
  removeContactEmail,
  requestPaymentRetryEmail,
  setContactEmailSignIn,
  updateContactField,
  UserFacingError,
  type ActivityItem,
  type ContactEditField,
  type ContactQuery,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { parseTimelineFilter, TIMELINE_PAGE, timelineKinds } from "./timeline-filters";

const contactPath = (subAccountId: string, contactId: string) => `/s/${subAccountId}/contacts/${contactId}`;

/** Auto-save on the contact page: one standard field at a time, with what it was before for Undo (docs/CONTACTS.md "Contact page"). */
export async function saveContactFieldAction(subAccountId: string, contactId: string, field: ContactEditField, value: string): Promise<DataResult<{ previous: string; value: string }>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "contacts");
    if (!(CONTACT_EDIT_FIELDS as readonly string[]).includes(field)) throw new UserFacingError("That field can't be changed here.");
    const saved = await asUser((tx) => updateContactField(tx, subAccountId, contactId, field, value));
    if (!saved) throw new UserFacingError("This contact no longer exists.");
    revalidatePath(contactPath(subAccountId, contactId));
    return saved;
  });
}

/** "Add another email" on the contact page. */
export async function addContactEmailAction(subAccountId: string, contactId: string, email: string): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    await asUser((tx) => addContactEmail(tx, { agencyId: ctx.agency.id, subAccountId }, contactId, email));
  });
  if (result?.ok) revalidatePath(contactPath(subAccountId, contactId));
  return result;
}

/** One of the contact's other emails: whether it signs in to the member portal, making it the main one, or removing it. */
export async function changeContactEmailAction(subAccountId: string, contactId: string, id: string, op: "allow_sign_in" | "stop_sign_in" | "make_main" | "remove"): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => {
      if (op === "remove") return removeContactEmail(tx, subAccountId, contactId, id);
      if (op === "make_main") return makeContactEmailPrimary(tx, subAccountId, contactId, id);
      return setContactEmailSignIn(tx, subAccountId, contactId, id, op === "allow_sign_in");
    });
  });
  if (result?.ok) revalidatePath(contactPath(subAccountId, contactId));
  return result;
}

/**
 * Previous / next on the contact page past the page the list showed: that list's ids from `offset` (its filters,
 * smart list and tag as the list sent them, its sort from the same cookie), read as the person (RLS).
 */
export async function contactListPageAction(subAccountId: string, query: ContactQuery, offset: number): Promise<DataResult<{ ids: string[]; offset: number }>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "contacts");
    const start = Math.max(0, Math.floor(Number(offset) || 0));
    const tag = typeof query?.tag === "string" ? query.tag : undefined;
    const sort = parseContactSort((await cookies()).get(contactSortCookie(subAccountId))?.value);
    const ids = await asUser((tx) => contactIdsPage(tx, subAccountId, { ...cleanFilter(query ?? {}), ...(tag ? { tag } : {}), sort, limit: 50, offset: start }));
    return { ids, offset: start };
  });
}

/** "+ Tag" and a tag chip's ×, on the contact page header. */
export async function setContactTagAction(subAccountId: string, contactId: string, tag: string, add: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "contacts");
    const t = tag.trim();
    if (!t) throw new UserFacingError("Type a tag.");
    if (t.length > 50) throw new UserFacingError("Tags can be up to 50 characters.");
    await asUser((tx) => (add ? bulkAddTag : bulkRemoveTag)(tx, subAccountId, [contactId], t));
    revalidatePath(contactPath(subAccountId, contactId));
    return null;
  });
}

/** The composer's Note tab: the note, pinned straight away when "Pin" was on. */
export async function composerNoteAction(subAccountId: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    await asUser(async (tx) => {
      const note = await addNote(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, contactId, { body: formText(form, "body") });
      if (formText(form, "pin") === "on") await pinNote(tx, subAccountId, note.id, true);
    });
  });
  if (result?.ok) revalidatePath(contactPath(subAccountId, contactId));
  return result;
}

/**
 * The composer's WhatsApp and Email tabs: opens (or reuses) the contact's conversation and sends there, the same as
 * the inbox does (Do not disturb, blocking and the 24-hour WhatsApp window all apply). A WhatsApp group always goes on
 * WhatsApp (QR), from the number in it, even when the account also has the API.
 */
export async function sendFromContactAction(
  subAccountId: string,
  contactId: string,
  data: { channel: "email" | "whatsapp" | "whatsapp_qr"; subject?: string; body: string },
): Promise<DataResult<{ status: "sent" | "failed"; conversationId: string }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    if (!["email", "whatsapp", "whatsapp_qr"].includes(data.channel)) throw new UserFacingError("Pick email or WhatsApp.");
    const scope = { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
    const { conversationId, queued } = await asUser(async (tx) => {
      const isGroup = data.channel === "whatsapp" && Boolean((await getContact(tx, subAccountId, contactId))?.waGroupJid);
      const channel = isGroup ? "whatsapp_qr" : data.channel;
      const conversationId = await openConversation(tx, scope, contactId);
      const queued = await queueMessage(tx, scope, conversationId, {
        channel,
        subject: data.channel === "email" ? data.subject : undefined,
        body: data.body,
        signature: data.channel === "email",
        timezone: ctx.subAccount.timezone || "Asia/Kolkata",
      });
      return { conversationId, queued };
    });
    const status = queued ? await withService(getDatabase(), (tx) => deliverMessage(tx, queued)) : "failed";
    revalidatePath(contactPath(subAccountId, contactId));
    revalidatePath(`/s/${subAccountId}/conversations`);
    return { status, conversationId };
  });
}

/** The timeline's chips and "Load older activity": one page of items, read as the person (RLS). */
export async function loadActivityAction(
  subAccountId: string,
  contactId: string,
  filter: string,
  before: string | null,
): Promise<DataResult<{ items: ActivityItem[]; more: boolean }>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "contacts");
    const f = parseTimelineFilter(filter, false);
    const at = before ? new Date(before) : undefined;
    const items = await asUser((tx) => contactActivity(tx, subAccountId, contactId, { kinds: timelineKinds(f), limit: TIMELINE_PAGE + 1, before: at && !Number.isNaN(+at) ? at : undefined }));
    return { items: items.slice(0, TIMELINE_PAGE), more: items.length > TIMELINE_PAGE };
  });
}

/** Payments card → a failed charge's "Send link": emails the buyer the "Pay now" link again (manage payments). */
export async function sendRetryLinkAction(subAccountId: string, contactId: string, failureId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "payments");
    await asUser((tx) => requestPaymentRetryEmail(tx, failureId));
    revalidatePath(contactPath(subAccountId, contactId));
    return null;
  });
}
