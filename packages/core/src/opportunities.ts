import { contactNotes, contacts, opportunities, pipelineStages, pipelines, products, profiles, type UserTx } from "@asr/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { CustomFieldChanges } from "./contacts";
import { isForeignKeyViolation, UserFacingError } from "./errors";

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
    .select({ id: pipelines.id, name: pipelines.name })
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
 * open deals when another status is shown (the stage editor counts those). Null when the account has no pipeline.
 * The page runs this beside listPipelineSummaries and checks the pipeline against that list.
 */
export async function loadBoard(
  tx: UserTx,
  subAccountId: string,
  pipelineId: string | null | undefined,
  status: DealStatus = "open",
): Promise<{ pipelineId: string; board: BoardStage[]; openBoard: BoardStage[] } | null> {
  const id = pipelineId && UUID.test(pipelineId) ? pipelineId : (
    await tx.select({ id: pipelines.id }).from(pipelines).where(eq(pipelines.subAccountId, subAccountId)).orderBy(asc(pipelines.createdAt)).limit(1)
  )[0]?.id;
  if (!id) return null;
  const board = await getBoard(tx, subAccountId, id, status);
  const openBoard = status === "open" ? board : await getBoard(tx, subAccountId, id, "open");
  return { pipelineId: id, board, openBoard };
}

/** Code of the error createOpportunity throws when the contact already has an open deal in the pipeline. */
export const DUPLICATE_DEAL = "duplicate_deal";

/** "Already has an open deal here": the newest one (to open it) and how many there are. */
export class DuplicateDealError extends UserFacingError {
  constructor(
    readonly existing: { id: string; title: string; stageName: string },
    readonly count: number,
  ) {
    super(
      count > 1
        ? `This contact already has ${count} open deals in this pipeline, the newest “${existing.title}” (${existing.stageName}). Open it, or add another anyway.`
        : `This contact already has an open deal in this pipeline: “${existing.title}” (${existing.stageName}). Open it, or add another anyway.`,
      DUPLICATE_DEAL,
    );
  }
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
 * DuplicateDealError (code "duplicate_deal": the form shows it with "Add anyway") unless `allowDuplicate`. A value of 0
 * with a `productId` takes the product's price and currency (when the person can see the product).
 */
export async function createOpportunity(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: z.input<typeof opportunityInput>,
  custom?: CustomFieldChanges,
  opts: { allowDuplicate?: boolean } = {},
) {
  const { productId, ...data } = opportunityInput.parse(input);
  if (!opts.allowDuplicate) {
    const open = await openDealsOfContact(tx, scope.subAccountId, data.pipelineId, data.contactId);
    if (open.length) throw new DuplicateDealError(open[0]!, open.length);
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
  const rows = await tx
    .update(opportunities)
    .set({ status: parsed, lostReason: parsed === "lost" ? (lostReason?.trim() || null) : null })
    .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.id, opportunityId)))
    .returning({ id: opportunities.id });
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
