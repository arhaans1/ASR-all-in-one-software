/**
 * The client account's Dashboard (docs/REPORTING.md "Dashboard"): GHL's home screen. Each widget belongs to a module
 * and shows only to people who can open it; everything is read as the signed-in person (row-level security). Each
 * person picks which widgets show and in what order, saved in their own preferences (`dashboard`), the same for every
 * account they open.
 */
import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { contactDisplayName } from "./contacts";
import { listTasks, taskCounts, type TaskRow } from "./contact-tasks";
import type { ModuleKey } from "./modules";

export const DASHBOARD_WIDGETS = [
  { key: "numbers", label: "Key numbers (last 30 days)", module: "reporting" },
  { key: "tasks", label: "My tasks", module: "contacts" },
  { key: "appointments", label: "Upcoming appointments", module: "calendars" },
  {
    key: "conversations",
    label: "Unread conversations",
    module: "conversations",
  },
  { key: "deals", label: "Open deals", module: "opportunities" },
  { key: "leads", label: "Newest contacts", module: "contacts" },
] as const satisfies readonly {
  key: string;
  label: string;
  module: ModuleKey;
}[];

export type DashboardWidget = (typeof DASHBOARD_WIDGETS)[number]["key"];
const WIDGET_KEYS = DASHBOARD_WIDGETS.map((w) => w.key) as [
  DashboardWidget,
  ...DashboardWidget[],
];

/** What a person saved: the order of the widgets and the ones they hid. */
export const dashboardLayout = z
  .object({
    order: z.array(z.enum(WIDGET_KEYS)).max(WIDGET_KEYS.length),
    hidden: z.array(z.enum(WIDGET_KEYS)).max(WIDGET_KEYS.length),
  })
  .strict();
export type DashboardLayout = z.infer<typeof dashboardLayout>;

export type DashboardSlot = {
  key: DashboardWidget;
  label: string;
  shown: boolean;
};

/**
 * The widgets this person can see (their modules), in their saved order (widgets added since come last, in the
 * default order), each marked shown or hidden. A saved layout that no longer parses is ignored.
 */
export function dashboardSlots(
  saved: unknown,
  modules: readonly string[],
): DashboardSlot[] {
  const layout = dashboardLayout.safeParse(saved);
  const order = layout.success ? layout.data.order : [];
  const hidden = new Set(layout.success ? layout.data.hidden : []);
  const keys = [...new Set([...order, ...WIDGET_KEYS])];
  return keys
    .map((key) => DASHBOARD_WIDGETS.find((w) => w.key === key)!)
    .filter((w) => modules.includes(w.module))
    .map((w) => ({ key: w.key, label: w.label, shown: !hidden.has(w.key) }));
}

/** Turns the editor's list (every widget the person can see, in order, shown or not) into what is saved. */
export function layoutFromSlots(
  slots: { key: string; shown: boolean }[],
): DashboardLayout {
  const known = slots.filter(
    (s): s is { key: DashboardWidget; shown: boolean } =>
      (WIDGET_KEYS as string[]).includes(s.key),
  );
  const order = [...new Set(known.map((s) => s.key))];
  return dashboardLayout.parse({
    order,
    hidden: order.filter(
      (k) => known.find((s) => s.key === k)?.shown === false,
    ),
  });
}

export type DashboardTasks = {
  counts: { open: number; overdue: number; today: number };
  next: TaskRow[];
};

/** The person's own open tasks: how many, how many overdue or due today, and the next five by due time. */
export async function dashboardTasks(
  tx: UserTx,
  subAccountId: string,
  userId: string,
  now = new Date(),
): Promise<DashboardTasks> {
  const counts = await taskCounts(tx, subAccountId, { assignee: userId, now });
  const next = await listTasks(tx, subAccountId, {
    view: "open",
    assignee: userId,
    limit: 5,
    now,
  });
  return {
    counts: { open: counts.open, overdue: counts.overdue, today: counts.today },
    next,
  };
}

export type DashboardAppointment = {
  id: string;
  startsAt: Date;
  calendarName: string;
  contactId: string | null;
  contactName: string | null;
  assignedName: string | null;
  status: string;
};

/** Appointments in the next seven days that aren't cancelled (up to six), and how many there are in all. */
export async function dashboardAppointments(
  tx: UserTx,
  subAccountId: string,
  now = new Date(),
): Promise<{ total: number; next: DashboardAppointment[] }> {
  const rows = await tx.execute<{
    id: string;
    starts_at: string;
    calendar_name: string;
    contact_id: string | null;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    phone: string | null;
    assigned_name: string | null;
    status: string;
    total: number;
  }>(sql`
    select a.id, a.starts_at, c.name as calendar_name, a.contact_id, ct.first_name, ct.last_name, ct.email, ct.phone, a.status,
      (select coalesce(nullif(p.full_name, ''), p.email) from public.profiles p where p.id = a.assigned_user_id) as assigned_name,
      count(*) over ()::int as total
    from public.appointments a
    join public.calendars c on c.id = a.calendar_id
    left join public.contacts ct on ct.id = a.contact_id
    where a.sub_account_id = ${subAccountId}::uuid and a.status not in ('cancelled', 'pending_payment')
      and a.starts_at >= ${now.toISOString()}::timestamptz and a.starts_at < ${now.toISOString()}::timestamptz + interval '7 days'
    order by a.starts_at
    limit 6`);
  return {
    total: rows[0]?.total ?? 0,
    next: rows.map((r) => ({
      id: r.id,
      startsAt: new Date(r.starts_at),
      calendarName: r.calendar_name,
      contactId: r.contact_id,
      contactName: r.contact_id
        ? contactDisplayName({
            firstName: r.first_name,
            lastName: r.last_name,
            email: r.email,
            phone: r.phone,
          })
        : null,
      assignedName: r.assigned_name,
      status: r.status,
    })),
  };
}

