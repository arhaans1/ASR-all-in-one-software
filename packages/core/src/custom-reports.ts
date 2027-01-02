import { customReports, type UserTx } from "@asr/db";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { appointmentHost } from "./appointment-host";
import { DATE_PRESETS, datePreset, daysBetween, daysLabel, isDay, isReportPreset, MAX_REPORT_DAYS, REPORT_PRESETS, resolveDateFilter } from "./date-range";
import { isPermissionDenied, UserFacingError } from "./errors";
import { DASHBOARD_REPORTS_MAX, getPreferences, savePreferences } from "./preferences";
import { dateFilterSql, reportWindow } from "./report-window";

/**
 * Custom reports (docs/REPORTING.md "Custom reports"; GoHighLevel's custom report builder). A report picks what to
 * count (contacts, deals, appointments or payments), how much (how many, or their value), how to group it (by day,
 * week or month, or by source, stage, owner, calendar, product…), optional filters, a date range and a chart. Only
 * the definition is saved; the numbers are counted from the account's own data as the viewer, so row-level security
 * applies: a person who can't open Opportunities sees no deals, and someone limited to their own contacts counts only
 * theirs. Money is in the smallest unit (paise), like the rest of the app.
 */

export const REPORT_SOURCES = {
  contacts: { label: "Contacts", module: "contacts", dated: "added" },
  deals: { label: "Deals", module: "opportunities", dated: "added (or won, for won deals)" },
  appointments: { label: "Appointments", module: "calendars", dated: "appointment time" },
  payments: { label: "Payments", module: "payments", dated: "paid" },
} as const;
export type ReportSource = keyof typeof REPORT_SOURCES;

export const REPORT_GROUPS = {
  none: "Total only",
  day: "Day",
  week: "Week",
  month: "Month",
  source: "Lead source",
  owner: "Owner",
  tag: "Tag",
  pipeline: "Pipeline",
  stage: "Stage",
  status: "Status",
  calendar: "Calendar",
  assigned: "Team member",
  product: "Product",
  provider: "Payment provider",
} as const;
export type ReportGroup = keyof typeof REPORT_GROUPS;
const TIME_GROUPS = ["day", "week", "month"] as const;

/** The groupings each source offers (the time ones apply to all). */
export const SOURCE_GROUPS: Record<ReportSource, ReportGroup[]> = {
  contacts: ["none", "day", "week", "month", "source", "owner", "tag"],
  deals: ["none", "day", "week", "month", "pipeline", "stage", "status", "owner"],
  appointments: ["none", "day", "week", "month", "calendar", "status", "assigned"],
  payments: ["none", "day", "week", "month", "product", "provider"],
};
/** Sources whose value can be added up (deals' value, payments' amount less refunds). */
export const VALUE_SOURCES: ReportSource[] = ["deals", "payments"];
export const REPORT_CHARTS = { bar: "Bar chart", table: "Table", number: "Single number" } as const;
export const REPORT_DAYS = [7, 30, 90, 365] as const;

const uuid = z.uuid();
const DEAL_STATUSES = ["open", "won", "lost", "abandoned"] as const;
const APPOINTMENT_STATUSES = ["booked", "completed", "no_show", "cancelled", "pending_payment"] as const;

