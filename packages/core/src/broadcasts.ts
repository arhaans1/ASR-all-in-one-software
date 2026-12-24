import { clientOriginsForRun, textOnClientDomain } from "./client-origin";
import { assertNoPlaceholders } from "./placeholders";
import { broadcastRecipients, broadcasts, contacts, contactSmartLists, messagingChannels, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { contactWhere, textArray } from "./contacts";
import { cleanFilter } from "./contact-filter";
import { deliverMessage, type QueuedMessage } from "./conversations";
import { builtinEmailReady, getEmailSettings } from "./email-service";
import { designText, emailDesignSchema, fillDesign, isHtmlDesign, renderEmailText, type EmailDesign } from "./email-design";
import { cleanDesign } from "./email-html";
import { isPermissionDenied, UserFacingError } from "./errors";
import { accountMergeDetails, locationMergeFields, type AccountMergeDetails } from "./custom-values";
import { renderTemplate, type MergeContext } from "./merge-fields";
import { fillTriggerLinks, hasTriggerLinks, loadTriggerLinks } from "./trigger-links";
import type { TransportFactory } from "./messaging-providers";
import { planOf, queueLimit } from "./plans";
import { descNullsLast } from "./sql-order";

// ── Managing broadcasts (RLS) ───────────────────────────────────────────────────────────

const tagList = z.array(z.string().trim().min(1).max(50)).max(20);
export const broadcastTemplate = z.object({
  name: z.string().trim().regex(/^[a-z0-9_]{1,512}$/, "Pick an approved template"),
  language: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/),
  params: z.array(z.string().max(500)).max(20).default([]),
  header: z.string().max(500).default(""),
  urlButtons: z.array(z.object({ index: z.number().int().min(0).max(9), param: z.string().max(500) })).max(2).default([]),
});
/**
 * Who gets a broadcast: contacts with any of `tags` and none of `excludeTags`, optionally only those in a saved smart
 * list, or only those who didn't open (or click) an earlier email broadcast of this account (GHL's "resend to
 * non-openers").
 */
export const broadcastAudience = z
  .object({
    tags: tagList,
    excludeTags: tagList,
    smartListId: z.string().uuid().nullable().default(null),
    resend: z.object({ broadcastId: z.string().uuid(), who: z.enum(["not_opened", "not_clicked"]) }).nullable().default(null),
    /** Contacts ticked on the contacts list ("Send broadcast", GHL's bulk send), up to BULK_BROADCAST_MAX. */
    contactIds: z.array(z.string().uuid()).max(5000, "A broadcast can go to at most 5,000 picked contacts. Use tags or a smart list for more.").nullable().default(null),
  })
  .refine((a) => [a.smartListId, a.resend, a.contactIds].filter(Boolean).length <= 1, "Pick one of: a smart list, a resend or picked contacts.");
export type BroadcastAudience = z.infer<typeof broadcastAudience>;

/** At most this many ticked contacts go into one broadcast from the contacts list (the same cap as other bulk actions). */
export const BULK_BROADCAST_MAX = 5000;

/** The audience share an A/B test sends to (half get A, half B); 100 = everyone, with no winner phase. */
export const AB_TEST_PERCENTS = [10, 20, 30, 40, 50, 100] as const;
export const AB_TEST_WAIT_HOURS = [1, 2, 4, 8, 12, 24, 48, 72] as const;
/**
 * GHL's email A/B test: version B's subject (and, for plain-text emails, optionally its message; empty = the same as A).
 * `testPercent` of the audience gets A or B, half each; after `waitHours` the version with the higher open (or click)
 * rate goes to everyone else.
 */
export const broadcastAbTest = z.object({
  subject: z.string().trim().min(1, "Add the subject for version B").max(200),
  body: z.string().max(20_000).default(""),
  testPercent: z.number().int().refine((n) => (AB_TEST_PERCENTS as readonly number[]).includes(n), "Pick how much of the audience to test on").default(20),
  winnerBy: z.enum(["opens", "clicks"]).default("opens"),
  waitHours: z.number().int().min(1).max(72).default(4),
});
export type BroadcastAbTest = z.infer<typeof broadcastAbTest>;

