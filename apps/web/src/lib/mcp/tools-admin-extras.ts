import "server-only";
import {
  canManage,
  deletePost,
  emailUsageByAccount,
  getAgencyAccess,
  getAgencyUsage,
  getPost,
  listAgencyTeam,
  listAuditLog,
  listCustomFields,
  planOf,
  removeAgencyMember,
  removeCommunityImage,
  removeCommunityFiles,
  teamPostStoredFiles,
  reorderCustomFields,
  setAgencyMemberName,
  setAgencyMemberAgencyRole, setAgencyMemberRole,
  UserFacingError,
  setTeamMemberPhone,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Admin edits the app has on its Team, Custom fields and Community pages that the connector didn't have yet: an agency
 * owner changing a colleague's role or removing them, putting custom fields in order, and deleting a community post.
 * All run as the person under RLS; the post's uploaded image is removed with the server key only once RLS deleted the post.
 */
export function adminExtraTools(tool: ToolFn, ctx: McpCtx) {
  /** The agency's team, once the connected person is checked to be one of its owners. */
  async function ownerTeam(agencyId: string) {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!access) throw new UserFacingError("You're not a member of that agency.");
    if (access.role !== "owner" && access.role !== "platform_admin") throw new UserFacingError("Only agency owners can change the team.");
    return ctx.as((tx) => listAgencyTeam(tx, agencyId));
  }
  async function member(agencyId: string, userId: string) {
    const team = await ownerTeam(agencyId);
    const m = team.find((x) => x.userId === userId);
    if (!m) throw new UserFacingError("That person isn't on this agency's team (list_agency_team shows it).");
    return m;
  }

  tool(
    "set_agency_member_role",
    "Make someone on the agency's team an owner (manages the team, billing and settings) or staff. Or pass role_id (from list_agency_roles) to give them that agency role with every client account: Agency owner, Agency admin, Agency manager, Agency staff or one of the agency's own roles, which decide the agency sections they see. Agency owners only; the agency always keeps at least one owner.",
    { agency_id: z.uuid(), user_id: z.uuid(), role: z.enum(["owner", "staff"]).optional(), role_id: z.uuid().optional() },
    async ({ agency_id, user_id, role, role_id }) => {
      if (!role === !role_id) throw new UserFacingError("Pass role (owner or staff) or role_id, not both.");
      await member(agency_id, user_id);
      await ctx.as((tx) => (role_id ? setAgencyMemberAgencyRole(tx, agency_id, user_id, role_id) : setAgencyMemberRole(tx, agency_id, user_id, role!)));
      return (await ownerTeam(agency_id)).find((x) => x.userId === user_id) ?? { userId: user_id, role };
    },
  );

  tool(
    "rename_agency_member",
    "Change the name of someone on the agency's team (shown everywhere in the app). Agency owners only. Their sign-in email can only be changed by them, on their own profile.",
    { agency_id: z.uuid(), user_id: z.uuid(), name: z.string().trim().min(1).max(120) },
    async ({ agency_id, user_id, name }) => {
      await member(agency_id, user_id);
      await ctx.as((tx) => setAgencyMemberName(tx, agency_id, user_id, name));
      return (await ownerTeam(agency_id)).find((x) => x.userId === user_id) ?? { userId: user_id, name };
    },
  );

  tool(
    "set_agency_member_phone",
    "Add, change or remove (empty) the phone number of someone on the agency's team: the one on their My profile, where notify_team automations send WhatsApp. Needs 'Manage the team' at the agency; only an owner changes an owner's, and people who also work at another agency set their own. Ask the user for the number; never guess it.",
    { agency_id: z.uuid(), user_id: z.uuid(), phone: z.string().max(30).describe("With the country code, e.g. +91 98765 43210; empty removes it") },
    async ({ agency_id, user_id, phone }) => ({ user_id, phone: (await ctx.as((tx) => setTeamMemberPhone(tx, { agencyId: agency_id }, user_id, phone))) || null }),
  );

  tool(
    "remove_agency_member",
    "Remove someone from the agency's team (they lose agency-wide access; their access to single client accounts stays). Agency owners only, not yourself. Ask the user first.",
    { agency_id: z.uuid(), user_id: z.uuid() },
    async ({ agency_id, user_id }) => {
      if (user_id === ctx.userId) throw new UserFacingError("You can't remove yourself. Ask another owner to do it.");
      const m = await member(agency_id, user_id);
      await ctx.as((tx) => removeAgencyMember(tx, agency_id, user_id));
      return { ok: true, removed: { userId: m.userId, name: m.name, email: m.email } };
    },
    { destructive: true },
  );

  tool(
    "reorder_custom_fields",
    "Put custom fields in this order (keys from list_custom_fields, usually the fields of one group); other fields keep their places. Admins (who can change custom fields).",
    { ...subArg, object: z.enum(["contact", "opportunity"]).default("contact"), field_keys: z.array(z.string().min(1).max(80)).min(1).max(500) },
    async ({ sub_account_id, object, field_keys }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const defs = await ctx.as((tx) => listCustomFields(tx, sub, object));
      const ids = field_keys.map((k) => {
        const f = defs.find((d) => d.key === k);
        if (!f) throw new UserFacingError(`No ${object === "contact" ? "contact" : "deal"} field with the key "${k}" (list_custom_fields shows them).`);
        return f.id;
      });
      await ctx.as((tx) => reorderCustomFields(tx, sub, ids));
      const now = await ctx.as((tx) => listCustomFields(tx, sub, object));
      return now.filter((f) => field_keys.includes(f.key)).sort((x, y) => x.position - y.position).map((f) => f.key);
    },
  );

  tool(
    "delete_community_post",
    "Delete a community post with its comments and image (moderators, or the team member who wrote it). Ask the user first; delete_community_comment removes one comment.",
    { ...subArg, post_id: z.uuid() },
    async ({ sub_account_id, post_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "community");
      const sub = a.scope.subAccountId;
      if (!(await ctx.as((tx) => getPost(tx, sub, post_id)))) throw new UserFacingError("No post with that id (list_community_posts shows them).");
      const extra = await ctx.as((tx) => teamPostStoredFiles(tx, sub, post_id)).catch(() => null); // Phase 2: its other images and files
      const image = await ctx.as((tx) => deletePost(tx, sub, post_id));
      if (await ctx.as((tx) => getPost(tx, sub, post_id))) throw new UserFacingError("You can't delete this post: only moderators or its writer can.");
      await removeCommunityImage(image, sub);
      if (extra) for (const url of extra.images) if (url !== image) await removeCommunityImage(url, sub);
      if (extra) await removeCommunityFiles(extra.files, sub);
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "get_activity_log",
    "Who changed what, newest first (the Activity page): with agency_id the whole agency, else one client account (admins), or one contact's history with contact_id. Filter by user_id, action (insert / update / delete) or entity_type (e.g. contacts, opportunities, workflows). For older entries pass the last entry's id as before.",
    {
      agency_id: z.uuid().optional(),
      sub_account_id: z.uuid().optional(),
      contact_id: z.uuid().optional(),
      user_id: z.uuid().optional(),
      action: z.enum(["insert", "update", "delete"]).optional(),
      entity_type: z.string().regex(/^[a-z_]{1,60}$/).optional(),
      before: z.uuid().optional(),
      limit: z.number().int().min(1).max(200).default(50),
    },
    async ({ agency_id, sub_account_id, contact_id, user_id, action, entity_type, before, limit }) => {
      let scope: { agencyId: string; subAccountId?: string; contactId?: string };
      if (agency_id && !sub_account_id && !contact_id) {
        if (!(await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agency_id)))) throw new UserFacingError("You're not a member of that agency.");
        scope = { agencyId: agency_id };
      } else {
        const a = await ctx.account(sub_account_id);
        if (!canManage(a.level)) throw new UserFacingError("Only admins can see the activity log.");
        scope = contact_id ? { agencyId: a.scope.agencyId, contactId: contact_id } : { agencyId: a.scope.agencyId, subAccountId: a.scope.subAccountId };
      }
      const rows = await ctx.as((tx) => listAuditLog(tx, scope, { limit, before, actorUserId: user_id, action, entityType: entity_type }));
      return {
        entries: rows.map((r) => ({
          id: r.id,
          at: r.at,
          who: r.actorName,
          asSomeoneElse: r.impersonatorName ? { realPerson: r.impersonatorName } : undefined,
          summary: r.summary,
          item: r.label,
          changed: r.changed.length ? r.changed : undefined,
          entityType: r.entityType,
          entityId: r.entityId,
          account: r.subAccountName,
        })),
        nextBefore: rows.length === limit ? rows.at(-1)!.id : null,
      };
    },
    { readOnly: true },
  );

  tool(
    "get_agency_usage",
    "The agency's plan and this month's usage against it (Plan & usage page): client accounts, team seats with pending invitations, contacts, built-in emails, WhatsApp messages and AI requests. A null limit is unlimited.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      if (!(await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agency_id)))) throw new UserFacingError("You're not a member of that agency.");
      const [u, email] = await Promise.all([ctx.as((tx) => getAgencyUsage(tx, agency_id)), ctx.as((tx) => emailUsageByAccount(tx, { agencyId: agency_id }))]);
      const plan = planOf(u.plan);
      return {
        plan: plan.label,
        since: u.periodStart,
        clientAccounts: { used: u.counts.subAccounts, limit: plan.subAccounts },
        seats: { used: u.counts.seats + u.counts.pendingInvites, pendingInvites: u.counts.pendingInvites, limit: plan.seats },
        contacts: { used: u.counts.contacts, limit: plan.contacts },
        emails: { used: email.reduce((n, r) => n + r.sent, 0), limit: plan.email, note: "Built-in (Amazon SES) sends; a client's own mail server doesn't count" },
        whatsapp: { used: u.metered.whatsapp ?? 0, limit: plan.whatsapp },
        aiRequests: { used: u.metered.ai_requests ?? 0, limit: plan.ai_requests },
        url: `${ctx.origin}/agency/${agency_id}/usage`,
      };
    },
    { readOnly: true },
  );
}
