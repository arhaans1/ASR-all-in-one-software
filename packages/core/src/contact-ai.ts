/**
 * "Summarise with AI" on a contact (GHL's AI contact / conversation summary): reads what the person can see about the
 * contact (details, tags, notes, recent messages, deals, appointments, tasks and orders, all as the person, so
 * row-level security decides), and the account's own AI key (billed to the client) writes a short summary and a
 * suggested next step. Nothing is saved unless the person adds it as a note. Docs: docs/CONTACTS.md "Summarise with AI".
 */
import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { createAiClient, type AiClient, type AiCredential } from "./ai";
import { contactDisplayName, getContact } from "./contacts";
import { isPermissionDenied, UserFacingError } from "./errors";
import { prepareAiRequest, recordAiUsage } from "./page-ai";

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Scope = { agencyId: string; subAccountId: string };
export type ContactAiDeps = { ai?: (credential: AiCredential) => AiClient };

const MAX_MESSAGES = 30;
const clip = (s: string | null | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

type Rows<T> = T[];

/** Everything the person can see about the contact, as plain lines for the prompt (exported for tests). */
export async function contactAiContext(tx: UserTx, subAccountId: string, contactId: string) {
  const c = await getContact(tx, subAccountId, contactId);
  if (!c) throw new UserFacingError("Contact not found.");
  // Row-level security filters each part: what the person can't see is simply not there.
  const q = async <T>(query: ReturnType<typeof sql>): Promise<Rows<T>> => (await tx.execute(query)) as unknown as Rows<T>;
  const [notes, msgs, deals, appts, tasks, orders] = await Promise.all([
    q<{ body: string; created_at: string }>(sql`select body, created_at from public.contact_notes where sub_account_id = ${subAccountId} and contact_id = ${contactId} order by created_at desc limit 15`),
    q<{ direction: string; channel: string; subject: string | null; body: string; created_at: string }>(
      sql`select m.direction, m.channel, m.subject, m.body, m.created_at from public.messages m join public.conversations cv on cv.id = m.conversation_id
          where m.sub_account_id = ${subAccountId} and cv.contact_id = ${contactId} order by m.created_at desc limit ${MAX_MESSAGES}`,
    ),
    q<{ title: string; status: string; value: string; currency: string; stage: string | null; pipeline: string | null; lost_reason: string | null; updated_at: string }>(
      sql`select o.title, o.status::text as status, o.value::text as value, o.currency, s.name as stage, p.name as pipeline, o.lost_reason, o.updated_at
          from public.opportunities o left join public.pipeline_stages s on s.id = o.stage_id left join public.pipelines p on p.id = o.pipeline_id
          where o.sub_account_id = ${subAccountId} and o.contact_id = ${contactId} order by o.updated_at desc limit 10`,
    ),
    q<{ starts_at: string; status: string; calendar: string | null }>(
      sql`select a.starts_at, a.status, cal.name as calendar from public.appointments a left join public.calendars cal on cal.id = a.calendar_id
          where a.sub_account_id = ${subAccountId} and a.contact_id = ${contactId} order by a.starts_at desc limit 10`,
    ),
    q<{ title: string; status: string; due_at: string | null }>(sql`select title, status, due_at from public.contact_tasks where sub_account_id = ${subAccountId} and contact_id = ${contactId} order by created_at desc limit 10`),
    q<{ product_name: string; amount: number; currency: string; status: string; created_at: string }>(
      sql`select product_name, amount, currency, status, created_at from public.orders where sub_account_id = ${subAccountId} and contact_id = ${contactId} and status in ('paid', 'refunded') order by created_at desc limit 10`,
    ),
  ]);
  const name = contactDisplayName(c);
  const lines = [
    `Name: ${name}`,
    c.companyName ? `Company: ${c.companyName}` : "",
    c.source ? `Source: ${c.source}` : "",
    `Added: ${day(c.createdAt)}`,
    c.tags.length ? `Tags: ${c.tags.join(", ")}` : "",
    `Lead score: ${c.leadScore}`,
    c.dndChannels.length ? `Do not disturb on: ${c.dndChannels.join(", ")}` : "",
  ].filter(Boolean);
  const section = (title: string, items: string[]) => (items.length ? `\n${title}:\n${items.map((i) => `- ${i}`).join("\n")}` : "");
  const text = [
    lines.join("\n"),
    section("Deals", deals.map((d) => `${day(d.updated_at)} ${clip(d.title, 120)}: ${d.status}${d.stage ? `, stage ${d.stage}` : ""}${d.pipeline ? ` (${d.pipeline})` : ""}, ${d.currency} ${d.value}${d.lost_reason ? `, lost because: ${clip(d.lost_reason, 200)}` : ""}`)),
    section("Paid orders", orders.map((o) => `${day(o.created_at)} ${clip(o.product_name, 120)}: ${o.currency} ${(o.amount / 100).toFixed(2)} (${o.status})`)),
    section("Appointments", appts.map((a) => `${day(a.starts_at)} ${a.calendar ?? "Appointment"}: ${a.status}`)),
    section("Tasks", tasks.map((t) => `${clip(t.title, 160)}: ${t.status}${t.due_at ? `, due ${day(t.due_at)}` : ""}`)),
    section("Team notes (newest first)", notes.map((n) => `${day(n.created_at)} ${clip(n.body, 600)}`)),
    section(
      "Messages (oldest first)",
      [...msgs].reverse().map((m) => `${day(m.created_at)} ${m.channel === "note" ? "Team note" : m.direction === "inbound" ? "Contact" : "Team"} (${m.channel})${m.subject ? ` [${clip(m.subject, 120)}]` : ""}: ${clip(m.body, 500)}`),
    ),
  ].join("\n");
  return { name, text, empty: !deals.length && !orders.length && !appts.length && !tasks.length && !notes.length && !msgs.length };
}

const aiSchema = z.object({ summary: z.string().max(3000), next_step: z.string().max(1000) });

/** The instructions (exported for tests). */
export function contactAiPrompt(business: string, ctx: { text: string }) {
  const system = `You help a team member at ${business} get up to speed on one contact (a lead or customer) in their CRM before they reach out.

Write:
- "summary": 3 to 6 short lines (each starting "- "): who they are, what they've bought or booked, where any deal stands, what they last asked or said and when, and anything open (unanswered message, overdue task, no-show). Most important first.
- "next_step": one specific, practical suggestion for what the team should do next and why, in one or two sentences.

Use only the facts given. Don't guess at anything not there; if there's little to go on, say so plainly. Plain words, no markdown headings. Dates as given. Write in English unless the messages are mostly in another language.`;
  return { system, prompt: `Contact record:\n${ctx.text}` };
}

/** "Summarise with AI": a short summary and a next step for the contact. Nothing is saved. */
export async function summarizeContact(run: Runner, scope: Scope, contactId: string, deps: ContactAiDeps = {}) {
  const { credential, brand, ctx } = await run(async (tx) => {
    let prepared;
    try {
      prepared = await prepareAiRequest(tx, scope);
    } catch (error) {
      if (isPermissionDenied(error)) throw new UserFacingError("Summaries use the account's AI key, which needs access to Funnels & Websites. Ask an admin.");
      throw error;
    }
    return { ...prepared, ctx: await contactAiContext(tx, scope.subAccountId, contactId) };
  });
  const ai = deps.ai ? deps.ai(credential) : createAiClient(credential);
  const { system, prompt } = contactAiPrompt(brand.businessName, ctx);
  const out = await ai.generate({ system, prompt, schema: aiSchema, name: "contact_summary" });
  await run((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "contact_summary", inputTokens: out.inputTokens, outputTokens: out.outputTokens }));
  const summary = out.data.summary.trim();
  if (!summary) throw new UserFacingError("The AI didn't write a summary. Try again.");
  return { summary, nextStep: out.data.next_step.trim() };
}
