import "server-only";
import { extendSupportGrant, getAgencyAccess, getMyProfileDetails, grantSupport, listPlatformStaff, listSupportGrants, revokeSupportGrant, saveMyProfile, UserFacingError } from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

/**
 * The agency's Support access page (giving ASR's support staff time-limited access, docs/HIERARCHY.md) and the person's own
 * My profile, as tools. app.grant_support and friends check the agency role; the profile is the person's own row only.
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

  tool(
    "get_my_profile",
    "Your own profile (My profile): name, sign-in email, phone and time zone.",
    {},
    async () => ctx.as((tx) => getMyProfileDetails(tx, ctx.userId)),
    { readOnly: true },
  );

  tool(
    "update_my_profile",
    "Change your own name, phone or time zone (an IANA zone like Asia/Kolkata; empty clears phone or time zone). Fields left out keep their value. The sign-in email and password change in the app only.",
    { full_name: z.string().max(100).optional(), phone: z.string().max(30).optional(), time_zone: z.string().max(64).optional() },
    async ({ full_name, phone, time_zone }) =>
      ctx.as(async (tx) => {
        const cur = await getMyProfileDetails(tx, ctx.userId);
        await saveMyProfile(tx, ctx.userId, { fullName: full_name ?? cur.fullName, phone: phone ?? cur.phone, timeZone: time_zone ?? cur.timeZone });
        return getMyProfileDetails(tx, ctx.userId);
      }),
  );
}