export const broadcastInput = z.object({
  name: z.string().trim().min(1, "Name the broadcast").max(120),
  /** "email", or "whatsapp": an approved template through the official API. */
  channel: z.enum(["email", "whatsapp"]).default("email"),
  template: broadcastTemplate.nullable().default(null),
  subject: z.string().trim().max(200),
  body: z.string().max(20_000),
  /** Email: a designed (HTML) email; the text version is generated from it. */
  design: emailDesignSchema.nullable().default(null),
  /** Email: the saved email template the design started from ("Email opened or link clicked" triggers can filter by it). */
  templateId: z.string().uuid().nullable().default(null),
  audience: broadcastAudience,
  /** Email: an A/B test of two subject lines (and messages), or null. */
  abTest: broadcastAbTest.nullable().default(null),
});
export type BroadcastInput = z.input<typeof broadcastInput>;

export async function listBroadcasts(tx: UserTx, subAccountId: string) {
  return tx
    .select({ id: broadcasts.id, name: broadcasts.name, channel: broadcasts.channel, status: broadcasts.status, recipients: broadcasts.recipients, sentCount: broadcasts.sentCount, failedCount: broadcasts.failedCount, scheduledAt: broadcasts.scheduledAt, startedAt: broadcasts.startedAt, createdAt: broadcasts.createdAt })
    .from(broadcasts)
    .where(eq(broadcasts.subAccountId, subAccountId))
    .orderBy(descNullsLast(broadcasts.createdAt));
}

export async function getBroadcast(tx: UserTx, subAccountId: string, id: string) {
  const [b] = await tx.select().from(broadcasts).where(and(eq(broadcasts.subAccountId, subAccountId), eq(broadcasts.id, id)));
  if (!b) return null;
  const failed = await tx
    .select({ email: broadcastRecipients.email, error: broadcastRecipients.error, contactId: broadcastRecipients.contactId })
    .from(broadcastRecipients)
    .where(and(eq(broadcastRecipients.broadcastId, id), eq(broadcastRecipients.status, "failed")))
    .limit(50);
  return { ...b, failed };
}

export type BroadcastEmailStats = { sent: number; delivered: number; opened: number; clicked: number; bounced: number; unsubscribed: number };

/**
 * An email broadcast's results (GHL's campaign stats): emails that went out, were delivered, opened (first open), clicked
 * (first click), hard-bounced, and contacts who unsubscribed after it was sent. Opens and clicks come from the built-in
 * email service (docs/AMAZON_SES.md); emails sent through a connected mailbox only show sent. RLS applies.
 */
export async function broadcastEmailStats(tx: UserTx, subAccountId: string, id: string): Promise<BroadcastEmailStats> {
  const [r] = await tx.execute<BroadcastEmailStats>(sql`
    select count(*)::int as sent,
      count(*) filter (where m.status in ('delivered', 'read') or m.opened_at is not null)::int as delivered,
      count(m.opened_at)::int as opened,
      count(m.clicked_at)::int as clicked,
      count(*) filter (where m.error like 'Bounced:%')::int as bounced,
      count(*) filter (where c.unsubscribed_at >= m.created_at)::int as unsubscribed
    from public.broadcast_recipients br
    join public.messages m on m.id = br.message_id and m.channel = 'email'
    left join public.contacts c on c.id = br.contact_id
    where br.broadcast_id = ${id} and br.sub_account_id = ${subAccountId}`);
  return r ?? { sent: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, unsubscribed: 0 };
}

export type AbVariantStats = { variant: "a" | "b"; sent: number; opened: number; clicked: number; openRate: number; clickRate: number };

/**
 * An A/B test's results: emails sent to each version's test group, with first opens and clicks (the winner's later
 * sends to everyone else aren't counted, so the comparison stays fair), and how many still wait for the winner. RLS applies.
 */
