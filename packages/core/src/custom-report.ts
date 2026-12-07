import type { UserTx } from "@asr/db";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { visibleModules, type ModuleKey, type SubAccountRoleLevel } from "./modules";
import { reportDays, type ReportDays } from "./reports";

/**
 * Custom reports (docs/REPORTING.md "Custom reports"; GHL's Custom Reports): pick a data source, a measure and what to
 * group by, for the last 7, 30 or 90 days in the account's time zone. Nothing is saved: every choice is a URL
 * parameter, so a report is shared as a link. Read-only, as the signed-in person (RLS): rows in a module they can't
 * open simply aren't counted, and the page only offers sources whose module they have.
 *
 * Every group-by and measure is a fixed SQL expression picked from the whitelists below; parameters never reach SQL
 * except as bound values.
 */

export const CUSTOM_REPORT_SOURCES = {
  contacts: { label: "Contacts (new leads)", module: "contacts" },
  deals: { label: "Deals (opportunities)", module: "opportunities" },
  sales: { label: "Sales (paid orders)", module: "payments" },
  appointments: { label: "Appointments", module: "calendars" },
  forms: { label: "Form submissions", module: "funnels" },
} as const satisfies Record<string, { label: string; module: ModuleKey }>;
export type CustomReportSource = keyof typeof CUSTOM_REPORT_SOURCES;
const SOURCE_KEYS = Object.keys(CUSTOM_REPORT_SOURCES) as [CustomReportSource, ...CustomReportSource[]];

export const CUSTOM_REPORT_MEASURES = { count: "Count", value: "Total value", revenue: "Revenue" } as const;
export type CustomReportMeasure = keyof typeof CUSTOM_REPORT_MEASURES;

export const CUSTOM_REPORT_DATE_GROUPS = { day: "Day", week: "Week", month: "Month" } as const;
export type CustomReportDateGroup = keyof typeof CUSTOM_REPORT_DATE_GROUPS;

/** Most groups a category report shows; the rest are folded into one "Other" row. */
export const CUSTOM_REPORT_MAX_ROWS = 50;
export const CUSTOM_REPORT_OTHER = "Other";

const n = (v: unknown) => Number(v ?? 0);
/** Own keys only: `in` would also accept "constructor", "toString", ... from the prototype. */
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const isDateGroup = (by: string): by is CustomReportDateGroup => own(CUSTOM_REPORT_DATE_GROUPS, by);
const profileName = sql`coalesce(nullif(btrim(p.full_name), ''), p.email)`;

type GroupDef = {
  label: string;
  /** The group's key and label for each row (in the source's FROM, aliases below). An empty key means "none". */
  key: SQL;
  name: SQL;
  /** The key is a text[] and each element is its own group (tags): a row counts once per element. */
  unnest?: boolean;
  /** Label for the empty key. */
  none: string;
  /** Labels for fixed keys (statuses). */
  labels?: Record<string, string>;
};

type SourceDef = {
  /** FROM ... with the source's table as `r` and any joins the group labels need. */
  from: SQL;
  /** When the row happened (the range and the date groups). */
  at: SQL;
  where: SQL;
  /** Upper bound too (appointments can be in the future). */
  bounded: boolean;
  measures: Partial<Record<CustomReportMeasure, SQL>>;
  /** Money measures: the currency column. */
  currency?: SQL;
  groups: Record<string, GroupDef>;
};

const PROVIDERS: Record<string, string> = { razorpay: "Razorpay", stripe: "Stripe", cashfree: "Cashfree", paypal: "PayPal", phonepe: "PhonePe", manual: "Recorded by the team" };

