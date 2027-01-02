import {
  appointments,
  calendars,
  contactCalls,
  contactNotes,
  contactTasks,
  conversations,
  formAiCorrections, formSubmissions,
  forms,
  messages,
  opportunities,
  orders,
  products,
  profiles,
  workflowEnrollments,
  workflows,
  type UserTx,
} from "@asr/db";
import { and, count, desc, eq, inArray, isNotNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { CALL_OUTCOMES, callDuration, type CallOutcome } from "./contact-calls";
import { dealHistory } from "./deal-history";
import { formAnswerFiles } from "./form-file";
import { isSignatureValue } from "./form-signature";

/**
 * The contact's Activity timeline (docs/CONTACTS.md "Activity"; GoHighLevel's contact Activity tab): messages, calls,
 * notes, tasks, appointments, deals, payments, form submissions and automations in one list, newest first. Each part
 * is read as the person (RLS), so a part whose module they don't have is simply empty.
 */

export const ACTIVITY_KINDS = {
  message: "Messages",
  call: "Calls",
  note: "Notes",
  task: "Tasks",
  appointment: "Appointments",
  deal: "Deals",
  payment: "Payments",
  form: "Forms",
  automation: "Automations",
} as const;
export type ActivityKind = keyof typeof ACTIVITY_KINDS;

export type ActivityItem = {
  id: string;
  kind: ActivityKind;
  at: Date;
  /** One line: "Email received: Quote for braces", "Call: Connected · 5 min". */
  title: string;
  /** A short excerpt, when there is one. */
  detail: string | null;
  /** Who did it, when known (team member). */
  by: string | null;
  /** In-app link to the thing, relative to /s/<account>. */
  href: string | null;
  /** Appointments: when it is (the item's own time is when it was booked). */
  startsAt?: Date;
  /** Messages: which way it went ("inbound", "outbound" or "note") and the channel ("email", "whatsapp"…). */
  direction?: string;
  channel?: string;
  /** Notes: the whole text and whether it's pinned. */
  body?: string;
  pinned?: boolean;
  /** Calls: who logged it (they, or an admin, can delete it). */
  loggedBy?: string | null;
  /** Form submissions: every question and answer as submitted, in order (files by name), and whether it was disqualified. */
  formId?: string;
  answers?: ActivityAnswer[];
  disqualified?: boolean;
  /** "AI answer check": its verdict, and the reasons a rejected lead was given. */
  aiCheck?: string;
  aiReasons?: { label: string | null; reason: string }[];
  /** "Wrong call": what the team said it should have been. */
  aiCorrected?: { shouldBe: "approved" | "rejected"; reason: string } | null;
};

/** One answer of a form submission, as the visitor sent it. A drawn signature keeps its encoded value (`signature`). */
export type ActivityAnswer = { label: string; value: string; files?: { name: string; path: string; size: number }[]; signature?: boolean };

const CHANNEL: Record<string, string> = { email: "Email", whatsapp: "WhatsApp", whatsapp_qr: "WhatsApp", chat: "Website chat", facebook: "Messenger", instagram: "Instagram" };
const person = sql<string | null>`coalesce(nullif(btrim(${profiles.fullName}), ''), ${profiles.email})`;
const excerpt = (s: string | null | undefined, n = 160) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t ? (t.length > n ? `${t.slice(0, n - 1)}…` : t) : null;
};
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export async function contactActivity(
  tx: UserTx,
  subAccountId: string,
  contactId: string,
  /** `before`: only what happened before then ("Load older activity" on the contact page). */
  opts: { kinds?: ActivityKind[]; limit?: number; before?: Date } = {},
): Promise<ActivityItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const want = (k: ActivityKind) => !opts.kinds?.length || opts.kinds.includes(k);
  const items: ActivityItem[] = [];
  const mine = <T extends { subAccountId: unknown }>(t: T) => eq(t.subAccountId as never, subAccountId);
  const before = opts.before;
  const older = (col: Parameters<typeof lt>[0]): SQL | undefined => (before ? lt(col, before) : undefined);

  // One query at a time: they share the transaction.
  if (want("message")) {
    const rows = await tx
      .select({ id: messages.id, at: messages.createdAt, direction: messages.direction, channel: messages.channel, subject: messages.subject, body: messages.body, status: messages.status, by: person, conversationId: messages.conversationId })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .leftJoin(profiles, eq(profiles.id, messages.sentBy))
      .where(and(mine(messages), eq(conversations.contactId, contactId), ne(messages.status, "cancelled"), older(messages.createdAt)))
      .orderBy(desc(messages.createdAt))
      .limit(limit);
    for (const m of rows) {
      const ch = CHANNEL[m.channel] ?? m.channel;
      const verb = m.direction === "note" ? "Internal note" : m.direction === "inbound" ? `${ch} received` : m.status === "scheduled" ? `${ch} scheduled` : m.status === "failed" ? `${ch} failed` : `${ch} sent`;
      items.push({ id: m.id, kind: "message", at: m.at, title: m.subject ? `${verb}: ${m.subject}` : verb, detail: excerpt(m.body), by: m.by, href: `/conversations?c=${m.conversationId}`, direction: m.direction, channel: m.channel });
    }
  }
  if (want("call")) {
    const rows = await tx
      .select({ id: contactCalls.id, at: contactCalls.calledAt, direction: contactCalls.direction, outcome: contactCalls.outcome, seconds: contactCalls.durationSeconds, notes: contactCalls.notes, by: person, loggedBy: contactCalls.loggedBy })
      .from(contactCalls)
      .leftJoin(profiles, eq(profiles.id, contactCalls.loggedBy))
      .where(and(mine(contactCalls), eq(contactCalls.contactId, contactId), older(contactCalls.calledAt)))
      .orderBy(desc(contactCalls.calledAt))
      .limit(limit);
    for (const c of rows) {
      const d = callDuration(c.seconds);
      items.push({ id: c.id, kind: "call", at: c.at, title: `${c.direction === "inbound" ? "Incoming" : "Outgoing"} call: ${CALL_OUTCOMES[c.outcome as CallOutcome] ?? c.outcome}${d ? ` · ${d}` : ""}`, detail: excerpt(c.notes), by: c.by, href: null, loggedBy: c.loggedBy });
    }
  }
  if (want("note")) {
    const rows = await tx
      .select({ id: contactNotes.id, at: contactNotes.createdAt, body: contactNotes.body, by: person, pinnedAt: contactNotes.pinnedAt })
      .from(contactNotes)
      .leftJoin(profiles, eq(profiles.id, contactNotes.authorUserId))
      .where(and(mine(contactNotes), eq(contactNotes.contactId, contactId), older(contactNotes.createdAt)))
      .orderBy(desc(contactNotes.createdAt))
      .limit(limit);
    for (const n of rows) items.push({ id: n.id, kind: "note", at: n.at, title: "Note", detail: excerpt(n.body), by: n.by, href: null, body: n.body, pinned: n.pinnedAt !== null });
  }
  if (want("task")) {
    const rows = await tx
      .select({ id: contactTasks.id, created: contactTasks.createdAt, done: contactTasks.completedAt, title: contactTasks.title })
      .from(contactTasks)
      .where(and(mine(contactTasks), eq(contactTasks.contactId, contactId), older(contactTasks.createdAt)))
      .orderBy(desc(contactTasks.createdAt))
      .limit(limit);
    for (const t of rows) {
      items.push({ id: `${t.id}:new`, kind: "task", at: t.created, title: `Task added: ${t.title}`, detail: null, by: null, href: null });
      if (t.done && (!before || t.done < before)) items.push({ id: `${t.id}:done`, kind: "task", at: t.done, title: `Task done: ${t.title}`, detail: null, by: null, href: null });
    }
  }
  if (want("appointment")) {
    const rows = await tx
      .select({ id: appointments.id, at: appointments.createdAt, startsAt: appointments.startsAt, status: appointments.status, calendar: calendars.name })
      .from(appointments)
      .innerJoin(calendars, eq(calendars.id, appointments.calendarId))
      .where(and(mine(appointments), eq(appointments.contactId, contactId), older(appointments.createdAt)))
      .orderBy(desc(appointments.createdAt))
      .limit(limit);
    for (const a of rows) {
      const status = { booked: "booked", completed: "completed", no_show: "no-show", cancelled: "cancelled", pending_payment: "awaiting payment" }[String(a.status)] ?? String(a.status);
      items.push({ id: a.id, kind: "appointment", at: a.at, title: `Appointment ${status}: ${a.calendar}`, detail: null, by: null, href: "/calendars", startsAt: a.startsAt });
    }
  }
  if (want("deal")) {
    const rows = await tx
      .select({ id: opportunities.id, at: opportunities.createdAt, title: opportunities.title, status: opportunities.status, value: opportunities.value, wonAt: opportunities.wonAt })
      .from(opportunities)
      .where(and(mine(opportunities), eq(opportunities.contactId, contactId)))
      .orderBy(desc(opportunities.createdAt))
      .limit(limit);
    for (const o of rows) {
      const value = Number(o.value) > 0 ? ` · ${rupees(Math.round(Number(o.value) * 100))}` : "";
      items.push({ id: `${o.id}:new`, kind: "deal", at: o.at, title: `Deal added: ${o.title}${value}`, detail: null, by: null, href: "/opportunities" });
      if (o.wonAt) items.push({ id: `${o.id}:won`, kind: "deal", at: o.wonAt, title: `Deal won: ${o.title}${value}`, detail: null, by: null, href: "/opportunities" });
    }
    // Stage and pipeline moves, value and owner changes, and lost / reopened (docs/CONTACTS.md "Deal history").
    // Being added and being won are shown above already.
    const titles = new Map(rows.map((o) => [o.id, o.title]));
    for (const h of await dealHistory(tx, subAccountId, [...titles.keys()])) {
      if (h.kind === "created" || (h.kind === "status" && h.to === "Won")) continue;
      const title = titles.get(h.dealId)!;
      const line =
        h.kind === "stage" ? `Deal moved: ${title} · ${h.from} → ${h.to}`
        : h.kind === "pipeline" ? `Deal moved: ${title} · ${h.to}`
        : h.kind === "status" ? (h.to === "Open" ? `Deal reopened: ${title}` : `Deal ${h.to?.toLowerCase()}: ${title}`)
        : `Deal updated: ${title} · ${h.text}`;
      items.push({ id: h.id, kind: "deal", at: h.at, title: line, detail: null, by: h.by, href: "/opportunities" });
    }
  }
  if (want("payment")) {
    const rows = await tx
      .select({ id: orders.id, at: orders.paidAt, amount: orders.amount, refunded: orders.refundedAmount, status: orders.status, product: products.name })
      .from(orders)
      .leftJoin(products, eq(products.id, orders.productId))
      .where(and(mine(orders), eq(orders.contactId, contactId), isNotNull(orders.paidAt), inArray(orders.status, ["paid", "refunded"]), older(orders.paidAt)))
      .orderBy(desc(orders.paidAt))
      .limit(limit);
    for (const p of rows) {
      const refund = p.refunded > 0 ? ` (${p.refunded >= p.amount ? "refunded" : `${rupees(p.refunded)} refunded`})` : "";
      items.push({ id: p.id, kind: "payment", at: p.at!, title: `Paid ${rupees(p.amount)}${p.product ? ` for ${p.product}` : ""}${refund}`, detail: null, by: null, href: "/payments" });
    }
  }
  if (want("form")) {
    const rows = await tx
      .select({ id: formSubmissions.id, at: formSubmissions.createdAt, form: forms.name, formId: forms.id, answers: formSubmissions.answers, disqualified: formSubmissions.disqualified, aiCheck: formSubmissions.aiCheck, aiReasons: formSubmissions.aiReasons, shouldBe: formAiCorrections.shouldBe, correction: formAiCorrections.reason })
      .from(formSubmissions)
      .innerJoin(forms, eq(forms.id, formSubmissions.formId))
      .leftJoin(formAiCorrections, eq(formAiCorrections.submissionId, formSubmissions.id))
      .where(and(mine(formSubmissions), eq(formSubmissions.contactId, contactId), older(formSubmissions.createdAt)))
      .orderBy(desc(formSubmissions.createdAt))
      .limit(limit);
    for (const f of rows)
      items.push({
        id: f.id,
        kind: "form",
        at: f.at,
        title: `Filled in ${f.form}`,
        detail: null,
        by: null,
        href: `/forms/${f.formId}/submissions/${f.id}`,
        formId: f.formId,
        answers: f.answers.map((a) => {
          const files = formAnswerFiles(a);
          return {
            label: a.label,
            value: a.value,
            ...(files.length ? { files: files.map((x) => ({ name: x.name, path: x.path, size: x.size })) } : {}),
            ...(isSignatureValue(a.value) ? { signature: true } : {}),
          };
        }),
        disqualified: f.disqualified,
        ...(f.aiCheck ? { aiCheck: f.aiCheck, aiReasons: f.aiReasons, aiCorrected: f.shouldBe ? { shouldBe: f.shouldBe, reason: f.correction ?? "" } : null } : {}),
      });
  }
  if (want("automation")) {
    const rows = await tx
      .select({ id: workflowEnrollments.id, at: workflowEnrollments.enrolledAt, status: workflowEnrollments.status, name: workflows.name, workflowId: workflows.id })
      .from(workflowEnrollments)
      .innerJoin(workflows, eq(workflows.id, workflowEnrollments.workflowId))
      .where(and(mine(workflowEnrollments), eq(workflowEnrollments.contactId, contactId), older(workflowEnrollments.enrolledAt)))
      .orderBy(desc(workflowEnrollments.enrolledAt))
      .limit(limit);
    const label = { active: "running", completed: "finished", failed: "stopped with an error", cancelled: "stopped" } as Record<string, string>;
    for (const e of rows) items.push({ id: e.id, kind: "automation", at: e.at, title: `Added to automation: ${e.name}`, detail: `Now ${label[e.status] ?? e.status}`, by: null, href: `/automations/${e.workflowId}` });
  }

  return items
    .filter((i) => !before || i.at < before)
    .sort((a, b) => +b.at - +a.at || a.id.localeCompare(b.id))
    .slice(0, limit);
}

