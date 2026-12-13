import { dealChanges, dealStageMoves, opportunities, pipelineStages, pipelines, profiles, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";

/**
 * A deal's history (docs/CONTACTS.md "Deal history"): when it was added, each stage and pipeline move, and each
 * change of value, owner or status, with who made it (null: an automation, an import or a form) and when. Read as the
 * person (RLS: the opportunities module and the deal's data scope). Stage moves come from deal_stage_moves, the rest
 * from deal_changes; both are written by triggers on opportunities, so every way of changing a deal is recorded.
 */
export type DealHistoryEntry = {
  id: string;
  dealId: string;
  at: Date;
  kind: "created" | "stage" | "pipeline" | "value" | "owner" | "status";
  /** One line: "Stage: New lead → Qualified", "Value: ₹10,000 → ₹25,000". */
  text: string;
  from: string | null;
  to: string | null;
  /** The team member who made the change, when known. */
  by: string | null;
};

export const DEAL_STATUS_LABEL: Record<string, string> = { open: "Open", won: "Won", lost: "Lost", abandoned: "Abandoned" };

const person = sql<string | null>`coalesce(nullif(btrim(${profiles.fullName}), ''), ${profiles.email})`;

/** A deal amount as shown in the app: ₹12,500 (the deal's own currency; plain when the code is unknown). */
export function dealMoney(value: string | number | null | undefined, currency: string): string {
  const n = Number(value ?? 0);
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n);
  } catch {
    return `${currency} ${n.toLocaleString("en-IN")}`;
  }
}

/** The history of one or more deals of the account, oldest first. */
export async function dealHistory(tx: UserTx, subAccountId: string, dealIds: string | string[]): Promise<DealHistoryEntry[]> {
  const ids = [...new Set(Array.isArray(dealIds) ? dealIds : [dealIds])];
  if (!ids.length) return [];
  const deals = await tx
    .select({ id: opportunities.id, currency: opportunities.currency })
    .from(opportunities)
    .where(and(eq(opportunities.subAccountId, subAccountId), inArray(opportunities.id, ids)));
  if (!deals.length) return [];
  const currency = new Map(deals.map((d) => [d.id, d.currency]));
  const seen = deals.map((d) => d.id);

  const moves = await tx
    .select({ id: dealStageMoves.id, dealId: dealStageMoves.opportunityId, at: dealStageMoves.movedAt, pipelineId: dealStageMoves.pipelineId, fromStageId: dealStageMoves.fromStageId, stageId: dealStageMoves.stageId, by: person })
    .from(dealStageMoves)
    .leftJoin(profiles, eq(profiles.id, dealStageMoves.movedBy))
    .where(and(eq(dealStageMoves.subAccountId, subAccountId), inArray(dealStageMoves.opportunityId, seen)))
    .orderBy(asc(dealStageMoves.movedAt))
    .limit(500);
  const changes = await tx
    .select({ id: dealChanges.id, dealId: dealChanges.opportunityId, at: dealChanges.changedAt, field: dealChanges.field, oldValue: dealChanges.oldValue, newValue: dealChanges.newValue, by: person })
    .from(dealChanges)
    .leftJoin(profiles, eq(profiles.id, dealChanges.changedBy))
    .where(and(eq(dealChanges.subAccountId, subAccountId), inArray(dealChanges.opportunityId, seen)))
    .orderBy(asc(dealChanges.changedAt))
    .limit(500);

  // Names of the stages, pipelines and owners mentioned (a deleted stage or a removed person keeps a plain label).
  const stageIds = [...new Set(moves.flatMap((m) => [m.stageId, m.fromStageId]).filter((s): s is string => !!s))];
  const pipelineIds = [...new Set(moves.map((m) => m.pipelineId))];
  const ownerIds = [...new Set(changes.filter((c) => c.field === "owner").flatMap((c) => [c.oldValue, c.newValue]).filter((s): s is string => !!s))];
  const stageNames = new Map(
    stageIds.length ? (await tx.select({ id: pipelineStages.id, name: pipelineStages.name }).from(pipelineStages).where(inArray(pipelineStages.id, stageIds))).map((s) => [s.id, s.name]) : [],
  );
  const pipelineNames = new Map(
    pipelineIds.length ? (await tx.select({ id: pipelines.id, name: pipelines.name }).from(pipelines).where(inArray(pipelines.id, pipelineIds))).map((p) => [p.id, p.name]) : [],
  );
  const ownerNames = new Map(
    ownerIds.length ? (await tx.select({ id: profiles.id, name: person }).from(profiles).where(inArray(profiles.id, ownerIds))).map((p) => [p.id, p.name ?? "A team member"]) : [],
  );
  const stage = (id: string | null) => (id ? (stageNames.get(id) ?? "a deleted stage") : null);
  const owner = (id: string | null) => (id ? (ownerNames.get(id) ?? "a former team member") : "Unassigned");

  const out: DealHistoryEntry[] = [];
  const started = new Set<string>();
  for (const m of moves) {
    const to = stage(m.stageId);
    if (!started.has(m.dealId)) {
      started.add(m.dealId);
      if (!m.fromStageId) {
        out.push({ id: m.id, dealId: m.dealId, at: m.at, kind: "created", text: `Added in ${pipelineNames.get(m.pipelineId) ?? "a pipeline"} · ${to}`, from: null, to, by: m.by });
        continue;
      }
    }
    if (m.fromStageId) {
      out.push({ id: m.id, dealId: m.dealId, at: m.at, kind: "stage", text: `Stage: ${stage(m.fromStageId)} → ${to}`, from: stage(m.fromStageId), to, by: m.by });
    } else {
      const p = pipelineNames.get(m.pipelineId) ?? "another pipeline";
      out.push({ id: m.id, dealId: m.dealId, at: m.at, kind: "pipeline", text: `Moved to ${p} · ${to}`, from: null, to: `${p} · ${to}`, by: m.by });
    }
  }
  for (const c of changes) {
    if (c.field === "value") {
      const cur = currency.get(c.dealId) ?? "INR";
      const from = dealMoney(c.oldValue, cur);
      const to = dealMoney(c.newValue, cur);
      out.push({ id: c.id, dealId: c.dealId, at: c.at, kind: "value", text: `Value: ${from} → ${to}`, from, to, by: c.by });
    } else if (c.field === "owner") {
      const from = owner(c.oldValue);
      const to = owner(c.newValue);
      out.push({ id: c.id, dealId: c.dealId, at: c.at, kind: "owner", text: `Owner: ${from} → ${to}`, from, to, by: c.by });
    } else if (c.field === "status") {
      const from = DEAL_STATUS_LABEL[c.oldValue ?? ""] ?? c.oldValue;
      const to = DEAL_STATUS_LABEL[c.newValue ?? ""] ?? c.newValue;
      out.push({ id: c.id, dealId: c.dealId, at: c.at, kind: "status", text: `Status: ${from} → ${to}`, from, to, by: c.by });
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}
