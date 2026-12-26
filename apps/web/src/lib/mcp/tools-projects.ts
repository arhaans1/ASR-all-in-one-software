import "server-only";
import {
  applyBoardOp,
  applyIntakeToCamInputs,
  applyProjectTemplate,
  intakeLinkRecipients,
  normalizeFunnelKey,
  teamApplyIntakeTaxProfile,
  teamConnectIntakeGateway,
  changeFunnelType,
  launchProjectIfNone,
  launchProject,
  getIntakeOverview,
  boardOp,
  canArchiveProjects,
  createProject,
  createTeamNote,
  createTeamTask,
  getAgencyAccess,
  getProject,
  assertTeamSide,
  lockedProjectView,
  projectLocked,
  seesClientSide,
  deleteTeamTask,
  getTeamBoard,
  getTeamCard,
  listPreviousDone,
  archiveTeamTasks,
  unassignTeamTask,
  getTeamChat,
  handTeamTask,
  listProjects,
  listTeamChats,
  listTeamNotes,
  markTeamChatRead,
  postTeamChat,
  saveProjectNotes,
  saveTeamNote,
  setProjectStatus,
  updateTeamTask,
  UserFacingError,
} from "@asr/core";
import { PROJECT_STATUSES } from "@asr/core/project-templates";

/** A funnel type key: one of the agency's (list_agency_funnel_types); the old VSL / Webinar / CAM spellings still work. */
const funnelKey = z.string().min(2).max(64).describe("A funnel type key from list_agency_funnel_types (built-in keys like vsl_call, or the agency's own agency_… keys)");
import { z } from "zod";
import { sendSignInLink } from "@/lib/supabase/sign-in-link";
import { requireModuleAccess } from "./access";
import { sendCommWebhooksSoon } from "../comm-webhooks";
import { subArg, type McpCtx, type ToolFn } from "./context";

const PROJECT_STATUS_VALUES = PROJECT_STATUSES.map((s) => s.value) as [string, ...string[]];

