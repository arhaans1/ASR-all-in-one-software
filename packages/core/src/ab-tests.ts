import { pageAbTests, pages, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { getPage, getPublishedPage, type PublishedPage } from "./pages";
import { isHtmlPage, parsePageContent } from "./page-schema";

/**
 * Split tests (A/B tests) on published pages, docs/FUNNELS.md "A/B tests". Visitors to a page's address
 * are split between the page (A) and a variant page (B) at that same address; each visitor keeps the
 * variant they first saw. Conversions are the visitor's form submissions and webinar registrations
 * (opt-ins), bookings and paid orders after that first view, matched by the first-party visitor id
 * those records carry.
 */

export const AB_GOALS = [
  { key: "opt_in", label: "Opt-ins", description: "Form submissions and webinar registrations" },
  { key: "booking", label: "Bookings", description: "Appointments booked" },
  { key: "purchase", label: "Sales", description: "Paid orders" },
] as const;
export type AbGoal = (typeof AB_GOALS)[number]["key"];
export type AbVariant = "a" | "b";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Scope = { agencyId: string; subAccountId: string; userId: string };

export const abTestInput = z.object({
  pageId: z.string().uuid(),
  variantPageId: z.string().uuid("Pick the page to test against"),
  splitPercent: z.coerce.number().int().min(1, "Between 1% and 99%").max(99, "Between 1% and 99%").default(50),
  goal: z.enum(["opt_in", "booking", "purchase"]).default("opt_in"),
});

function rethrow(error: unknown): never {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  if (isPermissionDenied(error)) throw new UserFacingError("You need permission to publish pages to run split tests.");
  if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
  if (cause?.code === "23505") throw new UserFacingError("This page already has a running split test.");
  throw error;
}

export type AbTest = {
  id: string;
  pageId: string;
  variantPageId: string;
  variantTitle: string;
  variantSlug: string;
  variantPublished: boolean;
  splitPercent: number;
  goal: AbGoal;
  status: "running" | "ended";
  winner: AbVariant | null;
  startedAt: Date;
  endedAt: Date | null;
};

/** The page's split tests, newest first (the running one, if any, comes first). */
export async function listAbTests(tx: UserTx, subAccountId: string, pageId: string): Promise<AbTest[]> {
  const rows = await tx
    .select({
      id: pageAbTests.id,
      pageId: pageAbTests.pageId,
      variantPageId: pageAbTests.variantPageId,
      variantTitle: pages.title,
      variantSlug: pages.slug,
      variantPublished: sql<boolean>`${pages.publishedContent} is not null`,
      splitPercent: pageAbTests.splitPercent,
      goal: pageAbTests.goal,
      status: pageAbTests.status,
      winner: pageAbTests.winner,
      startedAt: pageAbTests.startedAt,
      endedAt: pageAbTests.endedAt,
    })
    .from(pageAbTests)
    .innerJoin(pages, eq(pages.id, pageAbTests.variantPageId))
    .where(and(eq(pageAbTests.subAccountId, subAccountId), eq(pageAbTests.pageId, pageId)))
    .orderBy(sql`${pageAbTests.status} = 'running' desc`, desc(pageAbTests.startedAt));
  return rows as AbTest[];
}

/** Pages that are the variant (B) of a running test: page id → the tested page's id. */
export async function runningVariantPages(tx: UserTx, subAccountId: string): Promise<Map<string, string>> {
  const rows = await tx
    .select({ variant: pageAbTests.variantPageId, page: pageAbTests.pageId })
    .from(pageAbTests)
    .where(and(eq(pageAbTests.subAccountId, subAccountId), eq(pageAbTests.status, "running")));
  return new Map(rows.map((r) => [r.variant, r.page]));
}

/** Starts a split test on a page against another page of the same kind. */
export async function startAbTest(tx: UserTx, scope: Scope, raw: unknown): Promise<string> {
  const input = abTestInput.parse(raw);
  if (input.pageId === input.variantPageId) throw new UserFacingError("Pick a different page as the variant.");
  try {
    const [row] = await tx
      .insert(pageAbTests)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, pageId: input.pageId, variantPageId: input.variantPageId, splitPercent: input.splitPercent, goal: input.goal, createdBy: scope.userId })
      .returning({ id: pageAbTests.id });
    return row!.id;
  } catch (error) {
    rethrow(error);
  }
}

/** Changes a running test's split or goal (visitors already split keep their variant). */
export async function updateAbTest(tx: UserTx, subAccountId: string, testId: string, raw: { splitPercent: unknown; goal: unknown }) {
  const input = abTestInput.pick({ splitPercent: true, goal: true }).parse(raw);
  try {
    const rows = await tx
      .update(pageAbTests)
      .set(input)
      .where(and(eq(pageAbTests.subAccountId, subAccountId), eq(pageAbTests.id, testId), eq(pageAbTests.status, "running")))
      .returning({ id: pageAbTests.id });
    if (!rows.length) throw new UserFacingError("That test isn't running any more.");
  } catch (error) {
    rethrow(error);
  }
}