export async function broadcastAbStats(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx.execute<{ variant: "a" | "b" | null; sent: number; opened: number; clicked: number; waiting: number }>(sql`
    select br.variant, count(*) filter (where br.status = 'sent')::int as sent,
      count(m.opened_at) filter (where br.status = 'sent')::int as opened,
      count(m.clicked_at) filter (where br.status = 'sent')::int as clicked,
      count(*) filter (where br.status = 'held')::int as waiting
    from public.broadcast_recipients br
    left join public.messages m on m.id = br.message_id
    where br.broadcast_id = ${id} and br.sub_account_id = ${subAccountId}
    group by br.variant`);
  const rate = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 10 : 0);
  const variants = (["a", "b"] as const).map((v): AbVariantStats => {
    const r = rows.find((x) => x.variant === v) ?? { sent: 0, opened: 0, clicked: 0 };
    return { variant: v, sent: r.sent, opened: r.opened, clicked: r.clicked, openRate: rate(r.opened, r.sent), clickRate: rate(r.clicked, r.sent) };
  });
  return { variants, waiting: rows.reduce((n, r) => n + r.waiting, 0) };
}

export async function createBroadcast(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, name: string) {
  try {
    const [row] = await tx
      .insert(broadcasts)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: broadcastInput.shape.name.parse(name), subject: "", body: "Hi {{contact.first_name | there}},\n\n", createdBy: scope.userId })
      .returning({ id: broadcasts.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can create broadcasts.");
    throw error;
  }
}

/**
 * GHL's bulk "Send email / WhatsApp" from the contacts list: a new draft broadcast whose audience is exactly these
 * contacts (the tag filters can still narrow it). Write the message, then send or schedule as usual. RLS applies.
 */
export async function createBroadcastForContacts(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, contactIds: string[], now = new Date()) {
  const ids = [...new Set(z.array(z.string().uuid()).parse(contactIds))];
  if (ids.length === 0) throw new UserFacingError("Tick at least one contact first.");
  if (ids.length > BULK_BROADCAST_MAX) throw new UserFacingError(`A broadcast can go to at most ${BULK_BROADCAST_MAX.toLocaleString("en-IN")} picked contacts. Use tags or a smart list for more.`);
  const when = now.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  try {
    const [row] = await tx
      .insert(broadcasts)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        name: `${ids.length.toLocaleString("en-IN")} picked ${ids.length === 1 ? "contact" : "contacts"} (${when})`,
        subject: "",
        body: "Hi {{contact.first_name | there}},\n\n",
        audience: { tags: [], excludeTags: [], smartListId: null, resend: null, contactIds: ids },
        createdBy: scope.userId,
      })
      .returning({ id: broadcasts.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can create broadcasts.");
    throw error;
  }
}

/**
 * GHL's "resend to non-openers": a new draft copy of a sent email broadcast (subject, design, text) for the people who
 * didn't open it, or didn't click a link in it. Change the subject before sending, if you like. RLS applies.
 */
export async function createResendBroadcast(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, broadcastId: string, who: "not_opened" | "not_clicked") {
  const [orig] = await tx.select().from(broadcasts).where(and(eq(broadcasts.subAccountId, scope.subAccountId), eq(broadcasts.id, broadcastId)));
  if (!orig || orig.channel !== "email" || !["sending", "sent"].includes(orig.status)) throw new UserFacingError("Only a sent email broadcast can be resent.");
  const suffix = who === "not_clicked" ? " (resend: didn't click)" : " (resend: didn't open)";
  try {
    const [row] = await tx
      .insert(broadcasts)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        name: `${orig.name.slice(0, 120 - suffix.length)}${suffix}`,
        channel: "email",
        subject: orig.subject,
        body: orig.body,
        design: orig.design,
        templateId: orig.templateId,
        audience: { tags: [], excludeTags: [], smartListId: null, resend: { broadcastId, who }, contactIds: null },
        createdBy: scope.userId,
      })
      .returning({ id: broadcasts.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can create broadcasts.");
    throw error;
  }
}

