import "server-only";
import { createGoal, CURRENCIES, deleteGoal, GOAL_METRIC_KEYS, GOAL_PERIODS, getGoal, goalProgress, goalView, listGoalRows, listGoals, setGoalStatus, updateGoal, UserFacingError, type GoalInput, type GoalPeriod } from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const ADMIN_ONLY = "Only admins can change goals.";
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const goalShape = {
  metric: z.enum(GOAL_METRIC_KEYS).optional().describe("new_contacts, form_submissions, appointments_booked, appointments_completed, orders_paid, revenue, deals_won, deal_value_won, webinar_registrations"),
  target: z.number().positive().max(1_000_000_000).optional().describe("A count, or for revenue / deal_value_won an amount in rupees (or the currency's main unit), e.g. 500000"),
  currency: z.enum(CURRENCIES).optional().describe("Money metrics; default INR"),
  period: z.enum(Object.keys(GOAL_PERIODS) as [GoalPeriod, ...GoalPeriod[]]).optional().describe("week, month, quarter or year (the current one, repeating; default month), or custom with starts_on / ends_on"),
  starts_on: day.nullable().optional().describe("custom: first day, YYYY-MM-DD"),
  ends_on: day.nullable().optional().describe("custom: last day, YYYY-MM-DD"),
  product_id: z.uuid().nullable().optional().describe("orders_paid / revenue: only this product"),
  calendar_id: z.uuid().nullable().optional().describe("appointments_*: only this calendar"),
  pipeline_id: z.uuid().nullable().optional().describe("deals_won / deal_value_won: only this pipeline"),
  form_id: z.uuid().nullable().optional().describe("form_submissions: only this form"),
  webinar_id: z.uuid().nullable().optional().describe("webinar_registrations: only this webinar"),
  status: z.enum(["active", "archived"]).optional(),
};
type GoalArgs = { name?: string } & { [K in keyof typeof goalShape]?: z.infer<(typeof goalShape)[K]> };

/** The changes as core takes them: only what's passed (a filter id passed as null clears the filter). */
function changes(args: GoalArgs): Partial<GoalInput> {
  const ids = { productId: args.product_id, calendarId: args.calendar_id, pipelineId: args.pipeline_id, formId: args.form_id, webinarId: args.webinar_id };
  const given = Object.entries(ids).filter(([, v]) => v !== undefined);
  const out: Partial<GoalInput> = {
    ...(args.name !== undefined ? { name: args.name } : {}),
    ...(args.metric ? { metric: args.metric } : {}),
    ...(args.target !== undefined ? { target: args.target } : {}),
    ...(args.currency ? { currency: args.currency } : {}),
    ...(args.period ? { period: args.period } : {}),
    ...(args.starts_on !== undefined ? { startsOn: args.starts_on } : {}),
    ...(args.ends_on !== undefined ? { endsOn: args.ends_on } : {}),
  };
  if (given.length) out.filter = Object.fromEntries(given.filter(([, v]) => v)) as GoalInput["filter"];
  return out;
}

/**
 * Goals as tools: the Reporting page's Goals card. Reading needs Reporting; changes are admin-only like the app
 * (goals_write policy), run as the person (row-level security), and the audit trigger logs them.
 */
export function goalTools(tool: ToolFn, ctx: McpCtx) {
  async function admin(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "reporting", { admin: ADMIN_ONLY });
    return a;
  }

  async function out(tx: UserTx, sub: string, goalId: string) {
    const g = await getGoal(tx, sub, goalId);
    if (!g) throw new UserFacingError("No goal with that id in this client account.");
    return { ...goalView(g, await goalProgress(tx, g)), url: `${ctx.origin}/s/${sub}/reporting` };
  }

  async function save(tx: UserTx, a: Awaited<ReturnType<typeof admin>>, goalId: string | null, args: GoalArgs) {
    const sub = a.scope.subAccountId;
    const c = changes(args);
    let id = goalId;
    if (id) await updateGoal(tx, sub, id, c);
    else {
      if (!c.metric || c.target === undefined) throw new UserFacingError("Give the goal a metric and a target.");
      id = (await createGoal(tx, a.scope, { name: args.name!, metric: c.metric, target: c.target, ...c }))!;
    }
    if (args.status) await setGoalStatus(tx, sub, id, args.status);
    return id;
  }

  tool(
    "list_goals",
    "A client account's goals with their progress for the current period (value, percent, dates, and whether they're on track). Amounts are in rupees (the currency's main unit).",
    { ...subArg, include_archived: z.boolean().optional() },
    async ({ sub_account_id, include_archived }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "reporting");
      const sub = a.scope.subAccountId;
      const goals = await ctx.as((tx) => listGoals(tx, sub, { archived: !!include_archived }));
      return { goals, url: `${ctx.origin}/s/${sub}/reporting` };
    },
    { readOnly: true },
  );

  tool(
    "create_goal",
    "Set a goal for a client account, e.g. ₹5,00,000 revenue this month, 40 appointments booked this week, or 100 sales of one product between two dates. Progress is counted from the account's own data in its time zone. Idempotent: a goal with the same name is updated instead (created: false). Returns the goal with its current progress.",
    { ...subArg, name: z.string().trim().min(1).max(120), ...goalShape },
    async ({ sub_account_id, ...args }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const existing = (await listGoalRows(tx, sub, { archived: true })).find((g) => same(g.name, args.name));
        const id = await save(tx, a, existing?.id ?? null, args);
        return { created: !existing, ...(await out(tx, sub, id)) };
      });
    },
  );

  tool(
    "update_goal",
    "Change a goal: name, metric, target, currency, period or dates, what it counts (product, calendar, pipeline, form or webinar; null for all), or status (archived hides it). Only what's passed changes; changing between a count and an amount needs the new target too.",
    { ...subArg, goal_id: z.uuid(), name: z.string().trim().min(1).max(120).optional(), ...goalShape },
    async ({ sub_account_id, goal_id, ...args }) => {
      const a = await admin(sub_account_id);
      return ctx.as(async (tx) => {
        await save(tx, a, goal_id, args);
        return out(tx, a.scope.subAccountId, goal_id);
      });
    },
  );

  tool(
    "delete_goal",
    "Delete a goal for good (or archive it with update_goal status archived to keep it).",
    { ...subArg, goal_id: z.uuid() },
    async ({ sub_account_id, goal_id }) => {
      const a = await admin(sub_account_id);
      await ctx.as((tx) => deleteGoal(tx, a.scope.subAccountId, goal_id));
      return { deleted: true, id: goal_id };
    },
    { destructive: true },
  );
}
