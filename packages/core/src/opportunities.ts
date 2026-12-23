import { contactNotes, contacts, opportunities, pipelineStages, pipelines, products, profiles, type UserTx } from "@asr/db";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { CustomFieldChanges } from "./contacts";
import type { DateRangeValue } from "./date-range";
import { isForeignKeyViolation, UserFacingError } from "./errors";
import { dateFilterWhere } from "./report-window";

export const opportunityInput = z.object({
  pipelineId: z.uuid(),
  stageId: z.uuid(),
  contactId: z.uuid("Pick a contact"),
  title: z.string().trim().min(1, "Give the deal a name").max(200),
  value: z.coerce.number().min(0).max(1e12).default(0),
  currency: z.string().trim().length(3).toUpperCase().default("INR"),
  /** The product the deal is for: a value of 0 takes its price (and currency). Not stored on the deal. */
  productId: z.union([z.literal(""), z.uuid()]).optional(),
});

export const opportunityStatusInput = z.enum(["open", "won", "lost", "abandoned"]);

export async function listPipelines(tx: UserTx, subAccountId: string) {
  return tx
    .select({ id: pipelines.id, name: pipelines.name, allowDuplicateDeals: pipelines.allowDuplicateDeals })
    .from(pipelines)
    .where(eq(pipelines.subAccountId, subAccountId))
    .orderBy(asc(pipelines.createdAt));
}

export type DealStatus = "open" | "won" | "lost" | "abandoned";

export type BoardDeal = {
  id: string;
  stageId: string;
  title: string;
  value: number;
  currency: string;
  status: DealStatus;
  lostReason: string | null;
  customFields: Record<string, unknown>;
  contactId: string;
  contactName: string;
  contactEmail: string | null;
  contactPhone: string | null;
  companyName: string | null;
  tags: string[];
  source: string | null;
  ownerName: string | null;
  /** Notes on the contact (0 when the person can't see contacts). */
  noteCount: number;
  createdAt: Date;
  updatedAt: Date;
};

export type BoardStage = {
  id: string;
  name: string;
  total: number;
  opportunities: BoardDeal[];
};

/** A pipeline as kanban columns: stages in order, each with its deals of the given status. */
export async function getBoard(
  tx: UserTx,
  subAccountId: string,
  pipelineId: string,
  status: DealStatus = "open",
  /** Only deals added in these dates (the account's time zone). */
  added?: DateRangeValue,
): Promise<BoardStage[]> {
  const stages = await tx
    .select({ id: pipelineStages.id, name: pipelineStages.name })
    .from(pipelineStages)
    .where(and(eq(pipelineStages.subAccountId, subAccountId), eq(pipelineStages.pipelineId, pipelineId)))
    .orderBy(asc(pipelineStages.position), asc(pipelineStages.createdAt));

  const deals = await tx
    .select({
      id: opportunities.id,
      stageId: opportunities.stageId,
      title: opportunities.title,
      value: opportunities.value,
      currency: opportunities.currency,
      status: opportunities.status,
      lostReason: opportunities.lostReason,
      customFields: opportunities.customFields,
      createdAt: opportunities.createdAt,
      updatedAt: opportunities.updatedAt,
      contactId: opportunities.contactId,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      phone: contacts.phone,
      companyName: contacts.companyName,
      tags: contacts.tags,
      source: contacts.source,
      ownerName: sql<string | null>`coalesce(nullif(${profiles.fullName}, ''), ${profiles.email})`,
      noteCount: sql<number>`(select count(*)::int from ${contactNotes} n where n.contact_id = opportunities.contact_id)`,
    })
    .from(opportunities)
    .leftJoin(contacts, eq(contacts.id, opportunities.contactId))
    .leftJoin(profiles, eq(profiles.id, opportunities.ownerUserId))
    .where(
      and(
        eq(opportunities.subAccountId, subAccountId),
        eq(opportunities.pipelineId, pipelineId),
        eq(opportunities.status, status),
        ...dateFilterWhere(subAccountId, opportunities.createdAt, added),
      ),
    )
    .orderBy(desc(opportunities.updatedAt));

  return stages.map((stage) => {
    const inStage = deals.filter((d) => d.stageId === stage.id);
    return {
      ...stage,
      total: inStage.reduce((sum, d) => sum + Number(d.value), 0),
      opportunities: inStage.map((d) => ({
        id: d.id,
        stageId: d.stageId,
        title: d.title,
        value: Number(d.value),
        currency: d.currency,
        status: d.status,
        lostReason: d.lostReason,
        customFields: d.customFields,
        contactId: d.contactId,
        contactName: [d.firstName, d.lastName].filter(Boolean).join(" ") || d.email || "Contact",
        contactEmail: d.email,
        contactPhone: d.phone,
        companyName: d.companyName,
        tags: d.tags ?? [],
        source: d.source,
        ownerName: d.ownerName,
        noteCount: Number(d.noteCount ?? 0),
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
      })),
    };
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One deal's editable details (null when the person can't see it), for changing some fields and keeping the rest. */
export async function getOpportunity(tx: UserTx, subAccountId: string, dealId: string) {
  if (!UUID.test(dealId)) return null;
  const [row] = await tx
    .select({
      id: opportunities.id,
      title: opportunities.title,
      value: opportunities.value,
      contactId: opportunities.contactId,
      status: opportunities.status,
      lostReason: opportunities.lostReason,
      pipelineId: opportunities.pipelineId,
      stageId: opportunities.stageId,
    })
    .from(opportunities)
    .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.id, dealId)));
  return row ?? null;
}