export async function saveBroadcast(tx: UserTx, subAccountId: string, id: string, input: z.input<typeof broadcastInput>) {
  const d = broadcastInput.parse(input);
  d.design = cleanDesign(d.design);
  if (d.design) d.body = renderEmailText(d.design) || " ";
  else d.templateId = null;
  if (d.channel !== "email") d.abTest = null;
  else if (d.abTest && d.design) d.abTest.body = ""; // designed emails test the subject line only
  const rows = await tx.update(broadcasts).set(d).where(and(eq(broadcasts.subAccountId, subAccountId), eq(broadcasts.id, id))).returning({ id: broadcasts.id });
  if (rows.length === 0) throw new UserFacingError("This broadcast can't be edited any more.");
}

/** A Postgres array literal of ids (from the database, or checked as uuids by the audience schema). */
const uuidList = (ids: string[]) => `{${ids.join(",")}}`;

/** At most this many contacts from a smart list or a resend (the tag filters still apply on top). */
export const BROADCAST_AUDIENCE_MAX = 200_000;

/**
 * The contacts a smart list, resend or picked-contacts audience picks, worked out as the signed-in person (RLS), or null for a tags-only
 * audience. A smart list that no longer exists, or a resend of a broadcast that isn't a sent email broadcast here, is an error.
 */
export async function audienceContactIds(tx: UserTx, subAccountId: string, input: z.input<typeof broadcastAudience>): Promise<string[] | null> {
  const audience = broadcastAudience.parse(input);
  if (audience.smartListId) {
    const [list] = await tx.select({ filter: contactSmartLists.filter }).from(contactSmartLists).where(and(eq(contactSmartLists.subAccountId, subAccountId), eq(contactSmartLists.id, audience.smartListId)));
    if (!list) throw new UserFacingError("That smart list no longer exists. Pick another audience.");
    const rows = await tx.select({ id: contacts.id }).from(contacts).where(contactWhere(subAccountId, cleanFilter(list.filter))).limit(BROADCAST_AUDIENCE_MAX + 1);
    if (rows.length > BROADCAST_AUDIENCE_MAX) throw new UserFacingError(`This smart list has more than ${BROADCAST_AUDIENCE_MAX.toLocaleString("en-IN")} contacts. Narrow it down first.`);
    return rows.map((r) => r.id);
  }
  if (audience.resend) {
    const [orig] = await tx.select({ channel: broadcasts.channel, status: broadcasts.status }).from(broadcasts).where(and(eq(broadcasts.subAccountId, subAccountId), eq(broadcasts.id, audience.resend.broadcastId)));
    if (!orig || orig.channel !== "email" || !["sending", "sent"].includes(orig.status)) throw new UserFacingError("The broadcast to resend isn't a sent email broadcast any more.");
    const missing = audience.resend.who === "not_clicked" ? sql`m.clicked_at is null` : sql`m.opened_at is null and m.clicked_at is null`;
    const rows = await tx.execute<{ id: string }>(sql`
      select br.contact_id as id from public.broadcast_recipients br
      join public.messages m on m.id = br.message_id
      where br.broadcast_id = ${audience.resend.broadcastId} and br.sub_account_id = ${subAccountId} and br.status = 'sent' and ${missing}
      limit ${BROADCAST_AUDIENCE_MAX}`);
    return rows.map((r) => r.id);
  }
  if (audience.contactIds) {
    // Only contacts still in this account (deleted ones drop out).
    if (audience.contactIds.length === 0) return [];
    const rows = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.subAccountId, subAccountId), sql`${contacts.id} = any(${uuidList(audience.contactIds)}::uuid[])`));
    return rows.map((r) => r.id);
  }
  return null;
}