export const customReportSchema = z
  .object({
    source: z.enum(Object.keys(REPORT_SOURCES) as [ReportSource, ...ReportSource[]]),
    measure: z.enum(["count", "value"]).default("count"),
    groupBy: z.enum(Object.keys(REPORT_GROUPS) as [ReportGroup, ...ReportGroup[]]).default("day"),
    chart: z.enum(Object.keys(REPORT_CHARTS) as [keyof typeof REPORT_CHARTS, ...(keyof typeof REPORT_CHARTS)[]]).default("bar"),
    days: z.union(REPORT_DAYS.map((d) => z.literal(d)) as unknown as [z.ZodLiteral<7>, z.ZodLiteral<30>, z.ZodLiteral<90>, z.ZodLiteral<365>]).default(30),
    /** A date preset ("this_week") or "custom" with from and to, instead of the last `days` days (date-range.ts). */
    range: z.enum([...REPORT_PRESETS, "custom"]).optional(),
    from: z.string().refine(isDay, "Use a date like 2026-12-31").optional(),
    to: z.string().refine(isDay, "Use a date like 2026-12-31").optional(),
    filters: z
      .object({
        pipelineId: uuid.optional(),
        dealStatus: z.enum(DEAL_STATUSES).optional(),
        calendarId: uuid.optional(),
        appointmentStatus: z.enum(APPOINTMENT_STATUSES).optional(),
        tag: z.string().trim().min(1).max(100).optional(),
        productId: uuid.optional(),
      })
      .strict()
      .default({}),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (!SOURCE_GROUPS[d.source].includes(d.groupBy)) ctx.addIssue({ code: "custom", path: ["groupBy"], message: `${REPORT_SOURCES[d.source].label} can't be grouped by ${REPORT_GROUPS[d.groupBy].toLowerCase()}.` });
    if (d.measure === "value" && !VALUE_SOURCES.includes(d.source)) ctx.addIssue({ code: "custom", path: ["measure"], message: `${REPORT_SOURCES[d.source].label} have no value to add up: count them instead.` });
    if (d.range === "custom" ? !d.from || !d.to || d.from > d.to || daysBetween(d.from, d.to) + 1 > MAX_REPORT_DAYS : d.from || d.to) ctx.addIssue({ code: "custom", path: ["range"], message: "Custom dates need a first and a last day (up to 3 years), with the range set to custom." });
    const f = d.filters;
    const allowed: Record<ReportSource, (keyof typeof f)[]> = { contacts: ["tag"], deals: ["pipelineId", "dealStatus"], appointments: ["calendarId", "appointmentStatus"], payments: ["productId"] };
    for (const k of Object.keys(f) as (keyof typeof f)[]) {
      if (f[k] !== undefined && !allowed[d.source].includes(k)) ctx.addIssue({ code: "custom", path: ["filters", k], message: "That filter doesn't apply to this report." });
    }
  });
export type CustomReportDefinition = z.output<typeof customReportSchema>;

export type CustomReportRow = { key: string; label: string; value: number };
export type CustomReportResult = {
  definition: CustomReportDefinition;
  /** Money (paise) when measuring value; a count otherwise. */
  money: boolean;
  rows: CustomReportRow[];
  /** The total over the range (each record once, even when it's in several groups, e.g. tags). */
  total: number;
  /** Groups past the first 25 were added into one "Everything else" row. */
  truncated: boolean;
};

const MAX_GROUPS = 25;
export const OTHER_GROUPS = "Everything else";

/** What a report says in words: "Deals' value by stage, last 30 days (won)". */
export function describeReport(d: CustomReportDefinition): string {
  const what = d.measure === "value" ? (d.source === "payments" ? "Payments received" : "Deal value") : REPORT_SOURCES[d.source].label;
  const by = d.groupBy === "none" ? "" : ` by ${REPORT_GROUPS[d.groupBy].toLowerCase()}`;
  const extra = [d.filters.dealStatus, d.filters.appointmentStatus?.replace("_", "-"), d.filters.tag ? `tag ${d.filters.tag}` : null].filter(Boolean);
  const dates = d.range === "custom" ? daysLabel(d.from, d.to) : d.range ? DATE_PRESETS[d.range].toLowerCase() : `last ${d.days === 365 ? "12 months" : `${d.days} days`}`;
  return `${what}${by}, ${dates}${extra.length ? ` (${extra.join(", ")})` : ""}`;
}

type Parts = { from: SQL; at: SQL; where: SQL[]; amount: SQL; group: (g: ReportGroup) => { key: SQL; label: SQL; join?: SQL; lateral?: SQL } };

