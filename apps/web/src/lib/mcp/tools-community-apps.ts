import "server-only";
import {
  APP_BRIDGE_GUIDE,
  APP_LIMITS,
  APP_PLACEMENTS,
  APP_STARTER,
  APP_STATUSES,
  deleteCommunityApp,
  getCommunityApp,
  listCommunityAppEvents,
  listCommunityApps,
  listCommunityAppState,
  saveCommunityApp,
  setCommunityAppStatus,
  setCommunityAppTiers,
  UserFacingError,
  type CommunityApp,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";
import { portalArg, usePortal } from "./tools-portals";

/**
 * Mini apps (docs/COMMUNITY.md "Mini apps"): a community's small HTML/CSS/JS apps, their tiers, and what members saved
 * and sent. Everything runs as the person (RLS): reads need the Community module, changes community.moderate or an
 * account admin. Members' own state and events are written only by the portal.
 */
export function communityAppTools(tool: ToolFn, ctx: McpCtx) {
  type Scope = { agencyId: string; subAccountId: string; userId: string; portalId: string };
  const run = async <T>(sub: string | undefined, portalId: string | undefined, fn: (tx: UserTx, scope: Scope) => Promise<T>) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "community");
    return ctx.as(async (tx) => fn(tx, { ...a.scope, portalId: await usePortal(tx, a.scope.subAccountId, portalId) }));
  };
  const adminUrl = (sub: string, appId?: string) => `${ctx.origin}/s/${sub}/learning/engagement?tab=apps${appId ? `&app=${appId}` : ""}`;
  const found = async (tx: UserTx, sub: string, appId: string) => {
    const app = await getCommunityApp(tx, sub, appId);
    if (!app) throw new UserFacingError("No mini app with that id in this client account (list_community_apps shows them).");
    return app;
  };
  const view = (app: CommunityApp, withCode = true) => ({
    id: app.id,
    portal_id: app.portalId,
    name: app.name,
    slug: app.slug,
    portal_path: `/apps/${app.slug}`,
    description: app.description,
    icon: app.icon,
    status: app.status,
    version: app.version,
    allowed_events: app.allowedEvents,
    placements: app.placements,
    tiers: app.tiers.map((t) => ({ id: t.id, name: t.name })),
    ...(withCode ? { html: app.html, css: app.css, js: app.js } : { code_size: { html: app.html.length, css: app.css.length, js: app.js.length } }),
    updated_at: app.updatedAt,
  });

  const fields = {
    name: z.string().max(80).describe("The app's name members see (1-80 characters)"),
    slug: z.string().max(60).optional().describe("Its address in the portal (/apps/<slug>): 2-60 lowercase letters, digits and dashes. Left out: made from the name; kept when renaming"),
    description: z.string().max(500).nullable().optional(),
    icon: z.string().max(40).nullable().optional().describe("A Lucide icon name (calendar-check, flame…) or one emoji"),
    html: z.string().max(APP_LIMITS.html).optional().describe("The app's body HTML (no <html>/<head> needed)"),
    css: z.string().max(APP_LIMITS.css).optional(),
    js: z.string().max(APP_LIMITS.js).optional().describe("The app's JavaScript; use window.asrApp to save state and send events"),
    allowed_events: z.array(z.string().max(60)).max(APP_LIMITS.events).optional().describe('Event keys the app may send (a-z, 0-9, _ . : -). Add "checkin" for the daily check-in'),
    placements: z.array(z.enum(APP_PLACEMENTS)).max(2).optional().describe("community (the portal's Apps page) and/or courses (every course's “Apps for this course”); [] = link only"),
    tier_ids: z.array(z.uuid()).max(50).optional().describe("Tiers that open it (list_community_tiers); a higher tier opens it too. [] = every member"),
  };

  tool(
    "list_community_apps",
    "Lists a community's mini apps (draft, published, archived) with their address, placements, tier count, and how many members used them and events they sent. Code is left out (get_community_app has it).",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        const apps = await listCommunityApps(tx, s.subAccountId, s.portalId);
        return {
          apps: apps.map((a) => ({
            id: a.id,
            name: a.name,
            slug: a.slug,
            portal_path: `/apps/${a.slug}`,
            status: a.status,
            version: a.version,
            placements: a.placements,
            allowed_events: a.allowedEvents,
            tier_ids: a.tierIds,
            members: a.members,
            events: a.events,
          })),
          adminUrl: adminUrl(s.subAccountId),
        };
      }),
  );

  tool(
    "get_community_app",
    "One mini app with its HTML, CSS and JS (include_code false for details only), allowed events, placements and tiers.",
    { ...subArg, ...portalArg, app_id: z.uuid(), include_code: z.boolean().optional() },
    async ({ sub_account_id, portal_id, app_id, include_code }) =>
      run(sub_account_id, portal_id, async (tx, s) => ({ app: view(await found(tx, s.subAccountId, app_id), include_code !== false), adminUrl: adminUrl(s.subAccountId, app_id) })),
  );

  tool(
    "create_community_app",
    `Adds a mini app to a community as a draft (status published to publish at once). Members open published apps sandboxed in the portal, at /apps/<slug>, under Apps and/or inside courses. use_starter true starts from a working daily check-in. ${APP_BRIDGE_GUIDE}`,
    { ...subArg, ...portalArg, ...fields, status: z.enum(APP_STATUSES).optional(), use_starter: z.boolean().optional() },
    async ({ sub_account_id, portal_id, tier_ids, use_starter, ...a }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        const starter = use_starter ? APP_STARTER : null;
        const id = await saveCommunityApp(tx, s, {
          name: a.name,
          slug: a.slug,
          description: a.description,
          icon: a.icon,
          html: a.html ?? starter?.html,
          css: a.css ?? starter?.css,
          js: a.js ?? starter?.js,
          allowedEvents: a.allowed_events ?? starter?.allowedEvents,
          placements: a.placements,
          status: a.status ?? "draft",
        });
        if (tier_ids?.length) await setCommunityAppTiers(tx, s, id, tier_ids);
        const app = await found(tx, s.subAccountId, id);
        return {
          app: view(app, false),
          next: app.status === "published" ? "It's live for members." : "Try it with “Preview as member”, then publish_community_app.",
          adminUrl: adminUrl(s.subAccountId, id),
        };
      }),
  );

  tool(
    "update_community_app",
    "Changes a mini app: only what's passed. Changing html, css or js bumps its version (members' open apps load the new one next time). Members' saved state is kept.",
    { ...subArg, ...portalArg, app_id: z.uuid(), ...fields, name: fields.name.optional(), status: z.enum(APP_STATUSES).optional() },
    async ({ sub_account_id, portal_id, app_id, tier_ids, ...a }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        const now = await found(tx, s.subAccountId, app_id);
        await saveCommunityApp(tx, s, {
          id: app_id,
          name: a.name ?? now.name,
          slug: a.slug,
          description: a.description,
          icon: a.icon,
          html: a.html,
          css: a.css,
          js: a.js,
          allowedEvents: a.allowed_events,
          placements: a.placements,
          status: a.status,
        });
        if (tier_ids) await setCommunityAppTiers(tx, s, app_id, tier_ids);
        return { app: view(await found(tx, s.subAccountId, app_id), false), adminUrl: adminUrl(s.subAccountId, app_id) };
      }),
  );

  tool(
    "publish_community_app",
    "Publishes a mini app (it needs some HTML or JS): members see it under Apps and/or in courses, by its placements and tiers.",
    { ...subArg, ...portalArg, app_id: z.uuid() },
    async ({ sub_account_id, portal_id, app_id }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await found(tx, s.subAccountId, app_id);
        await setCommunityAppStatus(tx, s, app_id, "published");
        return { app: view(await found(tx, s.subAccountId, app_id), false) };
      }),
  );

  tool(
    "set_community_app_status",
    `Sets a mini app's status: ${APP_STATUSES.join(", ")}. Draft and archived apps are hidden from members; their saved state and events are kept.`,
    { ...subArg, ...portalArg, app_id: z.uuid(), status: z.enum(APP_STATUSES) },
    async ({ sub_account_id, portal_id, app_id, status }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await found(tx, s.subAccountId, app_id);
        await setCommunityAppStatus(tx, s, app_id, status);
        return { app: view(await found(tx, s.subAccountId, app_id), false) };
      }),
  );

  tool(
    "set_community_app_tiers",
    "Sets which tiers open a mini app (members with a higher tier open it too). [] opens it to every member. Others see it locked, with the tiers' names.",
    { ...subArg, ...portalArg, app_id: z.uuid(), tier_ids: z.array(z.uuid()).max(50) },
    async ({ sub_account_id, portal_id, app_id, tier_ids }) =>
      run(sub_account_id, portal_id, async (tx, s) => ({ tiers: await setCommunityAppTiers(tx, s, app_id, tier_ids) })),
  );

  tool(
    "delete_community_app",
    "Deletes a mini app with every member's saved state and events in it. To keep those, use set_community_app_status archived instead. Ask the user first.",
    { ...subArg, ...portalArg, app_id: z.uuid() },
    async ({ sub_account_id, portal_id, app_id }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        const app = await found(tx, s.subAccountId, app_id);
        await deleteCommunityApp(tx, s.subAccountId, app_id);
        return { deleted: { id: app.id, name: app.name } };
      }),
  );

  tool(
    "list_community_app_state",
    "What members saved in a mini app (key and JSON value per member, newest first), optionally one member's (contact_id).",
    { ...subArg, ...portalArg, app_id: z.uuid(), contact_id: z.uuid().optional(), limit: z.number().int().min(1).max(1000).optional() },
    async ({ sub_account_id, portal_id, app_id, contact_id, limit }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await found(tx, s.subAccountId, app_id);
        return { state: await listCommunityAppState(tx, s.subAccountId, app_id, { contactId: contact_id, limit }) };
      }),
  );

  tool(
    "list_community_app_events",
    "Events members' apps sent (newest first) with totals per event, filtered by member, event key or days (from/to, YYYY-MM-DD on the account's clock). A 'checkin' event is the member's daily check-in (counted once a day).",
    {
      ...subArg,
      ...portalArg,
      app_id: z.uuid(),
      contact_id: z.uuid().optional(),
      event_key: z.string().max(60).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      limit: z.number().int().min(1).max(1000).optional(),
    },
    async ({ sub_account_id, portal_id, app_id, contact_id, event_key, from, to, limit }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await found(tx, s.subAccountId, app_id);
        return listCommunityAppEvents(tx, s.subAccountId, app_id, { contactId: contact_id, eventKey: event_key, from, to, limit });
      }),
  );
}