/** How many contacts would receive it right now (email, not unsubscribed, matching tags, in the smart list or resend). */
export async function audienceSize(tx: UserTx, subAccountId: string, audience: z.input<typeof broadcastAudience>, channel: "email" | "whatsapp" = "email") {
  const ids = await audienceContactIds(tx, subAccountId, audience);
  if (ids && ids.length === 0) return 0;
  const tags = audience.tags.map((t) => t.toLowerCase());
  const exclude = audience.excludeTags.map((t) => t.toLowerCase());
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(contacts)
    .where(
      and(
        eq(contacts.subAccountId, subAccountId),
        ids ? sql`${contacts.id} = any(${uuidList(ids)}::uuid[])` : undefined,
        channel === "email" ? sql`${contacts.email} is not null and ${contacts.unsubscribedAt} is null and ${contacts.emailStatus} = 'ok'` : sql`length(regexp_replace(coalesce(${contacts.phone}, ''), '\D', '', 'g')) >= 8`,
        sql`not (${channel}::text = any(${contacts.dndChannels}))`,
        // WhatsApp groups (no email or phone by constraint) are never in a broadcast.
        sql`${contacts.waGroupJid} is null`,
        tags.length ? sql`exists (select 1 from unnest(${contacts.tags}) t where lower(t) = any(${textArray(tags)}))` : undefined,
        exclude.length ? sql`not exists (select 1 from unnest(${contacts.tags}) t where lower(t) = any(${textArray(exclude)}))` : undefined,
      ),
    );
  return row?.n ?? 0;
}

/** Throws a clear message when the account can't send this kind of broadcast yet. */
export async function assertSendingReady(tx: UserTx, subAccountId: string, kind: "email" | "whatsapp") {
  const builtin = kind === "email" && (await getEmailSettings(tx, subAccountId)).provider === "builtin_ses";
  if (builtin && !builtinEmailReady()) throw new UserFacingError("The built-in email service isn't switched on yet. Connect an email account under Conversations → Channels to send now.");
  const [channel] = builtin ? [{ id: null }] : await tx.select({ id: messagingChannels.id }).from(messagingChannels).where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, kind)));
  if (!channel) throw new UserFacingError(kind === "email" ? "Connect an email account under Conversations → Channels first." : "Connect the WhatsApp API under Conversations → Channels first.");
}

export async function startBroadcast(tx: UserTx, subAccountId: string, id: string, origin: string, scheduledAt: Date | null) {
  const [b] = await tx
    .select({ channel: broadcasts.channel, audience: broadcasts.audience, subject: broadcasts.subject, body: broadcasts.body, design: broadcasts.design, abTest: broadcasts.abTest })
    .from(broadcasts)
    .where(and(eq(broadcasts.subAccountId, subAccountId), eq(broadcasts.id, id)));
  const kind = b?.channel === "whatsapp" ? "whatsapp" : "email";
  // Copy that was never finished ("[EDIT]", "[Your name]", a template's [bracket placeholders]) never goes out.
  if (b && kind === "email") assertNoPlaceholders(b.subject, b.body, b.design, b.abTest);
  await assertSendingReady(tx, subAccountId, kind);
  if (scheduledAt && scheduledAt.getTime() < Date.now() - 60_000) throw new UserFacingError("Pick a time in the future.");
  const ids = b ? await audienceContactIds(tx, subAccountId, b.audience as z.input<typeof broadcastAudience>) : null;
  try {
    const [row] = await tx.execute<{ n: number }>(
      ids ? sql`select app.start_broadcast(${id}, ${origin}, ${scheduledAt?.toISOString() ?? null}::timestamptz, ${uuidList(ids)}::uuid[]) as n` : sql`select app.start_broadcast(${id}, ${origin}, ${scheduledAt?.toISOString() ?? null}::timestamptz) as n`,
    );
    if (!row?.n) throw new UserFacingError(kind === "email" ? "No contacts match this audience (contacts need an email and mustn't have unsubscribed)." : "No contacts match this audience (contacts need a phone number with a country code).");
    return row.n;
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "42501") throw new UserFacingError("Only admins can send broadcasts.");
    if (code === "22023") throw new UserFacingError(kind === "email" ? "Add a subject and message first." : "Pick an approved template first.");
    throw error;
  }
}

export async function cancelBroadcast(tx: UserTx, id: string) {
  await tx.execute(sql`select app.cancel_broadcast(${id})`);
}