/** The pieces of SQL for each source. Only these fixed fragments are ever put in the query; values are parameters. */
function parts(d: CustomReportDefinition, subAccountId: string): Parts {
  const ownerLabel = (col: SQL) => ({
    key: sql`coalesce(${col}::text, '')`,
    label: sql`coalesce(nullif(btrim(p.full_name), ''), p.email, 'No owner')`,
    join: sql`left join profiles p on p.id = ${col}`,
  });
  const statusLabel = sql`initcap(replace(r.status::text, '_', '-'))`;
  switch (d.source) {
    case "contacts":
      return {
        from: sql`contacts r`,
        at: sql`r.created_at`,
        where: [sql`r.sub_account_id = ${subAccountId}`, ...(d.filters.tag ? [sql`${d.filters.tag} = any(r.tags)`] : [])],
        amount: sql`0`,
        group: (g) =>
          g === "source"
            ? { key: sql`coalesce(nullif(btrim(r.source), ''), '')`, label: sql`coalesce(nullif(btrim(r.source), ''), 'Unknown')` }
            : g === "owner"
              ? ownerLabel(sql`r.owner_user_id`)
              : { key: sql`coalesce(t.tag, '')`, label: sql`coalesce(t.tag, 'No tags')`, lateral: sql`left join lateral unnest(case when cardinality(r.tags) > 0 then r.tags else array[null]::text[] end) as t(tag) on true` },
      };
    case "deals": {
      const won = d.filters.dealStatus === "won";
      return {
        from: sql`opportunities r`,
        at: won ? sql`r.won_at` : sql`r.created_at`,
        where: [
          sql`r.sub_account_id = ${subAccountId}`,
          ...(d.filters.pipelineId ? [sql`r.pipeline_id = ${d.filters.pipelineId}`] : []),
          ...(d.filters.dealStatus ? [sql`r.status = ${d.filters.dealStatus}`] : []),
        ],
        // Deal values are in rupees (numeric); reports count money in paise.
        amount: sql`round(coalesce(r.value, 0) * 100)`,
        group: (g) =>
          g === "pipeline"
            ? { key: sql`r.pipeline_id::text`, label: sql`coalesce(pl.name, 'Pipeline')`, join: sql`left join pipelines pl on pl.id = r.pipeline_id` }
            : g === "stage"
              ? { key: sql`r.stage_id::text`, label: sql`coalesce(pl.name || ' › ' || st.name, st.name, 'Stage')`, join: sql`left join pipeline_stages st on st.id = r.stage_id left join pipelines pl on pl.id = r.pipeline_id` }
              : g === "status"
                ? { key: sql`r.status::text`, label: statusLabel }
                : ownerLabel(sql`r.owner_user_id`),
      };
    }
    case "appointments": {
      const host = ownerLabel(appointmentHost("r", "c"));
      const byHost = { ...host, join: sql`left join calendars c on c.id = r.calendar_id ${host.join}` };
      return {
        from: sql`appointments r`,
        at: sql`r.starts_at`,
        where: [
          sql`r.sub_account_id = ${subAccountId}`,
          ...(d.filters.calendarId ? [sql`r.calendar_id = ${d.filters.calendarId}`] : []),
          ...(d.filters.appointmentStatus ? [sql`r.status = ${d.filters.appointmentStatus}`] : []),
        ],
        amount: sql`0`,
        group: (g) =>
          g === "calendar"
            ? { key: sql`r.calendar_id::text`, label: sql`coalesce(c.name, 'Calendar')`, join: sql`left join calendars c on c.id = r.calendar_id` }
            : g === "status"
              ? { key: sql`r.status::text`, label: statusLabel }
              : byHost,
      };
    }
    case "payments":
      return {
        from: sql`orders r`,
        at: sql`r.paid_at`,
        where: [sql`r.sub_account_id = ${subAccountId}`, sql`r.paid_at is not null`, sql`r.status in ('paid', 'refunded')`, ...(d.filters.productId ? [sql`r.product_id = ${d.filters.productId}`] : [])],
        amount: sql`greatest(r.amount - coalesce(r.refunded_amount, 0), 0)`,
        group: (g) =>
          g === "product"
            ? { key: sql`coalesce(r.product_id::text, r.product_name, '')`, label: sql`coalesce(nullif(btrim(r.product_name), ''), 'Other')` }
            : { key: sql`coalesce(r.provider, '')`, label: sql`coalesce(initcap(r.provider), 'Other')` },
      };
  }
}