/** Where a deal is (its pipeline and status), to open it from a link (`?deal=`); null when the person can't see it. */
export async function dealLocation(tx: UserTx, subAccountId: string, dealId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(dealId)) return null;
  const [row] = await tx
    .select({ pipelineId: opportunities.pipelineId, status: opportunities.status })
    .from(opportunities)
    .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.id, dealId)));
  return row ?? null;
}

/**
 * The board of the given pipeline, or of the account's first pipeline when none (or not an id) is given, plus its
 * open deals when another status or only some dates are shown (the stage editor counts those). Null when the account has no pipeline.
 * The page runs this beside listPipelineSummaries and checks the pipeline against that list.
 */
export async function loadBoard(
  tx: UserTx,
  subAccountId: string,
  pipelineId: string | null | undefined,
  status: DealStatus = "open",
  added?: DateRangeValue,
): Promise<{ pipelineId: string; board: BoardStage[]; openBoard: BoardStage[] } | null> {
  const id = pipelineId && UUID.test(pipelineId) ? pipelineId : (
    await tx.select({ id: pipelines.id }).from(pipelines).where(eq(pipelines.subAccountId, subAccountId)).orderBy(asc(pipelines.createdAt)).limit(1)
  )[0]?.id;
  if (!id) return null;
  const board = await getBoard(tx, subAccountId, id, status, added);
  const openBoard = status === "open" && !(added?.range || added?.from || added?.to) ? board : await getBoard(tx, subAccountId, id, "open");
  return { pipelineId: id, board, openBoard };
}

/** Code of the error createOpportunity throws when the contact already has an open deal in the pipeline. */
export const DUPLICATE_DEAL = "duplicate_deal";

/**
 * "Already has an open deal here": the newest one (to open it) and how many there are. `canAddAnyway` is false when the
 * pipeline doesn't allow duplicate deals (docs/CONTACTS.md "Duplicate deals"): then the only way on is that deal.
 */
export class DuplicateDealError extends UserFacingError {
  constructor(
    readonly existing: { id: string; title: string; stageName: string },
    readonly count: number,
    readonly canAddAnyway = true,
  ) {
    const has =
      count > 1
        ? `This contact already has ${count} open deals in this pipeline, the newest “${existing.title}” (${existing.stageName}).`
        : `This contact already has an open deal in this pipeline: “${existing.title}” (${existing.stageName}).`;
    super(
      canAddAnyway ? `${has} Open it, or add another anyway.` : `${has} This pipeline allows one open deal per contact, so open that one instead.`,
      DUPLICATE_DEAL,
    );
  }
}

/** Whether the pipeline allows more than one open deal per contact (off unless turned on in Edit pipeline). */
export async function pipelineAllowsDuplicates(tx: UserTx, subAccountId: string, pipelineId: string): Promise<boolean> {
  const [p] = await tx
    .select({ allow: pipelines.allowDuplicateDeals })
    .from(pipelines)
    .where(and(eq(pipelines.subAccountId, subAccountId), eq(pipelines.id, pipelineId)));
  return p?.allow ?? false;
}

/**
 * After deals were set back to open (or moved to another contact): refuses (UserFacingError, so nothing is saved) when
 * one of them now sits beside another open deal of the same contact in a pipeline that doesn't allow duplicate deals.
 */
export async function assertOneOpenDeal(tx: UserTx, subAccountId: string, ids: string[]) {
  if (!ids.length) return;
  const [clash] = await tx.execute<{ title: string }>(sql`
    select o.title from opportunities o join pipelines p on p.id = o.pipeline_id
     where o.sub_account_id = ${subAccountId} and o.id = any(${`{${ids.join(",")}}`}::uuid[]) and o.status = 'open' and not p.allow_duplicate_deals
       and exists (select 1 from opportunities x where x.pipeline_id = o.pipeline_id and x.contact_id = o.contact_id
                   and x.status = 'open' and x.id <> o.id)
     limit 1`);
  if (clash) {
    throw new UserFacingError(
      `“${clash.title}” can't be open: its contact already has an open deal in this pipeline, which allows one open deal per contact.`,
    );
  }
}

