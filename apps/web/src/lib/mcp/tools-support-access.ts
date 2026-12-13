import "server-only";
import { extendSupportGrant, getAgencyAccess, grantSupport, listPlatformStaff, listSupportGrants, revokeSupportGrant, UserFacingError } from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

/**
 * The agency's Support access page (giving ASR's support staff time-limited access, docs/HIERARCHY.md) as tools.
 * app.grant_support and friends check the agency role.
 */
export function supportAccessTools(tool: ToolFn, ctx: McpCtx) {
  const agency = async (agencyId: string) => {
    if (!(await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId)))) throw new UserFacingError("You're not a member of that agency.");
  };

  tool(
    "list_support_access",
    "An agency's Support access: who at ASR can see its data now or could (grants and the platform owner's visits, with status active, expired or revoked), and the ASR staff it can give access to.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agency(agency_id);
      const [grants, staff] = await ctx.as(async (tx) => [await listSupportGrants(tx, agency_id), await listPlatformStaff(tx, agency_id)] as const);
      return {
        grants: grants.map((g) => ({ id: g.id, kind: g.kind, status: g.status, staffUserId: g.platform_user_id, staffName: g.platform_user_name, clientAccount: g.sub_account_name, reason: g.reason, grantedBy: g.granted_by_name, expiresAt: g.expires_at, createdAt: g.created_at })),
        staff: staff.map((p) => ({ userId: p.user_id, name: p.name, role: p.role })),
        url: `${ctx.origin}/agency/${agency_id}/support`,
      };
    },
    { readOnly: true },
  );

  tool(
    "grant_support_access",
    "Agency owners and admins: let someone on ASR's support team (staff_user_id from list_support_access) see the agency's data, or only one client account (sub_account_id), for `hours` (1 to 720). Every visit is logged. Ask the user first.",
    { agency_id: z.uuid(), staff_user_id: z.uuid(), sub_account_id: z.uuid().optional(), hours: z.number().int().min(1).max(720).default(24), reason: z.string().max(500).optional() },
    async ({ agency_id, staff_user_id, sub_account_id, hours, reason }) => {
      await agency(agency_id);
      const id = await ctx.as((tx) => grantSupport(tx, agency_id, { platformUserId: staff_user_id, subAccountId: sub_account_id ?? null, hours, reason }));
      return { grantId: id, expiresAt: new Date(Date.now() + hours * 3_600_000) };
    },
  );

  tool(
    "extend_support_access",
    "Agency owners and admins: give a support grant (grant_id) more time: `hours` from now (1 to 720).",
    { agency_id: z.uuid(), grant_id: z.uuid(), hours: z.number().int().min(1).max(720) },
    async ({ agency_id, grant_id, hours }) => {
      await agency(agency_id);
      await ctx.as((tx) => extendSupportGrant(tx, grant_id, hours));
      return { grantId: grant_id, expiresAt: new Date(Date.now() + hours * 3_600_000) };
    },
  );

  tool(
    "revoke_support_access",
    "Agency owners and admins: end a support grant or the platform owner's visit now (grant_id from list_support_access).",
    { agency_id: z.uuid(), grant_id: z.uuid() },
    async ({ agency_id, grant_id }) => {
      await agency(agency_id);
      await ctx.as((tx) => revokeSupportGrant(tx, grant_id));
      return { grantId: grant_id, revoked: true };
    },
    { destructive: true },
  );

}