/** Runs a report as the signed-in person (RLS applies). */
export async function runCustomReport(tx: UserTx, subAccountId: string, input: z.input<typeof customReportSchema>): Promise<CustomReportResult> {
  const d = customReportSchema.parse(input);
  const p = parts(d, subAccountId);
  const w = d.range ? dateFilterSql(subAccountId, d) : reportWindow(subAccountId, d.days);
  const { tz, firstDay, lastDay, since, until } = w as ReturnType<typeof reportWindow>; // a report always has both ends
  const where = sql.join([...p.where, sql`${p.at} >= ${since}`, sql`${p.at} < ${until}`], sql` and `);
  const measure = d.measure === "value" ? sql`coalesce(sum(${p.amount}), 0)` : sql`count(distinct r.id)`;
  const money = d.measure === "value";

  const [totalRow] = (await tx.execute(sql`select ${measure} as v from ${p.from} where ${where}`)) as unknown as { v: unknown }[];
  const total = Number(totalRow?.v ?? 0);
  if (d.groupBy === "none") return { definition: d, money, rows: [{ key: "total", label: "Total", value: total }], total, truncated: false };

  if ((TIME_GROUPS as readonly string[]).includes(d.groupBy)) {
    const unit = d.groupBy as (typeof TIME_GROUPS)[number];
    // Every period in the range, so quiet days show as 0. Weeks start on Monday.
    const rows = (await tx.execute(sql`
      with periods as (
        select generate_series(date_trunc(${unit}::text, ${firstDay}::timestamp), date_trunc(${unit}::text, ${lastDay}::timestamp), ${`1 ${unit}`}::interval)::date as k
      ),
      x as (
        select date_trunc(${unit}::text, ${p.at} at time zone ${tz})::date as k, ${measure} as v
        from ${p.from} where ${where} group by 1
      )
      select to_char(periods.k, 'YYYY-MM-DD') as k, coalesce(x.v, 0) as v from periods left join x on x.k = periods.k order by periods.k
    `)) as unknown as { k: string; v: unknown }[];
    return { definition: d, money, rows: rows.map((r) => ({ key: r.k, label: periodLabel(r.k, unit), value: Number(r.v) })), total, truncated: false };
  }

  const g = p.group(d.groupBy);
  const rows = (await tx.execute(sql`
    select ${g.key} as k, min(${g.label}) as label, ${measure} as v
    from ${p.from} ${g.join ?? sql``} ${g.lateral ?? sql``}
    where ${where}
    group by 1 order by 3 desc, 2 limit ${MAX_GROUPS + 1}
  `)) as unknown as { k: string; label: string; v: unknown }[];
  let list = rows.map((r) => ({ key: r.k, label: r.label, value: Number(r.v) }));
  let truncated = false;
  if (list.length > MAX_GROUPS) {
    truncated = true;
    list = list.slice(0, MAX_GROUPS);
    // Tags can put a record in several groups, so "everything else" is only shown for one-group-per-record reports.
    if (d.groupBy !== "tag") {
      const rest = total - list.reduce((s, r) => s + r.value, 0);
      if (rest > 0) list.push({ key: "__other", label: OTHER_GROUPS, value: rest });
    }
  }
  return { definition: d, money, rows: list, total, truncated };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "7 Dec", "Week of 1 Dec", "Dec 2026". */
export function periodLabel(ymd: string, unit: "day" | "week" | "month"): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  if (unit === "month") return `${MONTHS[m - 1]} ${y}`;
  return `${unit === "week" ? "Week of " : ""}${d} ${MONTHS[m - 1]}`;
}