/** Ids among `ids` whose deal isn't open now (so setting them to open reopens them). */
async function notOpen(tx: UserTx, subAccountId: string, ids: string[]) {
  const rows = await tx
    .select({ id: opportunities.id })
    .from(opportunities)
    .where(and(eq(opportunities.subAccountId, subAccountId), inArray(opportunities.id, ids), ne(opportunities.status, "open")));
  return rows.map((r) => r.id);
}

/** The contact's open deals in a pipeline, newest first (at most 20), with their stage. Only deals the person can see (RLS). */
export async function openDealsOfContact(tx: UserTx, subAccountId: string, pipelineId: string, contactId: string) {
  return tx
    .select({ id: opportunities.id, title: opportunities.title, stageName: pipelineStages.name })
    .from(opportunities)
    .innerJoin(pipelineStages, eq(pipelineStages.id, opportunities.stageId))
    .where(
      and(
        eq(opportunities.subAccountId, subAccountId),
        eq(opportunities.pipelineId, pipelineId),
        eq(opportunities.contactId, contactId),
        eq(opportunities.status, "open"),
      ),
    )
    .orderBy(desc(opportunities.createdAt))
    .limit(20);
}

/**
 * Adds a deal as the person (RLS). When the contact already has an open deal in the pipeline it throws a
 * DuplicateDealError (code "duplicate_deal"). In a pipeline that allows duplicate deals the form shows it with "Add
 * anyway" and `allowDuplicate` adds it all the same; otherwise (the default) it's always refused. A value of 0 with a
 * `productId` takes the product's price and currency (when the person can see the product).
 */
export async function createOpportunity(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: z.input<typeof opportunityInput>,
  custom?: CustomFieldChanges,
  opts: { allowDuplicate?: boolean } = {},
) {
  const { productId, ...data } = opportunityInput.parse(input);
  const allowed = await pipelineAllowsDuplicates(tx, scope.subAccountId, data.pipelineId);
  if (!allowed || !opts.allowDuplicate) {
    const open = await openDealsOfContact(tx, scope.subAccountId, data.pipelineId, data.contactId);
    if (open.length) throw new DuplicateDealError(open[0]!, open.length, allowed);
  }
  if (productId && data.value <= 0) {
    const [p] = await tx
      .select({ amount: products.amount, currency: products.currency })
      .from(products)
      .where(and(eq(products.subAccountId, scope.subAccountId), eq(products.id, productId)));
    if (p && p.amount > 0) {
      data.value = p.amount / 100;
      data.currency = p.currency.toUpperCase();
    }
  }
  try {
    const [row] = await tx
      .insert(opportunities)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        ownerUserId: scope.userId,
        ...data,
        value: data.value.toFixed(2),
        customFields: custom?.set ?? {},
      })
      .returning();
    return row!;
  } catch (error) {
    if (isForeignKeyViolation(error)) throw new UserFacingError("That contact or stage doesn't exist here.");
    throw error;
  }
}

/** Products a deal can be for (the Add deal form's "Product" picker, which fills in the value): active ones the person can see (RLS: Payments). */
export async function dealProductOptions(tx: UserTx, subAccountId: string, limit = 200) {
  const rows = await tx
    .select({ id: products.id, name: products.name, amount: products.amount, currency: products.currency })
    .from(products)
    .where(and(eq(products.subAccountId, subAccountId), eq(products.status, "active")))
    .orderBy(asc(products.name))
    .limit(limit);
  return rows.map((r) => ({ id: r.id, name: r.name, value: r.amount / 100, currency: r.currency.toUpperCase() }));
}

export async function moveOpportunity(tx: UserTx, subAccountId: string, opportunityId: string, stageId: string) {
  try {
    const rows = await tx
      .update(opportunities)
      .set({ stageId })
      .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.id, opportunityId)))
      .returning({ id: opportunities.id });
    return rows.length > 0;
  } catch (error) {
    // Stage from a different pipeline violates opportunities_stage_fk.
    if (isForeignKeyViolation(error)) throw new UserFacingError("That stage isn't in this deal's pipeline.");
    throw error;
  }
}

export async function setOpportunityStatus(
  tx: UserTx,
  subAccountId: string,
  opportunityId: string,
  status: z.input<typeof opportunityStatusInput>,
  lostReason?: string,
) {
  const parsed = opportunityStatusInput.parse(status);
  const reopened = parsed === "open" ? await notOpen(tx, subAccountId, [opportunityId]) : [];
  const rows = await tx
    .update(opportunities)
    .set({ status: parsed, lostReason: parsed === "lost" ? (lostReason?.trim() || null) : null })
    .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.id, opportunityId)))
    .returning({ id: opportunities.id });
  await assertOneOpenDeal(tx, subAccountId, reopened);
  return rows.length > 0;
}