const SOURCES: Record<CustomReportSource, SourceDef> = {
  contacts: {
    from: sql`contacts r left join profiles p on p.id = r.owner_user_id`,
    at: sql`r.created_at`,
    where: sql`true`,
    bounded: false,
    measures: { count: sql`1` },
    groups: {
      source: { label: "Source", key: sql`coalesce(nullif(btrim(r.source), ''), '')`, name: sql`btrim(r.source)`, none: "Added by the team" },
      tag: { label: "Tag", key: sql`r.tags`, name: sql`null`, unnest: true, none: "(no tag)" },
      owner: { label: "Owner", key: sql`coalesce(r.owner_user_id::text, '')`, name: profileName, none: "(no owner)" },
    },
  },
  deals: {
    from: sql`opportunities r join pipelines pl on pl.id = r.pipeline_id join pipeline_stages st on st.id = r.stage_id left join profiles p on p.id = r.owner_user_id`,
    at: sql`r.created_at`,
    where: sql`true`,
    bounded: false,
    // Deal values are rupees (numeric); reported in paise like every other amount.
    measures: { count: sql`1`, value: sql`round(r.value * 100)` },
    currency: sql`r.currency`,
    groups: {
      pipeline: { label: "Pipeline", key: sql`r.pipeline_id::text`, name: sql`pl.name`, none: "(no pipeline)" },
      stage: { label: "Stage", key: sql`r.stage_id::text`, name: sql`st.name || ' (' || pl.name || ')'`, none: "(no stage)" },
      status: { label: "Status", key: sql`r.status::text`, name: sql`r.status::text`, none: "(none)", labels: { open: "Open", won: "Won", lost: "Lost", abandoned: "Abandoned" } },
      owner: { label: "Owner", key: sql`coalesce(r.owner_user_id::text, '')`, name: profileName, none: "(no owner)" },
      lost_reason: {
        label: "Lost reason",
        key: sql`case when r.status <> 'lost' then '' else coalesce(nullif(btrim(r.lost_reason), ''), '(no reason given)') end`,
        name: sql`case when r.status <> 'lost' then '' else coalesce(nullif(btrim(r.lost_reason), ''), '(no reason given)') end`,
        none: "(not lost)",
      },
    },
  },
  sales: {
    from: sql`orders r`,
    at: sql`r.paid_at`,
    where: sql`r.status = 'paid' and r.paid_at is not null`,
    bounded: false,
    measures: { count: sql`1`, revenue: sql`(r.amount - r.refunded_amount)` },
    currency: sql`r.currency`,
    groups: {
      product: { label: "Product", key: sql`r.product_name`, name: sql`r.product_name`, none: "(no product)" },
      coupon: { label: "Coupon", key: sql`coalesce(upper(nullif(btrim(r.coupon_code), '')), '')`, name: sql`upper(btrim(r.coupon_code))`, none: "(no coupon)" },
      provider: { label: "Provider", key: sql`r.provider`, name: sql`r.provider`, none: "(none)", labels: PROVIDERS },
    },
  },
  appointments: {
    from: sql`appointments r join calendars c on c.id = r.calendar_id and c.sub_account_id = r.sub_account_id left join profiles p on p.id = r.assigned_user_id`,
    at: sql`r.starts_at`,
    // Unpaid holds of paid bookings aren't bookings yet (as in the appointment report).
    where: sql`r.status <> 'pending_payment'`,
    bounded: true,
    measures: { count: sql`1` },
    groups: {
      calendar: { label: "Calendar", key: sql`r.calendar_id::text`, name: sql`c.name`, none: "(no calendar)" },
      status: { label: "Status", key: sql`r.status`, name: sql`r.status`, none: "(none)", labels: { booked: "Booked", completed: "Showed", no_show: "No-show", cancelled: "Cancelled" } },
      assigned: { label: "Assigned to", key: sql`coalesce(r.assigned_user_id::text, '')`, name: profileName, none: "(not assigned)" },
    },
  },
  forms: {
    from: sql`form_submissions r join forms f on f.id = r.form_id and f.sub_account_id = r.sub_account_id`,
    at: sql`r.created_at`,
    where: sql`true`,
    bounded: false,
    measures: { count: sql`1` },
    groups: {
      form: { label: "Form", key: sql`r.form_id::text`, name: sql`f.name`, none: "(no form)" },
    },
  },
};

