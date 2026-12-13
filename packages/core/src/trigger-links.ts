/**
 * Trigger links: tracked links for emails and WhatsApp messages. Put {{trigger_link.<slug>}} in a
 * message; each contact gets their own signed copy (/l/<token>). A click is recorded, noted on the
 * contact, starts "Trigger link clicked" automations and redirects to the destination.
 */
import { saveConversionTracking } from "./conversion-tracking";
import type { TrackingValues } from "./tracking";
import { triggerLinkClicks, triggerLinks, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";

export const slugifyLink = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 49) || "link";

export const triggerLinkInput = z.object({
  name: z.string().trim().min(1, "Name the link").max(120),
  slug: z.string().trim().toLowerCase().max(49).default(""),
  destinationUrl: z
    .string()
    .trim()
    .max(2000)
    .refine((v) => /^https?:\/\/[^\s/?#]+\.[^\s/?#]+\S*$/i.test(v), "Use a full address starting with https://"),
});

export async function listTriggerLinks(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: triggerLinks.id,
      name: triggerLinks.name,
      slug: triggerLinks.slug,
      destinationUrl: triggerLinks.destinationUrl,
      createdAt: triggerLinks.createdAt,
      clicks: sql<number>`(select count(*)::int from ${triggerLinkClicks} k where k.link_id = trigger_links.id)`,
      people: sql<number>`(select count(distinct k.contact_id)::int from ${triggerLinkClicks} k where k.link_id = trigger_links.id)`,
    })
    .from(triggerLinks)
    .where(eq(triggerLinks.subAccountId, subAccountId))
    .orderBy(desc(triggerLinks.createdAt));
}

export async function createTriggerLink(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: z.input<typeof triggerLinkInput>) {
  const d = triggerLinkInput.parse(input);
  const slug = slugifyLink(d.slug || d.name);
  try {
    const [row] = await tx
      .insert(triggerLinks)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: d.name, slug, destinationUrl: d.destinationUrl, createdBy: scope.userId })
      .returning({ id: triggerLinks.id, slug: triggerLinks.slug });
    return row!;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can create trigger links.");
    if ((error as { cause?: { code?: string } }).cause?.code === "23505") throw new UserFacingError(`There's already a link called “${slug}”. Pick another name.`);
    throw error;
  }
}

export async function deleteTriggerLink(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx.delete(triggerLinks).where(and(eq(triggerLinks.subAccountId, subAccountId), eq(triggerLinks.id, id))).returning({ id: triggerLinks.id });
  if (!rows.length) throw new UserFacingError("Only admins can delete trigger links.");
}

// ── Signed per-contact links ────────────────────────────────────────────────────────────

function linkKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("trigger-link").digest();
}
const sign = (body: string) => createHmac("sha256", linkKey()).update(body).digest("base64url").slice(0, 16);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "<linkId>.<contactId | 0>.<signature>" */
export function triggerLinkToken(linkId: string, contactId: string | null) {
  const body = `${linkId}.${contactId ?? "0"}`;
  return `${body}.${sign(body)}`;
}
export function verifyTriggerLinkToken(token: string): { linkId: string; contactId: string | null } | null {
  const [linkId, contact, sig, ...rest] = token.split(".");
  if (!linkId || !contact || !sig || rest.length || !UUID.test(linkId) || (contact !== "0" && !UUID.test(contact))) return null;
  const expected = sign(`${linkId}.${contact}`);
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  return { linkId, contactId: contact === "0" ? null : contact };
}

/** The app's address for links in messages sent by background jobs (APP_URL). */
export const appOrigin = () => (process.env.APP_URL ?? "").trim().replace(/\/+$/, "") || null;

const LINK_TAG = /\{\{\s*trigger_link\.([a-z0-9][a-z0-9-]{0,48})\s*\}\}/g;
export const hasTriggerLinks = (text: string) => /\{\{\s*trigger_link\./.test(text);

/** Replaces {{trigger_link.<slug>}} with the contact's own link (unknown links become empty). */
export function fillTriggerLinks(text: string, links: Map<string, string>, contactId: string | null, origin: string | null) {
  if (!hasTriggerLinks(text)) return text;
  return text.replace(LINK_TAG, (_m, slug: string) => {
    const id = links.get(slug);
    return id && origin ? `${origin}/l/${triggerLinkToken(id, contactId)}` : "";
  });
}

// ── Server side (withService) ───────────────────────────────────────────────────────────

export async function loadTriggerLinks(tx: UserTx, subAccountId: string): Promise<Map<string, string>> {
  const rows = await tx.execute<{ id: string; slug: string }>(sql`select * from app.trigger_links_for(${subAccountId}::uuid)`);
  return new Map(rows.map((r) => [r.slug, r.id]));
}

/** A visitor opened /l/<token>: records the click and returns the destination (null if invalid). */
export async function clickTriggerLink(tx: UserTx, token: string, trackingFor?: (destination: string) => TrackingValues): Promise<string | null> {
  const t = verifyTriggerLinkToken(token);
  if (!t) return null;
  const [row] = await tx.execute<{ url: string | null }>(sql`select app.trigger_link_click(${t.linkId}::uuid, ${t.contactId}::uuid) as url`);
  const url = row?.url ?? null;
  if (!url || !/^https?:\/\//i.test(url)) return null;
  // The click is a touch for the contact (the destination's UTMs, this browser's IP and cookies).
  if (trackingFor) await saveConversionTracking(tx, "trigger_link", t.linkId, trackingFor(url), t.contactId);
  return url;
}

/** "Deal stuck in a stage" automations (app.run_stale_deal_triggers, 0327): open deals unchanged for X days. */
export async function runStaleDealTriggers(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>) {
  const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.run_stale_deal_triggers() as n`));
  return row?.n ?? 0;
}

/** "Member inactive for X days" automations (app.run_member_inactive_triggers, 0988): no portal visits or lessons for X days. */
export async function runMemberInactiveTriggers(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>) {
  const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.run_member_inactive_triggers() as n`));
  return row?.n ?? 0;
}

/** "Reached a community level" automations (app.run_level_reached_triggers, 0988): a member's points reach the level. */
export async function runLevelReachedTriggers(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>) {
  const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.run_level_reached_triggers() as n`));
  return row?.n ?? 0;
}

/** "Task due" automations (app.run_task_due_triggers, 0338): open tasks due in X minutes (or now). */
export async function runTaskDueTriggers(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>) {
  const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.run_task_due_triggers() as n`));
  return row?.n ?? 0;
}

/** "Scheduler" automations (app.run_schedule_triggers, 0339): daily, weekly or monthly at a time, for all contacts or tagged ones. */
export async function runScheduleTriggers(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>) {
  const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.run_schedule_triggers() as n`));
  return row?.n ?? 0;
}

/** "Checkout abandoned" automations (app.run_abandoned_checkout_triggers, 0330): details filled in, not paid in X minutes. */
export async function runAbandonedCheckoutTriggers(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>) {
  const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.run_abandoned_checkout_triggers() as n`));
  return row?.n ?? 0;
}

/** "Invoice overdue" automations (app.run_invoice_overdue_triggers, 0331): sent invoices unpaid X days after their due date. */
export async function runInvoiceOverdueTriggers(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>) {
  const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.run_invoice_overdue_triggers() as n`));
  return row?.n ?? 0;
}

/** Date reminders: enrolls contacts whose date field is due today (run from the jobs tick). */
export async function runDateTriggers(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>) {
  const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.run_date_triggers() as n`));
  return row?.n ?? 0;
}