export async function listContactOpportunities(tx: UserTx, subAccountId: string, contactId: string) {
  return tx
    .select({
      id: opportunities.id,
      title: opportunities.title,
      value: opportunities.value,
      currency: opportunities.currency,
      status: opportunities.status,
      stageName: pipelineStages.name,
      pipelineName: pipelines.name,
      pipelineId: opportunities.pipelineId,
      // Where the deal is in its pipeline (the contact page's stage bar): 1-based, of how many stages.
      stageNumber: sql<number>`(select count(*)::int from pipeline_stages s where s.pipeline_id = ${opportunities.pipelineId} and (s.position, s.id) <= (${pipelineStages.position}, ${pipelineStages.id}))`,
      stageCount: sql<number>`(select count(*)::int from pipeline_stages s where s.pipeline_id = ${opportunities.pipelineId})`,
      createdAt: opportunities.createdAt,
    })
    .from(opportunities)
    .innerJoin(pipelineStages, eq(pipelineStages.id, opportunities.stageId))
    .innerJoin(pipelines, eq(pipelines.id, opportunities.pipelineId))
    .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.contactId, contactId)))
    .orderBy(desc(opportunities.createdAt));
}

export const DEAL_BULK_MAX = 500;

const bulkIds = (ids: string[]) => {
  const unique = [...new Set(ids)].filter((id) => UUID.test(id));
  if (unique.length === 0) throw new UserFacingError("Select at least one deal.");
  if (unique.length > DEAL_BULK_MAX) throw new UserFacingError(`Select at most ${DEAL_BULK_MAX} deals at a time.`);
  return unique;
};

export const dealBulkChange = z
  .object({
    stageId: z.uuid().optional(),
    status: opportunityStatusInput.optional(),
    lostReason: z.string().trim().max(500).optional(),
  })
  .refine((c) => c.stageId || c.status, { message: "Choose a stage or a status." });

/**
 * Moves the selected deals to a stage of their pipeline and/or sets their status, as the person (RLS). Returns how many
 * deals changed. Deals of another pipeline than the stage's are refused.
 */
export async function bulkUpdateOpportunities(
  tx: UserTx,
  subAccountId: string,
  ids: string[],
  change: z.input<typeof dealBulkChange>,
): Promise<number> {
  const list = bulkIds(ids);
  const c = dealBulkChange.parse(change);
  const reopened = c.status === "open" ? await notOpen(tx, subAccountId, list) : [];
  try {
    const rows = await tx
      .update(opportunities)
      .set({
        ...(c.stageId ? { stageId: c.stageId } : {}),
        ...(c.status ? { status: c.status, lostReason: c.status === "lost" ? c.lostReason || null : null } : {}),
      })
      .where(and(eq(opportunities.subAccountId, subAccountId), inArray(opportunities.id, list)))
      .returning({ id: opportunities.id });
    if (rows.length === 0) throw new UserFacingError("Those deals no longer exist, or you can't change them.");
    await assertOneOpenDeal(tx, subAccountId, reopened);
    return rows.length;
  } catch (error) {
    if (isForeignKeyViolation(error)) throw new UserFacingError("That stage isn't in these deals' pipeline.");
    throw error;
  }
}

/** Deletes the selected deals the person may delete (RLS); returns how many were deleted. */
export async function bulkDeleteOpportunities(tx: UserTx, subAccountId: string, ids: string[]): Promise<number> {
  const list = bulkIds(ids);
  const rows = await tx
    .delete(opportunities)
    .where(and(eq(opportunities.subAccountId, subAccountId), inArray(opportunities.id, list)))
    .returning({ id: opportunities.id });
  if (rows.length === 0) throw new UserFacingError("Those deals no longer exist, or you can't delete them.");
  return rows.length;
}

/**
 * Reasons deals in the account were lost, most used first (the same reason typed in another case or with spaces counts
 * once, shown as its most used spelling), for the suggestions when marking a deal lost. Only deals the person can see count (RLS).
 */
export async function listLostReasons(tx: UserTx, subAccountId: string, limit = 20): Promise<string[]> {
  const rows = await tx.execute<{ reason: string }>(sql`
    select mode() within group (order by btrim(lost_reason)) as reason
      from opportunities
     where sub_account_id = ${subAccountId} and status = 'lost' and nullif(btrim(lost_reason), '') is not null
     group by lower(btrim(lost_reason))
     order by count(*) desc, 1
     limit ${Math.min(Math.max(limit, 1), 50)}`);
  return rows.map((r) => r.reason);
}