/**
 * How many items of each kind the contact's timeline has in all (the filter chips' counts on the contact page), read
 * as the person like the timeline itself. Deals count their history lines too; tasks count "done" as well as "added".
 */
export async function contactActivityCounts(tx: UserTx, subAccountId: string, contactId: string): Promise<Record<ActivityKind, number>> {
  const mine = <T extends { subAccountId: unknown }>(t: T) => eq(t.subAccountId as never, subAccountId);
  const n = async (q: Promise<{ n: number }[]>) => Number((await q)[0]?.n ?? 0);
  const message = await n(
    tx.select({ n: count() }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(and(mine(messages), eq(conversations.contactId, contactId), ne(messages.status, "cancelled"))),
  );
  const call = await n(tx.select({ n: count() }).from(contactCalls).where(and(mine(contactCalls), eq(contactCalls.contactId, contactId))));
  const note = await n(tx.select({ n: count() }).from(contactNotes).where(and(mine(contactNotes), eq(contactNotes.contactId, contactId))));
  const task = await n(
    tx.select({ n: sql<number>`count(*) + count(${contactTasks.completedAt})` }).from(contactTasks).where(and(mine(contactTasks), eq(contactTasks.contactId, contactId))),
  );
  const appointment = await n(tx.select({ n: count() }).from(appointments).where(and(mine(appointments), eq(appointments.contactId, contactId))));
  const deals = await tx
    .select({ id: opportunities.id, won: opportunities.wonAt })
    .from(opportunities)
    .where(and(mine(opportunities), eq(opportunities.contactId, contactId)));
  const history = deals.length ? (await dealHistory(tx, subAccountId, deals.map((d) => d.id))).filter((h) => h.kind !== "created" && !(h.kind === "status" && h.to === "Won")).length : 0;
  const deal = deals.length + deals.filter((d) => d.won).length + history;
  const payment = await n(
    tx.select({ n: count() }).from(orders).where(and(mine(orders), eq(orders.contactId, contactId), isNotNull(orders.paidAt), inArray(orders.status, ["paid", "refunded"]))),
  );
  const form = await n(tx.select({ n: count() }).from(formSubmissions).where(and(mine(formSubmissions), eq(formSubmissions.contactId, contactId))));
  const automation = await n(tx.select({ n: count() }).from(workflowEnrollments).where(and(mine(workflowEnrollments), eq(workflowEnrollments.contactId, contactId))));
  return { message, call, note, task, appointment, deal, payment, form, automation };
}
