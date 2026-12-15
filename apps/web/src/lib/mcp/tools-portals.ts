import "server-only";
import {
  createMemberPortal,
  domainCacheTag,
  getMemberPortal,
  listDomains,
  listMemberPortals,
  moveCourseToPortal,
  portalRouteTag,
  portalSlug,
  portalUrl,
  renameMemberPortal,
  setMemberPortalStatus,
  setPortalScope,
  UserFacingError,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { purgePublicCache } from "@/lib/public-cache";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/** An optional community (member portal) of the account (docs/MULTI-PORTAL.md "MCP"). */
export const portalArg = {
  portal_id: z.uuid().optional().describe("Which community (member portal) of the account, from list_member_portals. Left out: the first one (or, for lists, every community)"),
};

/**
 * Checks `portalId` is one of the account's portals (RLS) and scopes the transaction to it, so lists filter to it
 * (app.in_portal) and the portal's SQL functions answer for it. Returns the portal's id (the first one's when left out).
 */
export async function usePortal(tx: UserTx, subAccountId: string, portalId: string | undefined): Promise<string> {
  const id = portalId ?? subAccountId;
  if (id !== subAccountId && !(await getMemberPortal(tx, subAccountId, id))) throw new UserFacingError("No community with that portal_id in this client account (list_member_portals shows them).");
  await setPortalScope(tx, id);
  return id;
}

/** Communities (member portals) of a client account: list, add, rename, archive and restore, and moving courses. */
export function portalTools(tool: ToolFn, ctx: McpCtx) {
  /** Courses or Community: a portal serves both. */
  const portalAccount = async (sub: string | undefined, admin?: string) => {
    const a = await ctx.account(sub);
    try {
      requireModuleAccess(a, "community", { admin });
    } catch {
      requireModuleAccess(a, "courses", { admin });
    }
    return a;
  };

  const out = async (tx: UserTx, sub: string, id: string) => {
    const p = await getMemberPortal(tx, sub, id);
    if (!p) throw new UserFacingError("No community with that portal_id in this client account (list_member_portals shows them).");
    const domain = (await listDomains(tx, sub).catch(() => [])).find((d) => d.purpose === "portal" && d.portalId === id) ?? null;
    return {
      id: p.id,
      name: p.name,
      status: p.status,
      first: p.first,
      portalUrl: await portalUrl(tx, id, ctx.origin),
      portalAddress: await portalSlug(tx, id),
      domain: domain ? { id: domain.id, hostname: domain.hostname, status: domain.status } : null,
      createdAt: p.createdAt,
    };
  };

  tool(
    "list_member_portals",
    "A client account's communities (member portals; Courses & Community → Communities), the first one first. Each is a separate portal with its own branding, address, domain, courses, groups and members, and its own sign-in. Each: id (portal_id for other tools; the first one's id is the account's), name (the team's name), status (active or archived), first, portalUrl (its live link), portalAddress (its /learn/<name>, or null) and domain (its portal domain, or null).",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await portalAccount(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => ({ portals: await Promise.all((await listMemberPortals(tx, sub)).map((p) => out(tx, sub, p.id))), adminUrl: `${ctx.origin}/s/${sub}/learning/communities` }));
    },
    { readOnly: true },
  );

  tool(
    "create_member_portal",
    "Add a community (a separate member portal) to a client account, for example \"VIP\" or \"US members\" (account admins). It starts empty: then set its branding (set_portal_branding with portal_id), address (set_portal_address) or domain (add_domain with purpose portal and portal_id), and add courses and groups with portal_id (create_course, create_community) or move_course_to_portal. Idempotent by name: an existing active one with the same name is returned (created: false).",
    { ...subArg, name: z.string().trim().min(1).max(80).describe("The team's name for it; members see the portal name set in its branding") },
    async ({ sub_account_id, name }) => {
      const a = await portalAccount(sub_account_id, "Only account admins can add communities.");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const existing = (await listMemberPortals(tx, sub)).find((p) => p.status === "active" && p.name.trim().toLowerCase() === name.trim().toLowerCase());
        const id = existing?.id ?? (await createMemberPortal(tx, a.scope, name)).id;
        return { created: !existing, ...(await out(tx, sub, id)) };
      });
    },
  );

  tool(
    "update_member_portal",
    "Rename a community (member portal), or archive or restore it (account admins). Archiving stops its portal, address and domain from opening and its members from signing in there; nothing is deleted and restoring brings it back. The first community can't be archived. Ask the user before archiving.",
    { ...subArg, portal_id: z.uuid(), name: z.string().trim().min(1).max(80).optional(), status: z.enum(["active", "archived"]).optional() },
    async ({ sub_account_id, portal_id, name, status }) => {
      const a = await portalAccount(sub_account_id, "Only account admins can change communities.");
      const sub = a.scope.subAccountId;
      if (name === undefined && status === undefined) throw new UserFacingError("Pass name or status.");
      const { slug, hosts, result } = await ctx.as(async (tx) => {
        if (name !== undefined) await renameMemberPortal(tx, sub, portal_id, name);
        if (status !== undefined) await setMemberPortalStatus(tx, sub, portal_id, status);
        return {
          slug: await portalSlug(tx, portal_id),
          hosts: (await listDomains(tx, sub).catch(() => [])).filter((d) => d.portalId === portal_id).map((d) => d.hostname),
          result: await out(tx, sub, portal_id),
        };
      });
      // Its addresses open (or stop opening): the proxy's cached answers go.
      if (status !== undefined) purgePublicCache([portalRouteTag(portal_id), ...(slug ? [portalRouteTag(slug)] : []), ...hosts.map(domainCacheTag)]);
      return result;
    },
  );

  tool(
    "move_course_to_portal",
    "Move a course to another community (member portal) of the same account (account admins), with its group. Its students become members of that community. Links that would cross communities are removed: a group in the old community that included the course, the course's group including old-community courses, and bundles across communities. Ask the user first.",
    { ...subArg, course_id: z.uuid(), portal_id: z.uuid() },
    async ({ sub_account_id, course_id, portal_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "courses", { admin: "Only admins can move courses." });
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const { moved } = await moveCourseToPortal(tx, a.scope, course_id, portal_id);
        return { moved, courseId: course_id, portal: await out(tx, sub, portal_id), adminUrl: `${ctx.origin}/s/${sub}/learning/courses/${course_id}` };
      });
    },
    { destructive: true },
  );
}