export type CustomReportOption = { key: string; label: string };
export type CustomReportOptions = { measures: CustomReportOption[]; groups: (CustomReportOption & { kind: "date" | "category" })[] };

/** What a source can measure and group by, in menu order (count first, the date groups first). */
export function customReportOptions(source: CustomReportSource): CustomReportOptions {
  const def = SOURCES[source];
  return {
    measures: (Object.keys(def.measures) as CustomReportMeasure[]).map((key) => ({ key, label: CUSTOM_REPORT_MEASURES[key] })),
    groups: [
      ...(Object.keys(CUSTOM_REPORT_DATE_GROUPS) as CustomReportDateGroup[]).map((key) => ({ key, label: CUSTOM_REPORT_DATE_GROUPS[key], kind: "date" as const })),
      ...Object.entries(def.groups).map(([key, g]) => ({ key, label: g.label, kind: "category" as const })),
    ],
  };
}

/** The sources a person can report on: those whose module they can open (`modules`: their visible module keys). */
export function customReportSources(modules: readonly string[]): CustomReportSource[] {
  return SOURCE_KEYS.filter((s) => modules.includes(CUSTOM_REPORT_SOURCES[s].module));
}

/** The sources for a person's access in an account: modules they can open that the plan hasn't locked. */
export function customReportSourcesFor(access: { level: SubAccountRoleLevel; modules: readonly string[]; features: Record<string, string> }): CustomReportSource[] {
  return customReportSources(visibleModules(access.level, access.modules).filter((m) => access.features[m.key] !== "locked").map((m) => m.key));
}

/** A search parameter as one string (Next.js gives repeated ones as an array). */
const one = (v: unknown) => (Array.isArray(v) ? v[0] : v);

/**
 * The report's URL parameters: `source`, `measure`, `by`, `days` and an optional `tag`. Never throws: a bad or unknown
 * value falls back to the default, and a measure or group the source doesn't have falls back to Count / Day.
 */
export const customReportInput = z
  .preprocess(
    (v) => (v && typeof v === "object" ? v : {}),
    z.object({
      source: z.preprocess(one, z.enum(SOURCE_KEYS)).catch("contacts"),
      measure: z.preprocess(one, z.string()).catch("count"),
      by: z.preprocess(one, z.string()).catch("day"),
      days: z.preprocess(one, z.unknown()).transform((v): ReportDays => reportDays(v)),
      tag: z
        .preprocess(one, z.string().trim().max(100))
        .optional()
        .catch(undefined)
        .transform((v) => v || undefined),
    }),
  )
  .transform((v) => {
    const def = SOURCES[v.source];
    const measure: CustomReportMeasure = own(def.measures, v.measure) ? (v.measure as CustomReportMeasure) : "count";
    const by = isDateGroup(v.by) || own(def.groups, v.by) ? v.by : "day";
    return { source: v.source, measure, by, days: v.days, ...(v.tag ? { tag: v.tag } : {}) };
  });
export type CustomReportInput = { source: CustomReportSource; measure: CustomReportMeasure; by: string; days: ReportDays; tag?: string };

/** Parses search parameters (or anything) into a valid report input, with defaults for whatever is missing or wrong. */
export function parseCustomReport(params: unknown): CustomReportInput {
  const r = customReportInput.safeParse(params);
  return r.success ? r.data : { source: "contacts", measure: "count", by: "day", days: reportDays(undefined) };
}

/** The report's query string, in a fixed order (links, the CSV route). */
export function customReportQuery(input: CustomReportInput): string {
  const q = new URLSearchParams({ source: input.source, measure: input.measure, by: input.by, days: String(input.days) });
  if (input.tag) q.set("tag", input.tag);
  return q.toString();
}