/** Rows for a CSV download. */
export function customReportTable(r: CustomReportResult): (string | number)[][] {
  const head = [r.definition.groupBy === "none" ? "" : REPORT_GROUPS[r.definition.groupBy], r.money ? "Value (₹)" : "Count"];
  const v = (n: number) => (r.money ? Math.round(n) / 100 : n);
  return [head, ...r.rows.map((x) => [x.label, v(x.value)]), ...(r.definition.groupBy === "none" ? [] : [["Total", v(r.total)]])];
}

// ── Saved reports ────────────────────────────────────────────────────────────────────────────────────────────────

export type SavedCustomReport = { id: string; name: string; definition: CustomReportDefinition; createdBy: string | null; createdAt: Date; updatedAt: Date };
const nameSchema = z.string().trim().min(1, "Give the report a name.").max(120, "Names can be up to 120 characters.");

function toSaved(r: typeof customReports.$inferSelect): SavedCustomReport | null {
  const def = customReportSchema.safeParse(r.definition);
  return def.success ? { id: r.id, name: r.name, definition: def.data, createdBy: r.createdBy, createdAt: r.createdAt, updatedAt: r.updatedAt } : null;
}

export async function listCustomReports(tx: UserTx, subAccountId: string): Promise<SavedCustomReport[]> {
  const rows = await tx.select().from(customReports).where(eq(customReports.subAccountId, subAccountId)).orderBy(desc(customReports.createdAt)).limit(200);
  return rows.map(toSaved).filter((r): r is SavedCustomReport => !!r);
}

export async function getCustomReport(tx: UserTx, subAccountId: string, id: string): Promise<SavedCustomReport | null> {
  if (!uuid.safeParse(id).success) return null;
  const [row] = await tx.select().from(customReports).where(and(eq(customReports.subAccountId, subAccountId), eq(customReports.id, id)));
  return row ? toSaved(row) : null;
}

export async function saveCustomReport(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: { id?: string | null; name: string; definition: z.input<typeof customReportSchema> },
): Promise<string> {
  const name = nameSchema.parse(input.name);
  const definition = customReportSchema.parse(input.definition) as unknown as Record<string, unknown>;
  try {
    if (input.id) {
      const rows = await tx
        .update(customReports)
        .set({ name, definition })
        .where(and(eq(customReports.subAccountId, scope.subAccountId), eq(customReports.id, input.id)))
        .returning({ id: customReports.id });
      if (!rows.length) throw new UserFacingError("Only the person who made this report, or an admin, can change it.");
      return rows[0]!.id;
    }
    const [row] = await tx
      .insert(customReports)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name, definition, createdBy: scope.userId })
      .returning({ id: customReports.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need Reporting to save reports here.");
    throw error;
  }
}

export async function deleteCustomReport(tx: UserTx, subAccountId: string, id: string): Promise<void> {
  if (!uuid.safeParse(id).success) throw new UserFacingError("That report no longer exists.");
  const rows = await tx.delete(customReports).where(and(eq(customReports.subAccountId, subAccountId), eq(customReports.id, id))).returning({ id: customReports.id });
  if (!rows.length) throw new UserFacingError("Only the person who made this report, or an admin, can delete it.");
}

/**
 * A report from the builder's fields (or a link's query): anything that doesn't fit the chosen source is dropped or
 * reset (a grouping it can't use becomes "Day", "value" becomes "count"), so changing the source keeps the rest.
 */