/** Client projects (one board per funnel type) and the agency team's workspace (boards, team chat, quick notes). */
export function projectTools(tool: ToolFn, ctx: McpCtx) {
  const projectUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/dashboard/project?project=${id}`;
  const agency = async (agencyId: string) => {
    const a = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!a) throw new UserFacingError("You're not a member of that agency.");
    return a;
  };

  // ── Projects ──
  tool(
    "list_projects",
    "Client projects with status, progress and next steps. Pass sub_account_id for one client, or agency_id for every client of an agency (archived projects only for the agency owner).",
    { ...subArg, agency_id: z.uuid().optional() },
    async ({ sub_account_id, agency_id }) => {
      if (agency_id && !sub_account_id) {
        await agency(agency_id);
        // Archived projects are the agency owner's only (docs/COMM-HUB.md "Archived clients").
        return ctx.as(async (tx) => {
          const archive = await canArchiveProjects(tx, agency_id);
          return (await listProjects(tx, { agencyId: agency_id })).filter((p) => archive || p.status !== "archived");
        });
      }
      const a = await ctx.account(sub_account_id);
      const list = await ctx.as((tx) => listProjects(tx, { subAccountId: a.scope.subAccountId }));
      // The client's own people get the same locked answer as get_project until onboarding is done.
      if (!seesClientSide(a)) return list;
      return list.map((p) => (p.locked ? { id: p.id, name: p.name, locked: true, message: "The project overview unlocks once onboarding is complete.", url: `${ctx.origin}/s/${a.scope.subAccountId}/dashboard/onboarding` } : p));
    },
    { readOnly: true },
  );

  tool("get_project", "A project's phases and tasks (team and client tasks, due dates, done), notes and links.", { ...subArg, project_id: z.uuid() }, async ({ sub_account_id, project_id }) => {
    const a = await ctx.account(sub_account_id);
    const p = await ctx.as((tx) => getProject(tx, a.scope.subAccountId, project_id));
    if (!p) throw new UserFacingError("No project with that id.");
    // The client's own people see what the app shows them: until onboarding is done, only the onboarding steps.
    if (seesClientSide(a) && projectLocked(p.phases)) return { ...lockedProjectView(p), url: `${ctx.origin}/s/${a.scope.subAccountId}/dashboard/onboarding` };
    // Team notes are the team's only (the database returns none to the client side either).
    return { ...p, notes: seesClientSide(a) ? null : p.notes, url: projectUrl(a.scope.subAccountId, project_id) };
  }, { readOnly: true });

  tool(
    "get_client_intake",
    "The client's onboarding form (it replaces the Drive worksheet): status, completion, answers by section with question labels, which logins were shared (never their values), uploaded logo / photos / testimonials, and what's waiting for the team (GST details, Razorpay keys).",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const o = await ctx.as((tx) => getIntakeOverview(tx, sub));
      return {
        status: o.status,
        completion: o.completion,
        submittedAt: o.submittedAt,
        updatedAt: o.updatedAt,
        sections: o.sections,
        loginsShared: o.secretsSaved.map((s) => ({ kind: s.kind, savedAt: s.updatedAt })),
        files: o.uploads.map((u) => ({ kind: u.kind, name: u.name, url: u.url, mime: u.mime })),
        waitingForTeam: o.pending,
        url: `${ctx.origin}/s/${sub}/dashboard/onboarding`,
      };
    },
    { readOnly: true },
  );

  tool(
    "use_intake_for_cam_inputs",
    "Copy the onboarding form's facts (founder name, story, credentials, guarantee, buyer notes, uploaded logo and photos) into a funnel's CAM inputs. Only empty CAM fields are filled; nothing already written is overwritten. Leave funnel_id out for the account-wide CAM inputs.",
    { ...subArg, funnel_id: z.uuid().optional() },
    async ({ sub_account_id, funnel_id }) => {
      const a = await ctx.account(sub_account_id);
      assertTeamSide(a);
      return ctx.as((tx) => applyIntakeToCamInputs(tx, a.scope, funnel_id ?? null));
    },
  );

  /** The team's side of a client account's onboarding (the project's Intake tab): Projects, and never the client side. */
  const teamSide = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "projects");
    assertTeamSide(a);
    return a;
  };

  tool(
    "apply_intake_gst_details",
    "Copy the GST details the client gave in the onboarding form (GSTIN, legal name and address) into the account's GST invoice profile, when the client couldn't save them themselves (get_client_intake waitingForTeam.taxProfile). Team only.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await teamSide(sub_account_id);
      const result = await ctx.as((tx) => teamApplyIntakeTaxProfile(tx, a.scope));
      if (!result) throw new UserFacingError("The client hasn't given a GSTIN and legal name yet.");
      return { saved: true };
    },
  );

  tool(
    "connect_intake_razorpay",
    "Connect the client's Razorpay with the Key ID and Key Secret they shared in the onboarding form (get_client_intake waitingForTeam.gatewayKey). Razorpay checks the keys first; the shared copy of the secret is then removed. The secret is never shown. Needs permission to see shared logins and to connect payment accounts. Ask the user first.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await teamSide(sub_account_id);
      await ctx.as((tx) => teamConnectIntakeGateway(tx, a.scope));
      return { connected: "razorpay" };
    },
  );

  tool(
    "send_onboarding_form_link",
    "Email one of the client account's own people (user_id from list_account_people: an admin, or someone with Onboarding) a one-time sign-in link that opens their onboarding form. It never creates an account. Ask the user first.",
    { ...subArg, user_id: z.uuid() },
    async ({ sub_account_id, user_id }) => {
      const a = await teamSide(sub_account_id);
      const sub = a.scope.subAccountId;
      const people = (await ctx.as((tx) => intakeLinkRecipients(tx, sub))) ?? [];
      const person = people.find((p) => p.userId === user_id);
      if (!person) {
        throw new UserFacingError(
          people.length ? `That person can't be sent the form link. People who can: ${people.map((p) => `${p.name ?? p.email} (${p.userId})`).join(", ")}.` : "No one in this client account can be sent the form link yet. Invite the client from Team first.",
        );
      }
      const result = await sendSignInLink(person.email, `/s/${sub}/dashboard/onboarding`);
      if (result === "rate_limited") throw new UserFacingError("Too many links were sent just now. Try again in a minute.");
      if (result === "no_account") throw new UserFacingError("That person hasn't finished setting up their sign-in yet. Resend their invitation from Team.");
      if (result === "failed") throw new UserFacingError("The link couldn't be sent. Try again in a minute.");
      return { sent: true, to: person.email };
    },
  );

  tool(
    "apply_project_template",
    "Add a funnel type's phases and tasks (template: a key from list_agency_funnel_types) to an existing project, after the Client Onboarding phase. replace true deletes the project's current phases and tasks first: ask the user before that.",
    { ...subArg, project_id: z.uuid(), template: funnelKey, replace: z.boolean().default(false) },
    async ({ sub_account_id, project_id, template, replace }) => {
      const a = await teamSide(sub_account_id);
      const type = normalizeFunnelKey(template);
      if (!type) throw new UserFacingError("Pick a template: a funnel type key from list_agency_funnel_types.");
      await ctx.as(async (tx) => {
        if (!(await getProject(tx, a.scope.subAccountId, project_id))) throw new UserFacingError("No project with that id in this client account.");
        await applyProjectTemplate(tx, a.scope, project_id, type, replace === true);
      });
      return { ok: true, url: projectUrl(a.scope.subAccountId, project_id) };
    },
  );

  tool(
    "set_funnel_type",
    "Set or change a client account's funnel type: one of its agency's types (list_agency_funnel_types). " +
      "With project_id, that project's board is rebuilt from the new type's template (its Client Onboarding phase and ticks are kept). " +
      "A managed client account with no project yet gets its project launched from the type (returned as project_launched).",
    { ...subArg, funnel_type: funnelKey, project_id: z.uuid().optional() },
    async ({ sub_account_id, funnel_type, project_id }) => {
      const a = await ctx.account(sub_account_id);
      assertTeamSide(a);
      const { type, launched } = await ctx.as(async (tx) => {
        const type = await changeFunnelType(tx, a.scope, funnel_type, project_id ?? null);
        // An account without a project gets it launched from the type (docs/ONBOARDING-REVAMP.md "Project on creation").
        return { type, launched: project_id ? null : await launchProjectIfNone(tx, a.scope, { operatorId: ctx.userId }) };
      });
      return { ok: true, funnel_type: type, ...(launched ? { project_launched: { id: launched, url: projectUrl(a.scope.subAccountId, launched) } } : {}) };
    },
  );

  tool(
    "launch_project",
    "Launch the client's project from their funnel type: named after it (the type's project name, e.g. \"Free Webinar Funnel\"), in Onboarding, with the Client Onboarding steps and that type's tasks, managed by you. " +
      "Pass funnel_type to set the type at the same time. Onboarding steps the client already covered in the onboarding form are ticked.",
    { ...subArg, funnel_type: funnelKey.optional() },
    async ({ sub_account_id, funnel_type }) => {
      const a = await ctx.account(sub_account_id);
      assertTeamSide(a);
      const id = await ctx.as((tx) => launchProject(tx, a.scope, { funnelType: funnel_type ?? null, operatorId: ctx.userId }));
      return { id, url: projectUrl(a.scope.subAccountId, id) };
    },
  );

  tool(
    "create_project",
    "Create a client project, optionally from a funnel type's template (phases and tasks filled in). Prefer launch_project for the client's main project.",
    { ...subArg, name: z.string().min(1).max(200), template: funnelKey.optional(), status: z.enum(PROJECT_STATUS_VALUES).default("onboarding") },
    async ({ sub_account_id, name, template, status }) => {
      const a = await ctx.account(sub_account_id);
      assertTeamSide(a);
      const id = await ctx.as((tx) => createProject(tx, a.scope, { name, status, operatorId: null, driveFolderUrl: "", assetsFolderUrl: "", startVideoUrl: "", worksheetUrl: "", funnelType: template ?? null }));
      return { id, url: projectUrl(a.scope.subAccountId, id) };
    },
  );

  tool(
    "set_project_status",
    "Move a project to another status (the agency's project board columns): onboarding, in_progress, pending_approval, ready_to_launch, launched, on_hold, closed, or archived. Only the agency owner can archive a project or bring an archived one back (any other status): a client whose projects are all archived is hidden from the rest of the team in the Client Hub.",
    { ...subArg, project_id: z.uuid(), status: z.enum(PROJECT_STATUS_VALUES) },
    async ({ sub_account_id, project_id, status }) => {
      const a = await ctx.account(sub_account_id);
      assertTeamSide(a);
      await ctx.as((tx) => setProjectStatus(tx, a.scope.subAccountId, project_id, status));
      return { ok: true, status, url: projectUrl(a.scope.subAccountId, project_id) };
    },
  );

  tool(
    "edit_project_board",
    "Change a project's board: add, rename or delete phases and tasks, move them, or tick a task done. One change per call; use get_project for ids.",
    { ...subArg, project_id: z.uuid(), change: boardOp },
    async ({ sub_account_id, project_id, change }) => {
      const a = await ctx.account(sub_account_id);
      assertTeamSide(a);
      const id = await ctx.as((tx) => applyBoardOp(tx, { agencyId: a.scope.agencyId, subAccountId: a.scope.subAccountId }, project_id, change));
      return { ok: true, id, url: projectUrl(a.scope.subAccountId, project_id) };
    },
  );

  tool("save_project_notes", "Replace a project's team notes and links (the team-only notes box on the project).", { ...subArg, project_id: z.uuid(), notes: z.string().max(50_000), links: z.string().max(5000).default("") }, async ({ sub_account_id, project_id, notes, links }) => {
    const a = await ctx.account(sub_account_id);
    assertTeamSide(a);
    await ctx.as((tx) => saveProjectNotes(tx, { agencyId: a.scope.agencyId, subAccountId: a.scope.subAccountId }, project_id, { notes, links }));
    return { ok: true };
  });

  if (ctx.fixedSubAccountId) return;

  // ── Team boards ──
  tool(
    "get_team_board",
    "A team member's task board (to do / doing / done). Project tasks assigned to them are cards too (project_task_id, project_name, phase_name): moving one to done ticks the task on its project. Done shows the last 10 days; older and archived ones are counted in previousDone (list_previous_done). Your own by default; agency owners can pass user_id.",
    { agency_id: z.uuid(), user_id: z.uuid().optional() },
    async ({ agency_id, user_id }) => {
      await agency(agency_id);
      return ctx.as((tx) => getTeamBoard(tx, agency_id, user_id ?? ctx.userId));
    },
    { readOnly: true },
  );

  tool(
    "list_previous_done",
    "A board's \"Previous done\": done tasks no longer on the board (done more than 10 days ago, or archived), newest first, 20 at a time.",
    { agency_id: z.uuid(), user_id: z.uuid().optional().describe("Whose board (default: yours; agency owners see anyone's)"), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(20) },
    async ({ agency_id, user_id, offset, limit }) => {
      await agency(agency_id);
      return ctx.as((tx) => listPreviousDone(tx, agency_id, user_id ?? ctx.userId, { offset, limit }));
    },
    { readOnly: true },
  );

  tool(
    "archive_team_tasks",
    "Clear done tasks off a board's Done column into \"Previous done\": all of them, or the task_ids you pass. They stay listed there (list_previous_done).",
    { agency_id: z.uuid(), board_user_id: z.uuid().optional().describe("Whose board (default: yours)"), task_ids: z.array(z.uuid()).max(500).optional() },
    async ({ agency_id, board_user_id, task_ids }) => {
      await agency(agency_id);
      const archived = await ctx.as((tx) => archiveTeamTasks(tx, agency_id, board_user_id ?? ctx.userId, task_ids));
      return { archived };
    },
  );

  tool(
    "unassign_team_task",
    "Unassign a project task from its card's person: the task goes back to unassigned on its project and the card leaves the board.",
    { agency_id: z.uuid(), task_id: z.uuid().describe("The card's id (from get_team_board)") },
    async ({ agency_id, task_id }) => {
      await agency(agency_id);
      await ctx.as((tx) => unassignTeamTask(tx, agency_id, task_id));
      return { ok: true };
    },
  );

  tool(
    "add_team_task",
    "Add a task to your board, or to a colleague's board (for_user_id from list_agency_team).",
    { agency_id: z.uuid(), title: z.string().min(1).max(300), notes: z.string().max(5000).default(""), due_on: z.iso.date().optional(), sub_account_id: z.uuid().optional().describe("Client it's about"), for_user_id: z.uuid().optional() },
    async ({ agency_id, title, notes, due_on, sub_account_id, for_user_id }) => {
      await agency(agency_id);
      await ctx.as((tx) => createTeamTask(tx, { agencyId: agency_id, userId: ctx.userId }, for_user_id ?? ctx.userId, { title, notes, dueOn: due_on ?? "", subAccountId: sub_account_id ?? "" }));
      return { ok: true };
    },
  );

  tool(
    "update_team_task",
    "Change a task on a board you can edit: move it to doing/done, rename it, change notes or due date. Only the fields you pass change. A project task's card keeps the task's name; moving it to done ticks the task on its project (and out of done unticks it).",
    { agency_id: z.uuid(), task_id: z.uuid(), status: z.enum(["todo", "doing", "done"]).optional(), title: z.string().min(1).max(300).optional(), notes: z.string().max(5000).optional(), due_on: z.union([z.iso.date(), z.literal("")]).optional(), board_user_id: z.uuid().optional().describe("Whose board it's on (default: yours)") },
    async ({ agency_id, task_id, status, title, notes, due_on, board_user_id }) => {
      await agency(agency_id);
      return ctx.as(async (tx) => {
        const t = await getTeamCard(tx, agency_id, task_id);
        if (!t || (board_user_id && t.boardUserId !== board_user_id)) throw new UserFacingError("No task with that id on that board.");
        await updateTeamTask(tx, agency_id, task_id, { title: title ?? t.title, notes: notes ?? t.notes, status: status ?? (t.status as "todo"), dueOn: due_on ?? t.dueOn ?? "", subAccountId: t.subAccountId ?? "" });
        return { ok: true };
      });
    },
  );

  tool(
    "delete_team_task",
    "Delete a task from a board you can edit (yours by default). Prefer update_team_task status done for finished work. A project task's open card can't be deleted: use unassign_team_task.",
    { agency_id: z.uuid(), task_id: z.uuid(), board_user_id: z.uuid().optional().describe("Whose board it's on (default: yours)") },
    async ({ agency_id, task_id, board_user_id }) => {
      await agency(agency_id);
      await ctx.as(async (tx) => {
        const t = await getTeamCard(tx, agency_id, task_id);
        if (!t || (board_user_id && t.boardUserId !== board_user_id)) throw new UserFacingError("No task with that id on that board.");
        await deleteTeamTask(tx, agency_id, task_id);
      });
      return { ok: true };
    },
    { destructive: true },
  );

  tool("hand_team_task", "Move a task from your board (or, as an agency owner, any board) to a colleague's board. A project task's card reassigns the task to them.", { agency_id: z.uuid(), task_id: z.uuid(), to_user_id: z.uuid() }, async ({ agency_id, task_id, to_user_id }) => {
    await agency(agency_id);
    await ctx.as((tx) => handTeamTask(tx, agency_id, task_id, to_user_id));
    return { ok: true };
  });

  // ── Team chat and quick notes (team-only, per client account) ──
  tool("list_team_chats", "Every client account of the agency with its latest team message and your unread count.", { agency_id: z.uuid() }, async ({ agency_id }) => {
    await agency(agency_id);
    return ctx.as((tx) => listTeamChats(tx, agency_id, ctx.userId));
  }, { readOnly: true });

  tool("get_team_chat", "The team's internal chat about a client account (marks it read for you).", { agency_id: z.uuid(), sub_account_id: z.uuid() }, async ({ agency_id, sub_account_id }) => {
    await agency(agency_id);
    return ctx.as(async (tx) => {
      const messages = await getTeamChat(tx, sub_account_id);
      await markTeamChatRead(tx, ctx.userId, sub_account_id);
      return messages;
    });
  });

  tool("post_team_chat", "Post in the team's internal chat about a client account (team-only; the client never sees it). Only when the user asks.", { agency_id: z.uuid(), sub_account_id: z.uuid(), message: z.string().min(1).max(5000) }, async ({ agency_id, sub_account_id, message }) => {
    await agency(agency_id);
    await ctx.as((tx) => postTeamChat(tx, { agencyId: agency_id, subAccountId: sub_account_id, userId: ctx.userId }, message));
    sendCommWebhooksSoon();
    return { ok: true };
  });

  tool("list_team_notes", "The team's quick notes about a client account (logins, preferences, links).", { agency_id: z.uuid(), sub_account_id: z.uuid() }, async ({ agency_id, sub_account_id }) => {
    await agency(agency_id);
    return ctx.as((tx) => listTeamNotes(tx, sub_account_id));
  }, { readOnly: true });

  tool(
    "save_team_note",
    "Create a quick note about a client account, or replace one by note_id.",
    { agency_id: z.uuid(), sub_account_id: z.uuid(), note_id: z.uuid().optional(), title: z.string().max(200), content: z.string().max(50_000) },
    async ({ agency_id, sub_account_id, note_id, title, content }) => {
      await agency(agency_id);
      return ctx.as(async (tx) => {
        const id = note_id ?? (await createTeamNote(tx, { agencyId: agency_id, subAccountId: sub_account_id, userId: ctx.userId }));
        await saveTeamNote(tx, ctx.userId, sub_account_id, id, { title, content });
        return { id };
      });
    },
  );
}
