import "server-only";
import {
  deletePost,
  getAgencyAccess,
  getPost,
  listAgencyTeam,
  listCustomFields,
  removeAgencyMember,
  removeCommunityImage,
  reorderCustomFields,
  setAgencyMemberRole,
  UserFacingError,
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
    "Make someone on the agency's team an owner (manages the team, billing and settings) or staff. Agency owners only; the agency always keeps at least one owner.",
    { agency_id: z.uuid(), user_id: z.uuid(), role: z.enum(["owner", "staff"]) },
    async ({ agency_id, user_id, role }) => {
      await member(agency_id, user_id);
      await ctx.as((tx) => setAgencyMemberRole(tx, agency_id, user_id, role));
      return (await ownerTeam(agency_id)).find((x) => x.userId === user_id) ?? { userId: user_id, role };
    },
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
      const image = await ctx.as((tx) => deletePost(tx, sub, post_id));
      if (await ctx.as((tx) => getPost(tx, sub, post_id))) throw new UserFacingError("You can't delete this post: only moderators or its writer can.");
      await removeCommunityImage(image, sub);
      return { ok: true };
    },
    { destructive: true },
  );
}