export type DashboardConversation = {
  id: string;
  contactName: string;
  unreadCount: number;
  lastMessageAt: Date | null;
  preview: string | null;
};

/** Conversations with unread messages: how many, and the five with the latest message. */
export async function dashboardConversations(
  tx: UserTx,
  subAccountId: string,
): Promise<{ total: number; latest: DashboardConversation[] }> {
  const rows = await tx.execute<{
    id: string;
    unread_count: number;
    last_message_at: string | null;
    last_message_preview: string | null;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    phone: string | null;
    total: number;
  }>(sql`
    select cv.id, cv.unread_count, cv.last_message_at, cv.last_message_preview, ct.first_name, ct.last_name, ct.email, ct.phone,
      count(*) over ()::int as total
    from public.conversations cv
    join public.contacts ct on ct.id = cv.contact_id
    where cv.sub_account_id = ${subAccountId}::uuid and cv.unread_count > 0 and ct.messages_blocked_at is null
    order by cv.last_message_at desc nulls last
    limit 5`);
  return {
    total: rows[0]?.total ?? 0,
    latest: rows.map((r) => ({
      id: r.id,
      contactName: contactDisplayName({
        firstName: r.first_name,
        lastName: r.last_name,
        email: r.email,
        phone: r.phone,
      }),
      unreadCount: Number(r.unread_count),
      lastMessageAt: r.last_message_at ? new Date(r.last_message_at) : null,
      preview: r.last_message_preview,
    })),
  };
}

export type DashboardDeals = {
  open: number;
  openValue: number;
  wonThisMonth: number;
  wonValueThisMonth: number;
  pipelines: { id: string; name: string; deals: number; value: number }[];
};

/** Open deals (count and value, per pipeline) and deals won this calendar month in the account's time zone. */
export async function dashboardDeals(
  tx: UserTx,
  subAccountId: string,
): Promise<DashboardDeals> {
  const tz = sql`coalesce((select nullif(timezone, '') from public.sub_accounts where id = ${subAccountId}::uuid), 'Asia/Kolkata')`;
  const [row] = await tx.execute<{
    open: number;
    open_value: string;
    won: number;
    won_value: string;
    pipelines: { id: string; name: string; deals: number; value: string }[];
  }>(sql`
    with o as materialized (
      select pipeline_id, status, value, won_at from public.opportunities
      where sub_account_id = ${subAccountId}::uuid
        and (status = 'open' or (status = 'won' and won_at >= (date_trunc('month', now() at time zone ${tz}) at time zone ${tz}))))
    select
      (select count(*) from o where status = 'open')::int as open,
      (select coalesce(sum(value), 0) from o where status = 'open') as open_value,
      (select count(*) from o where status = 'won')::int as won,
      (select coalesce(sum(value), 0) from o where status = 'won') as won_value,
      (select coalesce(json_agg(json_build_object('id', p.id, 'name', p.name, 'deals', x.deals, 'value', x.value) order by x.value desc, p.name), '[]')
        from (select pipeline_id, count(*)::int as deals, coalesce(sum(value), 0) as value from o where status = 'open' group by pipeline_id) x
        join public.pipelines p on p.id = x.pipeline_id) as pipelines`);
  return {
    open: row?.open ?? 0,
    openValue: Number(row?.open_value ?? 0),
    wonThisMonth: row?.won ?? 0,
    wonValueThisMonth: Number(row?.won_value ?? 0),
    pipelines: (row?.pipelines ?? [])
      .slice(0, 5)
      .map((p) => ({
        id: p.id,
        name: p.name,
        deals: Number(p.deals),
        value: Number(p.value),
      })),
  };
}

export type DashboardLead = {
  id: string;
  name: string;
  source: string | null;
  createdAt: Date;
};

/** The five newest contacts, and how many were added today (the account's day). */
export async function dashboardLeads(
  tx: UserTx,
  subAccountId: string,
): Promise<{ today: number; latest: DashboardLead[] }> {
  const tz = sql`coalesce((select nullif(timezone, '') from public.sub_accounts where id = ${subAccountId}::uuid), 'Asia/Kolkata')`;
  const [counts] = await tx.execute<{ today: number }>(sql`
    select count(*)::int as today from public.contacts
    where sub_account_id = ${subAccountId}::uuid and created_at >= (((now() at time zone ${tz})::date)::timestamp at time zone ${tz})`);
  const rows = await tx.execute<{
    id: string;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    phone: string | null;
    source: string | null;
    created_at: string;
  }>(sql`
    select id, first_name, last_name, email, phone, source, created_at from public.contacts
    where sub_account_id = ${subAccountId}::uuid order by created_at desc limit 5`);
  return {
    today: counts?.today ?? 0,
    latest: rows.map((r) => ({
      id: r.id,
      name: contactDisplayName({
        firstName: r.first_name,
        lastName: r.last_name,
        email: r.email,
        phone: r.phone,
      }),
      source: r.source?.trim() || null,
      createdAt: new Date(r.created_at),
    })),
  };
}