/**
 * Ends a test: everyone sees page A again. With `promote` and B as the winner, B's content (draft and
 * live) is copied into page A, which keeps its address, funnel step and tracking code.
 */
export async function endAbTest(tx: UserTx, subAccountId: string, testId: string, winner: AbVariant | null, promote = false) {
  try {
    const [t] = await tx
      .update(pageAbTests)
      .set({ status: "ended", winner, endedAt: new Date() })
      .where(and(eq(pageAbTests.subAccountId, subAccountId), eq(pageAbTests.id, testId), eq(pageAbTests.status, "running")))
      .returning({ pageId: pageAbTests.pageId, variantPageId: pageAbTests.variantPageId });
    if (!t) throw new UserFacingError("That test isn't running any more.");
    if (promote && winner === "b") await copyVariantIntoPage(tx, subAccountId, t.variantPageId, t.pageId);
  } catch (error) {
    rethrow(error);
  }
}

const CODE_KEYS = sql`array['headCode', 'bodyCode']`;

/** B's sections or HTML into A (draft and, when B is live, the live page too); A's own code stays. */
async function copyVariantIntoPage(tx: UserTx, subAccountId: string, fromId: string, toId: string) {
  const rows = await tx.execute<{ id: string }>(sql`
    update public.pages a set
      content = (b.content - ${CODE_KEYS}::text[]) || jsonb_strip_nulls(jsonb_build_object('headCode', a.content -> 'headCode', 'bodyCode', a.content -> 'bodyCode')),
      published_content = case when b.published_content is null then a.published_content
        else (b.published_content - ${CODE_KEYS}::text[]) || jsonb_strip_nulls(jsonb_build_object('headCode', a.published_content -> 'headCode', 'bodyCode', a.published_content -> 'bodyCode')) end,
      published_at = case when b.published_content is null then a.published_at else now() end
    from public.pages b
    where a.id = ${toId} and a.sub_account_id = ${subAccountId} and b.id = ${fromId} and b.sub_account_id = ${subAccountId}
    returning a.id`);
  if (!rows.length) throw new UserFacingError("The variant page no longer exists.");
}

/**
 * Makes variant B: a draft copy of the page ("<title> (B)", address "<slug>-b"), without the page's own
 * tracking code (page A's is used while B is shown at A's address).
 */