export function customReportFromParams(p: Record<string, string | undefined>): CustomReportDefinition {
  const source = (Object.keys(REPORT_SOURCES) as ReportSource[]).find((s) => s === p.source) ?? "contacts";
  const groupBy = SOURCE_GROUPS[source].find((g) => g === p.groupBy) ?? "day";
  const measure = p.measure === "value" && VALUE_SOURCES.includes(source) ? "value" : "count";
  const chart = (Object.keys(REPORT_CHARTS) as (keyof typeof REPORT_CHARTS)[]).find((c) => c === p.chart) ?? "bar";
  // The last 7, 30, 90 or 365 days are kept as `days`, as reports saved before the other presets are.
  const preset = datePreset(p.range);
  const days = REPORT_DAYS.find((d) => (preset ? `${d}d` === preset : String(d) === p.days)) ?? 30;
  const custom = !preset && isDay(p.from) && isDay(p.to) ? (resolveDateFilter(p, { tz: "Asia/Kolkata" }) as { from: string; to: string }) : null;
  const dates = custom && daysBetween(custom.from, custom.to) < MAX_REPORT_DAYS
    ? { range: "custom" as const, from: custom.from, to: custom.to }
    : preset && preset !== `${days}d` && isReportPreset(preset) ? { range: preset } : {};
  const id = (v?: string) => (v && uuid.safeParse(v).success ? v : undefined);
  const pick = <T extends string>(list: readonly T[], v?: string) => list.find((x) => x === v);
  const filters: CustomReportDefinition["filters"] =
    source === "contacts"
      ? { tag: p.tag?.trim().slice(0, 100) || undefined }
      : source === "deals"
        ? { pipelineId: id(p.pipelineId), dealStatus: pick(DEAL_STATUSES, p.dealStatus) }
        : source === "appointments"
          ? { calendarId: id(p.calendarId), appointmentStatus: pick(APPOINTMENT_STATUSES, p.appointmentStatus) }
          : { productId: id(p.productId) };
  for (const k of Object.keys(filters) as (keyof typeof filters)[]) if (filters[k] === undefined) delete filters[k];
  return customReportSchema.parse({ source, groupBy, measure, chart, days, ...dates, filters });
}

/** The builder's fields for a report (the reverse of customReportFromParams), e.g. for an Edit link. */
export function customReportParams(d: CustomReportDefinition): Record<string, string> {
  const out: Record<string, string> = { source: d.source, measure: d.measure, groupBy: d.groupBy, chart: d.chart, days: String(d.days) };
  if (d.range) out.range = d.range;
  if (d.from) out.from = d.from;
  if (d.to) out.to = d.to;
  for (const [k, v] of Object.entries(d.filters)) if (v) out[k] = String(v);
  return out;
}
export const DEAL_STATUS_OPTIONS = DEAL_STATUSES;
export const APPOINTMENT_STATUS_OPTIONS = APPOINTMENT_STATUSES;

/** The ids of the custom reports a person pinned to their dashboard (their preferences), newest pin last. */
export function pinnedReportIds(prefs: Record<string, unknown>): string[] {
  const v = prefs.dashboardReports;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && uuid.safeParse(x).success) : [];
}

/**
 * Pins a saved report to the person's own dashboard, or takes it off. Only a report they can open in this account
 * can be pinned; the list keeps the newest 24 pins (oldest dropped).
 */
export async function setReportPinned(tx: UserTx, subAccountId: string, userId: string, reportId: string, pinned: boolean): Promise<string[]> {
  if (pinned && !(await getCustomReport(tx, subAccountId, reportId))) throw new UserFacingError("That report no longer exists.");
  const current = pinnedReportIds(await getPreferences(tx, userId)).filter((id) => id !== reportId);
  const next = (pinned ? [...current, reportId] : current).slice(-DASHBOARD_REPORTS_MAX);
  await savePreferences(tx, userId, { dashboardReports: next });
  return next;
}

/** The person's pinned reports that belong to this account (RLS: ones they can read), in pin order. */
export async function dashboardReports(tx: UserTx, subAccountId: string, prefs: Record<string, unknown>): Promise<SavedCustomReport[]> {
  const ids = pinnedReportIds(prefs);
  if (!ids.length) return [];
  const rows = await tx.select().from(customReports).where(and(eq(customReports.subAccountId, subAccountId), inArray(customReports.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, toSaved(r)]));
  return ids.map((id) => byId.get(id)).filter((r): r is SavedCustomReport => !!r);
}
