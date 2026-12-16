import "server-only";
import {
  assertTeamSide,
  cancelEnrollment,
  deleteCalendar,
  deleteCustomReport,
  deleteCustomValue,
  deleteProject,
  deleteTeamNote,
  deleteWorkflow,
  deleteWorkflows,
  duplicateWorkflow,
  getCalendar,
  getCustomReport,
  getEnrollment,
  getProject,
  getWorkflow,
  listCustomValues,
  listTeamNotes,
  UserFacingError,
  WORKFLOW_BULK_MAX,
  workflowDeleteImpact,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Deleting and copying things the team deletes or copies in the app: automations (and stopping one contact's run),
 * calendars, custom values, saved custom reports, projects and team notes. Each runs as the person
 * under RLS; a delete RLS refuses would change nothing silently, so the item is looked up first and again afterwards.
 */
export function lifecycleTools(tool: ToolFn, ctx: McpCtx) {
  /** Runs `remove` when `find` sees the item, then refuses when it's still there (not allowed). */
  async function removeChecked(find: () => Promise<unknown>, remove: () => Promise<unknown>, missing: string, notAllowed: string) {
    if (!(await find())) throw new UserFacingError(missing);
    await remove();
    if (await find()) throw new UserFacingError(notAllowed);
    return { ok: true };
  }

  // ── Automations ──
  tool(
    "delete_workflow",
    "Delete an automation for good: its steps, history and contacts' runs (running ones stop). Needs \"Delete automations\". Ask the user first. To stop it for now, pause it with set_workflow_status instead; for several at once, delete_workflows.",
    { ...subArg, workflow_id: z.uuid() },
    async ({ sub_account_id, workflow_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "automations");
      const sub = a.scope.subAccountId;
      return removeChecked(
        () => ctx.as((tx) => getWorkflow(tx, sub, workflow_id)),
        () => ctx.as((tx) => deleteWorkflow(tx, sub, workflow_id)),
        "No automation with that id in this client account.",
        "You can't delete this automation.",
      );
    },
    { destructive: true },
  );

  tool(
    "delete_workflows",
    `Delete several automations for good in one go (up to ${WORKFLOW_BULK_MAX}): their steps, history and contacts' runs (running ones stop; messages already sent stay). Needs "Delete automations". Ask the user first, naming them and saying how many contacts are in progress. All or nothing. Returns the ones deleted, contacts_stopped, ids that aren't in this client account (not_found), and references: other automations whose "Start / End another automation" step or "Email opened or link clicked" trigger named one (those steps are now skipped; offer to fix them). To stop them for now, pause each with set_workflow_status instead.`,
    { ...subArg, workflow_ids: z.array(z.uuid()).min(1).max(WORKFLOW_BULK_MAX) },
    async ({ sub_account_id, workflow_ids }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "automations");
      const sub = a.scope.subAccountId;
      const impact = await ctx.as((tx) => workflowDeleteImpact(tx, sub, workflow_ids));
      const known = new Set(impact.workflows.map((w) => w.id));
      const notFound = [...new Set(workflow_ids)].filter((id) => !known.has(id));
      if (!known.size) throw new UserFacingError("None of those automations are in this client account.");
      const deleted = await ctx.as((tx) => deleteWorkflows(tx, sub, [...known]));
      return {
        deleted: deleted.length,
        workflows: deleted,
        contacts_stopped: impact.inProgress,
        not_found: notFound,
        references: impact.references.map((r) => ({ workflow_id: r.id, workflow_name: r.name, status: r.status, uses: r.targetId, uses_name: r.targetName, how: r.kind })),
      };
    },
    { destructive: true },
  );

  tool(
    "duplicate_workflow",
    "Copy an automation as a new draft (\"<name> (copy)\") with the same trigger, steps, exit goals and settings; no contacts. An incoming-webhook trigger gets its own new link.",
    { ...subArg, workflow_id: z.uuid() },
    async ({ sub_account_id, workflow_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "automations");
      const sub = a.scope.subAccountId;
      const id = await ctx.as((tx) => duplicateWorkflow(tx, a.scope, workflow_id));
      const wf = await ctx.as((tx) => getWorkflow(tx, sub, id));
      return { id, name: wf?.name ?? null, status: wf?.status ?? "draft", url: `${ctx.origin}/s/${sub}/automations/${id}` };
    },
  );

  tool(
    "stop_workflow_run",
    "Stop one contact's run of an automation (admins), like Stop in the automation's activity. enrollment_id comes from get_workflow's recent activity. The contact can be started again later.",
    { ...subArg, workflow_id: z.uuid(), enrollment_id: z.uuid() },
    async ({ sub_account_id, workflow_id, enrollment_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "automations", { admin: "Only admins can stop a contact's automation." });
      const sub = a.scope.subAccountId;
      const e = await ctx.as((tx) => getEnrollment(tx, sub, enrollment_id));
      if (!e || e.workflowId !== workflow_id) throw new UserFacingError("No run with that id in this automation.");
      if (e.status !== "active") return { ok: true, status: e.status, note: "This run had already ended." };
      await ctx.as((tx) => cancelEnrollment(tx, enrollment_id));
      return { ok: true, status: "cancelled" };
    },
    { destructive: true },
  );

  // ── Calendars ──
  tool(
    "delete_calendar",
    "Delete a calendar for good (admins): its booking page stops working and its appointments go with it. Ask the user first; to stop bookings for now, set status paused with update_calendar instead.",
    { ...subArg, calendar_id: z.uuid() },
    async ({ sub_account_id, calendar_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "calendars", { admin: "Only admins can delete calendars." });
      const sub = a.scope.subAccountId;
      return removeChecked(
        () => ctx.as((tx) => getCalendar(tx, sub, calendar_id)),
        () => ctx.as((tx) => deleteCalendar(tx, sub, calendar_id)),
        "No calendar with that id in this client account.",
        "You can't delete this calendar.",
      );
    },
    { destructive: true },
  );

  // ── Custom values ──
  tool(
    "delete_custom_value",
    "Delete a custom value (admins). Pages, emails and automations that use {{custom_values.<key>}} then show nothing there. Ask the user first. Ids from list_custom_values.",
    { ...subArg, custom_value_id: z.uuid() },
    async ({ sub_account_id, custom_value_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const v = (await ctx.as((tx) => listCustomValues(tx, sub))).find((x) => x.id === custom_value_id);
      if (!v) throw new UserFacingError("No custom value with that id in this client account.");
      await ctx.as((tx) => deleteCustomValue(tx, sub, custom_value_id));
      return { ok: true, key: v.key };
    },
    { destructive: true },
  );

  // ── Custom reports ──
  tool(
    "delete_custom_report",
    "Delete a saved custom report (its author or an admin). Ids from list_custom_reports.",
    { ...subArg, report_id: z.uuid() },
    async ({ sub_account_id, report_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "reporting");
      const sub = a.scope.subAccountId;
      if (!(await ctx.as((tx) => getCustomReport(tx, sub, report_id)))) throw new UserFacingError("No saved report with that id in this client account.");
      await ctx.as((tx) => deleteCustomReport(tx, sub, report_id));
      return { ok: true };
    },
    { destructive: true },
  );

  // ── Projects and team notes ──
  tool(
    "delete_project",
    "Delete a project with its board, updates and notes. Ask the user first; set_project_status can mark it done or on hold instead.",
    { ...subArg, project_id: z.uuid() },
    async ({ sub_account_id, project_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "projects");
      assertTeamSide(a);
      const sub = a.scope.subAccountId;
      return removeChecked(
        () => ctx.as((tx) => getProject(tx, sub, project_id)),
        () => ctx.as((tx) => deleteProject(tx, sub, project_id)),
        "No project with that id in this client account.",
        "You can't delete this project.",
      );
    },
    { destructive: true },
  );

  tool(
    "delete_team_note",
    "Delete one of the client account's team notes. Ids from list_team_notes.",
    { ...subArg, note_id: z.uuid() },
    async ({ sub_account_id, note_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const has = async () => (await ctx.as((tx) => listTeamNotes(tx, sub))).some((n) => n.id === note_id);
      return removeChecked(has, () => ctx.as((tx) => deleteTeamNote(tx, sub, note_id)), "No team note with that id in this client account.", "You can't delete this note.");
    },
    { destructive: true },
  );
}
