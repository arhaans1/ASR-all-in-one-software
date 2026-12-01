import "server-only";
import {
  AdsError,
  buildAdsReport,
  clientReport,
  configFromLink,
  createCustomValue,
  enrollByEmail,
  getCourse,
  getMetaLink,
  listCourses,
  listCustomValues,
  listOrders,
  listProducts,
  listRegistrations,
  listStudents,
  listSubAccountTeam,
  listWebinars,
  metaClientFor,
  reportDays,
  selectionFrom,
  updateCustomValue,
  UserFacingError,
  webinarAnalytics,
} from "@asr/core";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

/** Courses, webinars, payments, Meta ads, settings and reports. */
export function moreTools(tool: ToolFn, ctx: McpCtx) {
  // ── Courses ──
  tool("list_courses", "Courses with lesson and student counts.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listCourses(tx, a.scope.subAccountId));
  }, { readOnly: true });

  tool("get_course", "A course's modules, lessons and students.", { ...subArg, course_id: z.uuid() }, async ({ sub_account_id, course_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as(async (tx) => {
      const c = await getCourse(tx, a.scope.subAccountId, course_id);
      if (!c) throw new UserFacingError("No course with that id.");
      return { ...c, students: await listStudents(tx, course_id) };
    });
  }, { readOnly: true });

  tool("enroll_student", "Give someone access to a course by email (creates the contact if needed).", { ...subArg, course_id: z.uuid(), email: z.email(), name: z.string().max(120).optional() }, async ({ sub_account_id, course_id, email, name }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as((tx) => enrollByEmail(tx, a.scope, course_id, { email, name }));
    return { ok: true, portalUrl: `${ctx.origin}/learn/${a.scope.subAccountId}` };
  });

  // ── Webinars ──
  tool("list_webinars", "Webinars (evergreen and live) with registration counts.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listWebinars(tx, a.scope.subAccountId));
  }, { readOnly: true });

  tool("get_webinar_analytics", "A webinar's funnel (registered, attended, stayed, clicked the offer, bought) and sessions.", { ...subArg, webinar_id: z.uuid() }, async ({ sub_account_id, webinar_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => webinarAnalytics(tx, a.scope.subAccountId, webinar_id));
  }, { readOnly: true });

  tool("list_webinar_registrations", "Who registered for a webinar and whether they attended.", { ...subArg, webinar_id: z.uuid() }, async ({ sub_account_id, webinar_id }) => {
    await ctx.account(sub_account_id);
    return ctx.as((tx) => listRegistrations(tx, webinar_id));
  }, { readOnly: true });

  // ── Payments ──
  tool("list_products", "Products with prices and checkout links.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return (await ctx.as((tx) => listProducts(tx, a.scope.subAccountId))).map((p) => ({ ...p, checkoutUrl: `${ctx.origin}/pay/${p.id}` }));
  }, { readOnly: true });

  tool("list_orders", "Recent orders (paid and pending), optionally for one contact.", { ...subArg, contact_id: z.uuid().optional(), limit: z.number().int().min(1).max(500).default(50) }, async ({ sub_account_id, contact_id, limit }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listOrders(tx, a.scope.subAccountId, { contactId: contact_id, limit }));
  }, { readOnly: true });

  // ── Meta ads (read-only) ──
  tool(
    "get_meta_ads_report",
    "Facebook/Instagram ad results for the linked ad account: spend, results, cost per result, ROAS, by day and campaign.",
    { ...subArg, range: z.enum(["today", "yesterday", "last_7d", "last_14d", "last_30d", "this_month", "last_month", "maximum"]).default("last_7d") },
    async ({ sub_account_id, range }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as(async (tx) => {
        const link = await getMetaLink(tx, a.scope.subAccountId);
        const config = link ? configFromLink(link) : null;
        if (!config) throw new UserFacingError("No Meta ad account is linked to this client account yet.");
        const client = await metaClientFor(tx, a.scope.subAccountId);
        if (!client) throw new UserFacingError("Meta isn't connected for this account.");
        try {
          const r = await buildAdsReport(client, config, selectionFrom({ range }), a.level === "user" ? "client" : "team");
          return { account: r.account, range: r.range, resultType: r.resultType, totals: r.totals, previous: r.previous, daily: r.daily, campaigns: r.campaigns };
        } catch (e) {
          if (e instanceof AdsError) throw new UserFacingError(e.message);
          throw e;
        }
      });
    },
    { readOnly: true },
  );

  // ── Settings and reports ──
  tool("list_custom_values", "The business's custom values (facts used as {{custom_values.key}} in pages and messages).", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listCustomValues(tx, a.scope.subAccountId));
  }, { readOnly: true });

  tool(
    "set_custom_value",
    "Create a custom value, or change one by id (admins).",
    { ...subArg, id: z.uuid().optional(), name: z.string().min(1).max(60), value: z.string().max(5000), folder: z.string().max(40).optional() },
    async ({ sub_account_id, id, name, value, folder }) => {
      const a = await ctx.account(sub_account_id);
      if (id) {
        await ctx.as((tx) => updateCustomValue(tx, a.scope.subAccountId, id, { name, value, folder }));
        return { id };
      }
      return { id: await ctx.as((tx) => createCustomValue(tx, a.scope, { name, value, folder })) };
    },
  );

  tool("list_team", "The client account's team members and their access.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as((tx) => listSubAccountTeam(tx, a.scope.subAccountId));
  }, { readOnly: true });

  tool(
    "get_report",
    "Headline numbers for a client account over 7, 30 or 90 days: new leads, deals and value won, bookings, payments, messages, by day.",
    { ...subArg, days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30) },
    async ({ sub_account_id, days }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as((tx) => clientReport(tx, a.scope.subAccountId, reportDays(days)));
    },
    { readOnly: true },
  );
}