export async function duplicatePageAsVariant(tx: UserTx, scope: Scope, pageId: string): Promise<{ id: string; slug: string }> {
  const page = await getPage(tx, scope.subAccountId, pageId);
  if (!page) throw new UserFacingError("That page no longer exists.");
  const { headCode: _h, bodyCode: _b, ...content } = page.content;
  const base = `${page.slug.slice(0, 58)}-b`;
  const taken = new Set(
    (await tx.select({ slug: pages.slug }).from(pages).where(and(eq(pages.subAccountId, scope.subAccountId), sql`${pages.slug} like ${`${base}%`}`))).map((r) => r.slug),
  );
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${page.slug.slice(0, 55)}-b${n}`;
  const title = `${page.title.slice(0, 110)} (B)`;
  try {
    const [row] = await tx
      .insert(pages)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, title, slug, content: parsePageContent(content), createdBy: scope.userId })
      .returning({ id: pages.id, slug: pages.slug });
    return row!;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to pages here.");
    throw error;
  }
}

// ── Results ──────────────────────────────────────────────────────────────────────────────────

export type AbVariantResult = { visitors: number; optIns: number; bookings: number; buyers: number; revenue: Record<string, number> };
export type AbResults = { a: AbVariantResult; b: AbVariantResult };

const empty = (): AbVariantResult => ({ visitors: 0, optIns: 0, bookings: 0, buyers: 0, revenue: {} });

/**
 * Each variant's visitors and how many of them converted (each visitor counts once per kind) between
 * their first view and the end of the test. Revenue is paid orders net of refunds, per currency. Read
 * as the signed-in person, so conversions in modules they can't open (e.g. payments) aren't counted.
 */
export async function abTestResults(tx: UserTx, subAccountId: string, testId: string): Promise<AbResults> {
  const out: AbResults = { a: empty(), b: empty() };
  if (!UUID.test(testId)) return out;
  const rows = await tx.execute<{ variant: AbVariant; visitors: number; opt_ins: number; bookings: number; buyers: number }>(sql`
    with t as (select id, sub_account_id, coalesce(ended_at, now()) as until from public.page_ab_tests where id = ${testId} and sub_account_id = ${subAccountId}),
    v as (select x.variant, x.visitor_id::text as vid, x.created_at, t.sub_account_id as sub, t.until from public.page_ab_visits x join t on t.id = x.test_id)
    select v.variant, count(*)::int as visitors,
      count(*) filter (where
        exists (select 1 from public.form_submissions s where (s.tracking ->> 'visitor_id') = v.vid and s.sub_account_id = v.sub and s.created_at between v.created_at and v.until)
        or exists (select 1 from public.webinar_registrations r where (r.tracking ->> 'visitor_id') = v.vid and r.sub_account_id = v.sub and r.registered_at between v.created_at and v.until)
        or exists (select 1 from public.contacts c where (c.custom_fields ->> 'visitor_id') = v.vid and c.sub_account_id = v.sub and c.created_at between v.created_at and v.until))::int as opt_ins,
      count(*) filter (where exists (select 1 from public.appointments a where (a.tracking ->> 'visitor_id') = v.vid and a.sub_account_id = v.sub and a.created_at between v.created_at and v.until))::int as bookings,
      count(*) filter (where exists (select 1 from public.orders o where (o.tracking ->> 'visitor_id') = v.vid and o.sub_account_id = v.sub and o.status in ('paid', 'refunded') and o.paid_at between v.created_at and v.until))::int as buyers
    from v group by v.variant`);
  for (const r of rows) Object.assign(out[r.variant], { visitors: r.visitors, optIns: r.opt_ins, bookings: r.bookings, buyers: r.buyers });
  const money = await tx.execute<{ variant: AbVariant; currency: string; amount: number }>(sql`
    with t as (select id, sub_account_id, coalesce(ended_at, now()) as until from public.page_ab_tests where id = ${testId} and sub_account_id = ${subAccountId})
    select x.variant, o.currency, sum(o.amount - o.refunded_amount)::int as amount
    from public.page_ab_visits x join t on t.id = x.test_id
    join public.orders o on (o.tracking ->> 'visitor_id') = x.visitor_id::text and o.sub_account_id = t.sub_account_id
      and o.status in ('paid', 'refunded') and o.paid_at between x.created_at and t.until
    group by x.variant, o.currency`);
  for (const m of money) out[m.variant].revenue[m.currency] = m.amount;
  return out;
}

export const goalCount = (r: AbVariantResult, goal: AbGoal) => (goal === "opt_in" ? r.optIns : goal === "booking" ? r.bookings : r.buyers);

/** Visitors each variant needs before a result is called. */
export const AB_MIN_VISITORS = 100;

/** Standard normal cumulative distribution (Abramowitz and Stegun 7.1.26, error under 1.5e-7). */
function normalCdf(z: number) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

export type AbVerdict = {
  rateA: number;
  rateB: number;
  /** B's conversion rate relative to A's (0.25 = 25% better), null when A has none. */
  lift: number | null;
  /** How sure we are the two really differ (two-proportion z-test, 0 to 1). */
  confidence: number;
  /** The leader once each variant has enough visitors and confidence is at least 95%. */
  winner: AbVariant | null;
  enoughData: boolean;
};

/** Compares the goal's conversion rates of A and B. */
export function abVerdict(a: { visitors: number; conversions: number }, b: { visitors: number; conversions: number }): AbVerdict {
  const rateA = a.visitors ? a.conversions / a.visitors : 0;
  const rateB = b.visitors ? b.conversions / b.visitors : 0;
  const lift = rateA > 0 ? (rateB - rateA) / rateA : null;
  let confidence = 0;
  if (a.visitors && b.visitors) {
    const pooled = (a.conversions + b.conversions) / (a.visitors + b.visitors);
    const se = Math.sqrt(pooled * (1 - pooled) * (1 / a.visitors + 1 / b.visitors));
    if (se > 0) confidence = Math.max(0, 2 * normalCdf(Math.abs(rateB - rateA) / se) - 1);
  }
  const enoughData = a.visitors >= AB_MIN_VISITORS && b.visitors >= AB_MIN_VISITORS;
  const winner = enoughData && confidence >= 0.95 && rateA !== rateB ? (rateB > rateA ? "b" : "a") : null;
  return { rateA, rateB, lift, confidence, winner, enoughData };
}

// ── Visitors ─────────────────────────────────────────────────────────────────────────────────

/**
 * For visitors (withAnon): the published page at an address, or its split test's variant B when this
 * visitor is in B. B keeps page A's id (so its forms, tracking, Meta events and funnel are page A's) and
 * page A's own tracking code; its sections or HTML and SEO are B's. No visitor id (robots, prefetches): page A.
 */
export async function getPublishedPageForVisitor(tx: UserTx, subAccountId: string, slug: string, visitorId: string | null | undefined): Promise<(PublishedPage & { abVariant: AbVariant | null }) | null> {
  const page = await getPublishedPage(tx, subAccountId, slug);
  if (!page) return null;
  if (!visitorId || !UUID.test(visitorId)) return { ...page, abVariant: null };
  const [r] = await tx.execute<{ v: { test_id: string; variant: AbVariant; slug: string | null } | null }>(sql`select app.page_ab_variant(${page.id}::uuid, ${visitorId}::uuid) as v`);
  const v = r?.v;
  if (!v) return { ...page, abVariant: null };
  if (v.variant !== "b" || !v.slug) return { ...page, abVariant: "a" };
  const b = await getPublishedPage(tx, subAccountId, v.slug, { valuesPageId: page.id });
  if (!b || isHtmlPage(b.content) !== isHtmlPage(page.content)) return { ...page, abVariant: "a" };
  const { headCode: _h, bodyCode: _b, ...bContent } = b.content;
  return { ...page, content: { ...bContent, headCode: page.content.headCode, bodyCode: page.content.bodyCode }, afterBooking: b.afterBooking, afterBookingPage: b.afterBookingPage, abVariant: "b" };
}