export async function deleteBroadcast(tx: UserTx, subAccountId: string, id: string) {
  await tx.delete(broadcasts).where(and(eq(broadcasts.subAccountId, subAccountId), eq(broadcasts.id, id)));
}

// ── Runner (app_service) ────────────────────────────────────────────────────────────────

type Claimed = {
  id: string;
  broadcast_id: string;
  sub_account_id: string;
  contact_id: string;
  email: string;
  subject: string;
  body: string;
  origin: string | null;
  plan: string;
  contact: { first_name: string | null; last_name: string | null; email: string | null; phone: string | null; company_name: string | null; custom_fields: Record<string, unknown>; unsubscribed: boolean; dnd?: string[] };
  location_name: string;
  /** Business phone and address (app.account_merge_details), added before sending. */
  location_phone?: string | null;
  location_address?: string | null;
  custom_values: Record<string, string>;
  channel: "email" | "whatsapp";
  template: z.infer<typeof broadcastTemplate> | null;
};
type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

function ctxFor(r: Claimed, timeZone?: string): MergeContext {
  const c = r.contact;
  return {
    contact: { first_name: c.first_name ?? "", last_name: c.last_name ?? "", name: [c.first_name, c.last_name].filter(Boolean).join(" ") || c.email || "", email: c.email ?? "", phone: c.phone ?? "", company_name: c.company_name ?? "", ...Object.fromEntries(Object.entries(c.custom_fields ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : String(v ?? "")])) },
    custom_values: r.custom_values ?? {},
    location: locationMergeFields(r.location_name, r.location_phone, r.location_address),
    timeZone,
  };
}

/** Picks the winner of each A/B test that's due and releases the people waiting for it (jobs tick, before sending). */
export async function decideBroadcastTests(run: Runner, limit = 20) {
  return run((tx) => tx.execute<{ broadcast_id: string; winner: "a" | "b"; released: number }>(sql`select * from app.broadcast_ab_decide(${limit})`));
}

