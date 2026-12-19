import type { UserTx } from "@asr/db";
import { listAppointments } from "./calendars";
import { contactActivity } from "./contact-activity";
import { contactDisplayName, getContact, listNotes } from "./contacts";
import { formatCustomValue, listCustomFields } from "./custom-fields";
import { listContactOpportunities } from "./opportunities";
import { listOrders } from "./payments";
import { isTrackingKey, touchSummary, type TouchSummary } from "./tracking-fields";

/**
 * A contact at a glance, for the drawer that opens from a deal card's contact name (docs/CONTACTS.md "Contact
 * drawer"): who they are, their own fields, where they came from, their latest form answers, appointments, payments,
 * deals and notes. Everything is read as the person (RLS), and a part whose module they can't see is left out (`has`).
 * Plain values only, so a server action can return it as is.
 */
export type ContactPeek = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  tags: string[];
  source: string | null;
  createdAt: string;
  /** Their own (non-tracking) custom fields that have a value, as shown on the contact page. */
  fields: { label: string; value: string }[];
  tracking: { first: TouchSummary | null; latest: TouchSummary | null };
  forms: { id: string; title: string; at: string; disqualified: boolean; answers: { label: string; value: string }[] }[];
  appointments: { id: string; startsAt: string; status: string; calendarName: string | null; timezone: string | null }[] | null;
  /** In rupees (or the order's currency's main unit). */
  payments: { id: string; productName: string; amount: number; currency: string; status: string; at: string }[] | null;
  deals: { id: string; title: string; value: number; currency: string; status: string; stageName: string; pipelineName: string }[] | null;
  notes: { id: string; body: string; at: string; author: string; pinned: boolean }[];
};

export type ContactPeekModules = { calendars: boolean; payments: boolean; deals: boolean };

const LIMIT = 5;

export async function contactPeek(tx: UserTx, subAccountId: string, contactId: string, has: ContactPeekModules): Promise<ContactPeek | null> {
  const c = await getContact(tx, subAccountId, contactId);
  if (!c) return null;
  // One query at a time: they share the transaction.
  const defs = await listCustomFields(tx, subAccountId);
  const forms = await contactActivity(tx, subAccountId, contactId, { kinds: ["form"], limit: LIMIT });
  const notes = await listNotes(tx, subAccountId, contactId);
  const appointments = has.calendars ? await listAppointments(tx, subAccountId, { contactId, from: new Date(Date.now() - 365 * 86_400_000), to: new Date(Date.now() + 365 * 86_400_000) }) : null;
  const orders = has.payments ? await listOrders(tx, subAccountId, { contactId, limit: LIMIT }) : null;
  const deals = has.deals ? await listContactOpportunities(tx, subAccountId, contactId) : null;

  const values = (c.customFields ?? {}) as Record<string, unknown>;
  const fields = defs
    .filter((d) => !isTrackingKey(d.key))
    .map((d) => ({ label: d.label, value: formatCustomValue(d, values[d.key]) }))
    .filter((f) => f.value.trim() !== "");

  return {
    id: c.id,
    name: contactDisplayName(c),
    email: c.email,
    phone: c.phone,
    tags: c.tags,
    source: c.source,
    createdAt: c.createdAt.toISOString(),
    fields,
    tracking: { first: touchSummary(values, "first"), latest: touchSummary(values, "latest") },
    forms: forms.map((f) => ({
      id: f.id,
      title: f.title,
      at: f.at.toISOString(),
      disqualified: Boolean(f.disqualified),
      answers: (f.answers ?? []).map((a) => ({ label: a.label, value: a.signature ? "Signed" : a.files?.length ? a.files.map((x) => x.name).join(", ") : a.value })),
    })),
    // Upcoming first (soonest on top), then past ones (latest on top).
    appointments: appointments
      ? [...appointments]
          .sort((a, b) => {
            const now = Date.now();
            const fa = a.startsAt.getTime() >= now;
            const fb = b.startsAt.getTime() >= now;
            if (fa !== fb) return fa ? -1 : 1;
            return fa ? a.startsAt.getTime() - b.startsAt.getTime() : b.startsAt.getTime() - a.startsAt.getTime();
          })
          .slice(0, LIMIT)
          .map((a) => ({ id: a.id, startsAt: a.startsAt.toISOString(), status: a.status, calendarName: a.calendarName, timezone: a.timezone }))
      : null,
    payments: orders ? orders.map((o) => ({ id: o.id, productName: o.productName, amount: o.amount / 100, currency: o.currency, status: o.status, at: o.createdAt.toISOString() })) : null,
    deals: deals ? deals.map((d) => ({ id: d.id, title: d.title, value: Number(d.value), currency: d.currency, status: d.status, stageName: d.stageName, pipelineName: d.pipelineName })) : null,
    notes: notes.slice(0, LIMIT).map((n) => ({ id: n.id, body: n.body, at: n.createdAt.toISOString(), author: n.authorName || n.authorEmail || "Someone", pinned: Boolean(n.pinnedAt) })),
  };
}