export type CustomReportRow = { key: string; label: string; value: number; count: number };
export type CustomReport = {
  input: CustomReportInput;
  /** "date": one row per day / week / month in the range, oldest first. "category": biggest first, at most 50. */
  kind: "date" | "category";
  /** The measure over every row in the range (a contact with several tags counts once here). */
  total: number;
  /** How many records are in the range. */
  count: number;
  rows: CustomReportRow[];
  measure: CustomReportMeasure;
  /** Money measures: amounts are in the currency's smallest unit (paise), for formatMoney. Null for counts. */
  currency: string | null;
};

const SHORT_DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const MONTH = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });

/** A date bucket's label: "7 Dec", "Week of 7 Dec", "Dec 2026" (`key` is the bucket's first day, YYYY-MM-DD). */
export function customReportDateLabel(by: string, key: string): string {
  const d = new Date(`${key}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return key;
  return by === "month" ? MONTH.format(d) : by === "week" ? `Week of ${SHORT_DAY.format(d)}` : SHORT_DAY.format(d);
}

/** Runs a custom report as the signed-in person (RLS). `now` is for tests. */
export async function runCustomReport(tx: UserTx, subAccountId: string, input: CustomReportInput, now: Date = new Date()): Promise<CustomReport> {
  const def = SOURCES[input.source];
  const measure: CustomReportMeasure = own(def.measures, input.measure) ? input.measure : "count";
  const group = own(def.groups, input.by) ? def.groups[input.by]! : null;
  const isDate = !group;
  const by = group || isDateGroup(input.by) ? input.by : "day";
  const unit: CustomReportDateGroup = isDateGroup(by) ? by : "day";

  const tz = sql`coalesce((select nullif(timezone, '') from sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const today = sql`(${now.toISOString()}::timestamptz at time zone ${tz})::date`;
  const firstDay = sql`(${today} - (${input.days}::int - 1))`;
  const since = sql`(${firstDay}::timestamp at time zone ${tz})`;
  const until = sql`((${today} + 1)::timestamp at time zone ${tz})`;
  const money = measure !== "count" && def.currency ? def.currency : null;
  const tagFilter = input.tag
    ? input.source === "contacts"
      ? sql`and ${input.tag} = any(r.tags)`
      : sql`and exists (select 1 from contacts tc where tc.id = r.contact_id and ${input.tag} = any(tc.tags))`
    : sql``;
  // Money measures add up one currency: the one with the most in the range (accounts sell in one currency almost always).
  const currencyFilter = money
    ? sql`and ${money} = (select ${money} from ${def.from} where r.sub_account_id = ${subAccountId} and ${def.where} and ${def.at} >= ${since}
        ${def.bounded ? sql`and ${def.at} < ${until}` : sql``} ${tagFilter} group by 1 order by sum(${def.measures[measure]!}) desc, 1 limit 1)`
    : sql``;
  const bucket = sql`to_char(date_trunc(${unit}, ${def.at} at time zone ${tz}), 'YYYY-MM-DD')`;

  const keyCol = group ? group.key : bucket;
  const nameCol = group ? group.name : sql`null::text`;
  const groupFrom = group?.unnest
    ? sql`base cross join lateral unnest(case when cardinality(base.key) = 0 then array['']::text[] else base.key end) as u(k)`
    : sql`base`;
  const groupKey = group?.unnest ? sql`u.k` : sql`base.key`;
  const groupName = group?.unnest ? sql`u.k` : sql`base.name`;
  const series = isDate
    ? sql`(select coalesce(json_agg(to_char(d, 'YYYY-MM-DD') order by d), '[]') from generate_series(date_trunc(${unit}, ${firstDay}::timestamp),
        date_trunc(${unit}, ${today}::timestamp), (${`1 ${unit}`})::interval) as d)`
    : sql`'[]'::json`;

  const [row] = (await tx.execute(sql`
    with base as materialized (
      select ${keyCol} as key, ${nameCol} as name, ${def.measures[measure]!} as v ${money ? sql`, ${money} as currency` : sql``}
      from ${def.from}
      where r.sub_account_id = ${subAccountId} and ${def.where} and ${def.at} >= ${since} ${def.bounded ? sql`and ${def.at} < ${until}` : sql``}
        ${tagFilter} ${currencyFilter}
    ),
    g as (
      select ${groupKey} as key, min(${groupName}) as name, count(*) as count, coalesce(sum(base.v), 0) as value
      from ${groupFrom} group by 1
    )
    select (select count(*) from base) as count, (select coalesce(sum(v), 0) from base) as total,
      ${money ? sql`(select min(currency) from base)` : sql`null::text`} as currency,
      (select coalesce(json_agg(json_build_object('key', key, 'name', name, 'count', count, 'value', value)), '[]') from g) as groups,
      ${series} as series
  `)) as unknown as Record<string, unknown>[];

  const groups = (row?.groups as { key: string | null; name: string | null; count: unknown; value: unknown }[]) ?? [];
  let rows: CustomReportRow[];
  if (!group) {
    const byKey = new Map(groups.map((x) => [String(x.key), x]));
    rows = ((row?.series as string[]) ?? []).map((key) => {
      const x = byKey.get(key);
      return { key, label: customReportDateLabel(unit, key), value: n(x?.value), count: n(x?.count) };
    });
  } else {
    const all = groups
      .map((x) => {
        const key = x.key ?? "";
        const raw = key === "" ? group.none : (group.labels && own(group.labels, key) ? group.labels[key]! : x.name || key);
        return { key, label: raw, value: n(x.value), count: n(x.count) };
      })
      .sort((a, b) => b.value - a.value || b.count - a.count || a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
    rows = customReportFoldOther(all);
  }
  const currency = money ? ((row?.currency as string | null) ?? "INR") : null;
  return { input: { ...input, measure, by }, kind: group ? "category" : "date", total: n(row?.total), count: n(row?.count), rows, measure, currency };
}

/** Keeps the biggest groups and adds up the rest as "Other", so there are at most CUSTOM_REPORT_MAX_ROWS rows. */
export function customReportFoldOther(rows: CustomReportRow[], max = CUSTOM_REPORT_MAX_ROWS): CustomReportRow[] {
  if (rows.length <= max) return rows;
  const kept = rows.slice(0, max - 1);
  const rest = rows.slice(max - 1);
  return [...kept, { key: "__other__", label: CUSTOM_REPORT_OTHER, value: rest.reduce((s, r) => s + r.value, 0), count: rest.reduce((s, r) => s + r.count, 0) }];
}

/** Share of the total, 0-1 (null when the total is 0). */
export const customReportShare = (r: Pick<CustomReport, "total">, value: number) => (r.total ? value / r.total : null);

/** The column heading for the group. */
export function customReportGroupLabel(source: CustomReportSource, by: string): string {
  if (isDateGroup(by)) return CUSTOM_REPORT_DATE_GROUPS[by];
  return own(SOURCES[source].groups, by) ? SOURCES[source].groups[by]!.label : "Day";
}

/** The report as CSV rows (header first); money in the currency's main unit (rupees), shares in %. The route escapes cells. */
export function customReportTable(r: CustomReport): (string | number)[][] {
  const money = r.currency != null;
  const val = (v: number) => (money ? Math.round(v) / 100 : v);
  const head = money ? `${CUSTOM_REPORT_MEASURES[r.measure]} (${r.currency})` : CUSTOM_REPORT_MEASURES[r.measure];
  const pct = (v: number) => {
    const s = customReportShare(r, v);
    return s == null ? "" : Math.round(s * 1000) / 10;
  };
  return [
    [customReportGroupLabel(r.input.source, r.input.by), head, ...(money ? ["Count"] : []), "Share %"],
    ...r.rows.map((x) => [r.kind === "date" ? x.key : x.label, val(x.value), ...(money ? [x.count] : []), pct(x.value)]),
    ["Total", val(r.total), ...(money ? [r.count] : []), r.total ? 100 : ""],
  ];
}