/** Sends the next batch of broadcast emails (called every minute by the jobs tick). */
export async function runBroadcasts(run: Runner, deps: { transport?: TransportFactory; fetch?: typeof fetch } = {}, limit = 60) {
  const batch = await run((tx) => tx.execute<Claimed>(sql`select * from app.claim_broadcast_batch(${limit})`));
  const result = { claimed: batch.length, sent: 0, failed: 0, skipped: 0 };
  const accounts = await accountMergeDetails(run, batch.map((r) => r.sub_account_id)).catch(() => new Map<string, AccountMergeDetails>());
  const zones = new Map([...accounts].map(([id, a]) => [id, a.timezone]));
  for (const r of batch) Object.assign(r, { location_phone: accounts.get(r.sub_account_id)?.phone, location_address: accounts.get(r.sub_account_id)?.address });
  // Designed emails: one read for the broadcasts in this batch.
  const ids = [...new Set(batch.map((r) => r.broadcast_id))];
  const designs = new Map<string, EmailDesign>();
  if (ids.length) {
    const rows = await run((tx) => tx.execute<{ id: string; design: unknown }>(sql`select * from app.broadcast_designs(${`{${ids.join(",")}}`}::uuid[])`));
    for (const row of rows) {
      const parsed = emailDesignSchema.safeParse(row.design);
      if (parsed.success) designs.set(row.id, parsed.data);
    }
  }
  const finish = (id: string, status: "sent" | "failed" | "skipped", error: string | null) =>
    run((tx) => tx.execute(sql`select app.finish_broadcast_recipient(${id}, ${status}, ${error})`));
  // {{trigger_link.<slug>}}: each recipient's own tracked link (links loaded once per client account).
  const linkCache = new Map<string, Map<string, string>>();
  const linksFor = async (r: Claimed, text: string) => {
    if (!hasTriggerLinks(text)) return new Map<string, string>();
    if (!linkCache.has(r.sub_account_id)) linkCache.set(r.sub_account_id, await run((tx) => loadTriggerLinks(tx, r.sub_account_id)).catch(() => new Map<string, string>()));
    return linkCache.get(r.sub_account_id)!;
  };
  // The recipients' links open on the client's own working domain, else the app's address.
  const originsFor = clientOriginsForRun(run);
  for (const r of batch) {
    const origins = await originsFor(r.sub_account_id, r.origin);
    const onDomain = (x: string) => textOnClientDomain(x, origins, r.sub_account_id);
    if ((r.contact.dnd ?? []).includes(r.channel === "whatsapp" ? "whatsapp" : "email")) {
      await finish(r.id, "skipped", "Do not disturb");
      result.skipped += 1;
      continue;
    }
    if (r.channel === "whatsapp") {
      try {
        const ctx = ctxFor(r, zones.get(r.sub_account_id));
        const t = broadcastTemplate.parse(r.template);
        const links = await linksFor(r, JSON.stringify(t));
        const fill = (x: string) => onDomain(renderTemplate(fillTriggerLinks(x, links, r.contact_id, origins.links), ctx));
        const template = { name: t.name, language: t.language, params: t.params.map(fill), header: t.header ? fill(t.header) : null, urlButtons: t.urlButtons.map((b) => ({ index: b.index, param: fill(b.param) })) };
        const body = `[Template ${t.name}] ${template.params.join(" · ")}`.trim();
        const messageId = await run(async (tx) => {
          const [row] = await tx.execute<{ id: string }>(sql`select app.broadcast_queue_message(${r.id}, ${""}, ${body}, ${planOf(r.plan).whatsapp}) as id`);
          return row!.id;
        });
        const status = await run((tx) => deliverMessage(tx, { messageId, subAccountId: r.sub_account_id, channel: "whatsapp", to: r.email, subject: null, body, template }, deps));
        await finish(r.id, status === "sent" ? "sent" : "failed", status === "sent" ? null : "Couldn't send (see the conversation)");
        result[status === "sent" ? "sent" : "failed"] += 1;
      } catch (error) {
        const code = (error as { cause?: { code?: string } }).cause?.code;
        await finish(r.id, "failed", code === "P0004" ? "Monthly WhatsApp limit reached on the current plan" : ((error as Error).message ?? "Failed").slice(0, 300));
        result.failed += 1;
      }
      continue;
    }
    if (r.contact.unsubscribed) {
      await finish(r.id, "skipped", "Unsubscribed");
      result.skipped += 1;
      continue;
    }
    try {
      const ctx = ctxFor(r, zones.get(r.sub_account_id));
      const design = designs.get(r.broadcast_id);
      const links = await linksFor(r, `${r.subject} ${r.body} ${design ? designText(design) : ""}`);
      const fill = (x: string) => onDomain(renderTemplate(fillTriggerLinks(x, links, r.contact_id, origins.links), ctx));
      const subject = fill(r.subject);
      const filled = design ? fillDesign(isHtmlDesign(design) ? { ...design, html: onDomain(design.html) } : design, fill) : undefined;
      const body = filled ? renderEmailText(filled) : fill(r.body).trimEnd();
      const messageId = await run(async (tx) => {
        const [row] = await tx.execute<{ id: string }>(sql`select app.broadcast_queue_message(${r.id}, ${subject}, ${body}, ${queueLimit(r.plan, "email")}) as id`);
        return row!.id;
      });
      // The unsubscribe footer, postal address and one-click headers are added when it's sent.
      const q: QueuedMessage = { messageId, subAccountId: r.sub_account_id, channel: "email", to: r.email, subject, body, marketing: { contactId: r.contact_id, origin: origins.links, publicOrigin: origins.links }, design: filled };
      const status = await run((tx) => deliverMessage(tx, q, deps));
      await finish(r.id, status === "sent" ? "sent" : "failed", status === "sent" ? null : "Couldn't send (see the conversation)");
      result[status === "sent" ? "sent" : "failed"] += 1;
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code;
      await finish(r.id, "failed", code === "P0004" ? "Monthly email limit reached on the current plan" : ((error as Error).message ?? "Failed").slice(0, 300));
      result.failed += 1;
    }
  }
  return result;
}
