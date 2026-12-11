import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import type { ReportDays } from "./reports";

/**
 * The pipeline report (docs/REPORTING.md "Pipeline"), GHL's opportunity / stage conversion report: for one pipeline
 * and the last 7, 30 or 90 days, how many deals reached each stage, how many of those moved on to a later stage (or
 * were won), and how long deals stayed in each stage, next to the open deals there now. Built from deal_stage_moves
 * (a row each time a deal enters a stage); deals added before that history began count as entering their current
 * stage when they were added. Read as the signed-in person (RLS: the Opportunities module and their data scope).
 */

export type PipelineStageRow = {
  stageId: string;
  name: string;
  /** Open deals in the stage now. */
  openDeals: number;
  openValue: number;
  /** Deals that entered the stage in the range (each counted once), and their value. */
  reached: number;
  reachedValue: number;
  /** Of those, deals that later reached a later stage or were won. */
  movedOn: number;
  /** Average days a deal stayed before moving to another stage (deals that entered in the range and left). */
  avgDays: number | null;
};
export type PipelineReport = {
  days: ReportDays;
  pipelines: { id: string; name: string }[];
  pipelineId: string | null;
  stages: PipelineStageRow[];
  won: { deals: number; value: number };
};

/** Moved on ÷ reached: of the deals that reached a stage, how many went further. Null when none reached it. */
export const stageConversion = (r: Pick<PipelineStageRow, "reached" | "movedOn">) => (r.reached ? r.movedOn / r.reached : null);

const n = (v: unknown) => Number(v ?? 0);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function pipelineReport(tx: UserTx, subAccountId: string, days: ReportDays, pipelineId?: string | null): Promise<PipelineReport> {
  const list = (await tx.execute<{ id: string; name: string; has_deals: boolean }>(
    sql`select pl.id, pl.name, exists (select 1 from opportunities o where o.pipeline_id = pl.id) as has_deals
      from pipelines pl where pl.sub_account_id = ${subAccountId} order by pl.created_at, pl.id`,
  )) as unknown as { id: string; name: string; has_deals: boolean }[];
  const pipelines = list.map(({ id, name }) => ({ id, name }));
  // None asked for: the first pipeline that has deals, so an empty default pipeline doesn't hide the report.
  const picked = pipelines.find((p) => p.id === pipelineId) ?? list.find((r) => r.has_deals) ?? pipelines[0];
  if (!picked || !uuid.test(picked.id)) return { days, pipelines, pipelineId: null, stages: [], won: { deals: 0, value: 0 } };
  const p = picked.id;
  const tz = sql`coalesce((select nullif(timezone, '') from sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const today = sql`(now() at time zone ${tz})::date`;
  const since = sql`((${today} - (${days} - 1))::timestamp at time zone ${tz})`;
  const until = sql`((${today} + 1)::timestamp at time zone ${tz})`;
  const rows = (await tx.execute(sql`
    with st as (select id, name, position, created_at from pipeline_stages where pipeline_id = ${p}),
    deals as (select id, stage_id, status, value, created_at from opportunities where pipeline_id = ${p} and sub_account_id = ${subAccountId}),
    entries as (
      select m.opportunity_id, m.stage_id, m.moved_at as at from deal_stage_moves m join deals d on d.id = m.opportunity_id where m.pipeline_id = ${p}
      union all
      select d.id, d.stage_id, d.created_at from deals d
      where not exists (select 1 from deal_stage_moves m where m.opportunity_id = d.id and m.pipeline_id = ${p})
    ),
    seq as (
      select e.opportunity_id, e.stage_id, e.at, s.position, lead(e.at) over (partition by e.opportunity_id order by e.at) as left_at
      from entries e join st s on s.id = e.stage_id
    ),
    inrange as (select * from seq where at >= ${since} and at < ${until})
    select st.id, st.name,
      (select count(*) from deals d where d.stage_id = st.id and d.status = 'open') as open_deals,
      (select coalesce(sum(d.value), 0) from deals d where d.stage_id = st.id and d.status = 'open') as open_value,
      (select count(distinct r.opportunity_id) from inrange r where r.stage_id = st.id) as reached,
      (select coalesce(sum(d.value), 0) from deals d where d.id in (select r.opportunity_id from inrange r where r.stage_id = st.id)) as reached_value,
      (select count(distinct r.opportunity_id) from inrange r join deals d on d.id = r.opportunity_id
        where r.stage_id = st.id and (d.status = 'won' or exists (
          select 1 from seq s2 where s2.opportunity_id = r.opportunity_id and s2.at > r.at and s2.position > st.position))) as moved_on,
      (select avg(extract(epoch from (r.left_at - r.at))) / 86400 from inrange r where r.stage_id = st.id and r.left_at is not null) as avg_days
    from st order by st.position, st.created_at
  `)) as unknown as Record<string, unknown>[];
  const [won] = (await tx.execute(sql`
    select count(*) as deals, coalesce(sum(value), 0) as value from opportunities
    where pipeline_id = ${p} and sub_account_id = ${subAccountId} and status = 'won' and won_at >= ${since} and won_at < ${until}
  `)) as unknown as Record<string, unknown>[];
  return {
    days,
    pipelines,
    pipelineId: p,
    stages: rows.map((r) => ({
      stageId: String(r.id),
      name: String(r.name),
      openDeals: n(r.open_deals),
      openValue: n(r.open_value),
      reached: n(r.reached),
      reachedValue: n(r.reached_value),
      movedOn: n(r.moved_on),
      avgDays: r.avg_days == null ? null : Math.round(n(r.avg_days) * 10) / 10,
    })),
    won: { deals: n(won?.deals), value: n(won?.value) },
  };
}
