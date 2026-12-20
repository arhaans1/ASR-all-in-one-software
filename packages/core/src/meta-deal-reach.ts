import { sql, type SQL } from "drizzle-orm";

/**
 * How far deals got in their pipeline (docs/META_ADS.md "Funnel"): for the deals a query picks, the furthest stage each
 * reached, from deal_stage_moves (every stage it entered) and the stage it's in now. A deal "reached" a stage when it
 * got to that stage or a later one, or was won. Read as the person (RLS: Opportunities).
 */

/** Deals of the client account added in `within` (on op.created_at): id, pipeline, contact, status, value (minor units in `currency`, else 0) and the furthest stage position. */
export function dealsWithReach(subAccountId: string, within: (col: SQL) => SQL, currency: SQL, extra: SQL = sql`true`): SQL {
  return sql`
    select op.id, op.pipeline_id, op.contact_id, op.status::text as status,
      case when op.currency = ${currency} then round(op.value * 100) else 0 end as val,
      greatest(cs.position, coalesce((select max(ms.position) from deal_stage_moves m join pipeline_stages ms on ms.id = m.stage_id
        where m.opportunity_id = op.id and m.pipeline_id = op.pipeline_id), cs.position)) as far
    from opportunities op join pipeline_stages cs on cs.id = op.stage_id
    where op.sub_account_id = ${subAccountId} and ${within(sql`op.created_at`)} and ${extra}`;
}

/** Joins each deal (alias `d`, from dealsWithReach) to every stage of its pipeline it reached (alias `st`). */
export const reachedStages = sql`join pipeline_stages st on st.pipeline_id = d.pipeline_id and (d.status = 'won' or st.position <= d.far)`;
