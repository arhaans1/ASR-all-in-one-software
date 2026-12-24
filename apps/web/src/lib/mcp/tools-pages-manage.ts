import "server-only";
import { purgeAccountPages } from "@/lib/public-cache";
import {
  clientOrigins,
  clientPageUrl,
  AB_GOALS,
  abTestResults,
  abVerdict,
  canManage,
  deleteFunnel,
  deleteFunnelWithParts,
  deleteForm,
  deletePage,
  duplicateForm,
  duplicatePage,
  duplicatePageAsVariant,
  endAbTest,
  getForm,
  getFunnel,
  getPage,
  goalCount,
  listAbTests,
  pageFunnelStep,
  savePageTrackingCode,
  setFormStatus,
  startAbTest,
  updateAbTest,
  updatePageDetails,
  UserFacingError,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

const goalArg = z.enum(AB_GOALS.map((g) => g.key) as [string, ...string[]]);

/**
 * Pages & funnels, the rest of what the app's editors do (standing rule: every action a person can take works from MCP):
 * rename / change a page's address, duplicate or delete a page, a page's own tracking code, deleting a funnel, and
 * page split tests (A/B). Same checks as the app's actions: the funnels module, RLS, admins for funnels.
 */
export function pageManageTools(tool: ToolFn, ctx: McpCtx) {
  const editor = (sub: string, id: string) => `${ctx.origin}/s/${sub}/pages/${id}`;
  const live = async (tx: UserTx, sub: string, slug: string) => clientPageUrl(await clientOrigins(tx, sub, { preferred: ctx.origin }), sub, slug);
  const account = async (sub: string | undefined) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "funnels");
    return a;
  };
  const mustPage = async (tx: Parameters<Parameters<McpCtx["as"]>[0]>[0], sub: string, pageId: string) => {
    const page = await getPage(tx, sub, pageId);
    if (!page) throw new UserFacingError("No page with that id in this account.");
    return page;
  };

  // ── Pages ──

  tool(
    "update_page_details",
    "Rename a page and/or change its web address (slug: lowercase letters, numbers and dashes), like Page details in the editor. A funnel step's address is changed with update_funnel_step instead (that keeps the old address working). Live pages move at once.",
    { ...subArg, page_id: z.uuid(), title: z.string().min(1).max(120).optional(), slug: z.string().min(1).max(64).optional() },
    async ({ sub_account_id, page_id, title, slug }) => {
      const a = await account(sub_account_id);
      if (title === undefined && slug === undefined) throw new UserFacingError("Pass title, slug or both.");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const page = await mustPage(tx, sub, page_id);
        if (slug !== undefined && slug !== page.slug) {
          const step = await pageFunnelStep(tx, sub, page_id);
          if (step) throw new UserFacingError(`This page is the "${step.step}" step of the funnel "${step.funnel}": change its address with update_funnel_step (funnel_id ${step.funnelId}) so the old one keeps working.`);
        }
        await updatePageDetails(tx, sub, page_id, { title: title ?? page.title, slug: slug ?? page.slug });
        const s = slug ?? page.slug;
        return { id: page_id, title: title ?? page.title, slug: s, liveUrl: page.publishedAt ? await live(tx, sub, s) : null, editorUrl: editor(sub, page_id) };
      }).then((r) => (purgeAccountPages(sub), r));
    },
  );

  tool(
    "duplicate_page",
    "Make a draft copy of a page (sections or HTML, SEO and popup form): \"<title> (copy)\" at \"<address>-copy\". Its tracking code comes along only for people allowed to add custom code. Not live until published.",
    { ...subArg, page_id: z.uuid() },
    async ({ sub_account_id, page_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const copy = await duplicatePage(tx, a.scope, page_id);
        const page = await getPage(tx, sub, copy.id);
        return { id: copy.id, title: page?.title, slug: copy.slug, editorUrl: editor(sub, copy.id), liveUrlOncePublished: await live(tx, sub, copy.slug) };
      });
    },
  );

  tool(
    "delete_page",
    "Delete a page for good (its live address stops working; a funnel step that used it is left without a page). Only when the user clearly asks.",
    { ...subArg, page_id: z.uuid() },
    async ({ sub_account_id, page_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const page = await mustPage(tx, sub, page_id);
        const step = await pageFunnelStep(tx, sub, page_id);
        await deletePage(tx, sub, page_id);
        if (await getPage(tx, sub, page_id)) throw new UserFacingError("Your role doesn't allow deleting this page.");
        return {
          ok: true,
          deleted: { id: page_id, title: page.title, slug: page.slug },
          ...(step ? { note: `The "${step.step}" step of the funnel "${step.funnel}" has no page now: attach one with add_funnel_step or remove the step.` } : {}),
        };
      }).then((r) => (purgeAccountPages(sub), r));
    },
    { destructive: true },
  );

  tool(
    "set_page_code",
    "Set a page's own head / body code (e.g. a tag only this page needs), added after the site's and funnel's code. Only what's passed changes; an empty string removes it. Needs the \"Custom code on pages (head/body scripts)\" permission. Publish the page to put it live.",
    { ...subArg, page_id: z.uuid(), head_code: z.string().max(20000).optional(), body_code: z.string().max(20000).optional() },
    async ({ sub_account_id, page_id, head_code, body_code }) => {
      const a = await account(sub_account_id);
      if (head_code === undefined && body_code === undefined) throw new UserFacingError("Pass head_code, body_code or both.");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const page = await mustPage(tx, sub, page_id);
        await savePageTrackingCode(tx, sub, page_id, { headCode: head_code ?? page.content.headCode ?? "", bodyCode: body_code ?? page.content.bodyCode ?? "" });
        return { ok: true, live: false, next: "publish_page puts the new code live." };
      });
    },
  );

  // ── Funnels ──

  tool(
    "delete_funnel",
    "Delete a funnel (admins) and its step pages, as the app's Delete funnel: live pages too, so their addresses stop working " +
      "(a page that is also a step of another funnel is kept). keep_pages true deletes only the funnel; its pages stay in All pages. " +
      "Its forms, automations, pipeline and webinar stay (get_funnel lists them first). " +
      "With delete_parts true (the funnel must be unpublished first: publish_funnel with published false), its automations and forms are deleted too and " +
      "its own product (Paid VSL) is archived; the pipeline, webinar, orders and contacts stay. Only when the user clearly asks.",
    { ...subArg, funnel_id: z.uuid(), keep_pages: z.boolean().default(false), delete_parts: z.boolean().default(false) },
    async ({ sub_account_id, funnel_id, keep_pages, delete_parts }) => {
      const a = await account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can delete funnels.");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const f = await getFunnel(tx, sub, funnel_id);
        if (!f) throw new UserFacingError("No funnel with that id in this account.");
        if (delete_parts) {
          const r = await deleteFunnelWithParts(tx, sub, funnel_id, { parts: true });
          return { ok: true, deleted: { id: funnel_id, name: f.name }, removed: r.removed };
        }
        const r = await deleteFunnel(tx, sub, funnel_id, { keepPages: keep_pages });
        return {
          ok: true,
          deleted: { id: funnel_id, name: f.name },
          pages_deleted: r.pagesDeleted,
          kept: {
            pages: keep_pages ? f.steps.filter((s) => s.pageId).map((s) => ({ id: s.pageId, name: s.name, slug: s.slug })) : r.keptPages.map((title) => ({ name: title })),
            forms: f.forms.map((x) => ({ id: x.id, name: x.name })),
            workflows: f.workflows.map((x) => ({ id: x.id, name: x.name })),
          },
        };
      });
    },
    { destructive: true },
  );

  // ── Forms ──

  tool(
    "set_form_status",
    "Pause or resume a form (paused forms stop taking submissions on every page and link), like the switch on the Forms list. A funnel's forms are switched with publish_funnel.",
    { ...subArg, form_id: z.uuid(), status: z.enum(["active", "paused"]) },
    async ({ sub_account_id, form_id, status }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (!(await getForm(tx, sub, form_id))) throw new UserFacingError("No form with that id in this account.");
        await setFormStatus(tx, sub, form_id, status);
        const f = await getForm(tx, sub, form_id);
        if (f?.status !== status) throw new UserFacingError("Your role doesn't allow changing this form.");
        return { id: form_id, status };
      });
    },
  );

  tool(
    "duplicate_form",
    "Copy a form (fields, settings, theme) as a new form with its own link and \"(copy)\" in its name. Its submissions stay with the original.",
    { ...subArg, form_id: z.uuid() },
    async ({ sub_account_id, form_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const id = await duplicateForm(tx, a.scope, form_id);
        const f = await getForm(tx, sub, id);
        return { id, name: f?.name, status: f?.status, editorUrl: `${ctx.origin}/s/${sub}/forms/${id}`, link: `${(await clientOrigins(tx, sub, { preferred: ctx.origin })).links}/f/${id}` };
      });
    },
  );

  tool(
    "delete_form",
    "Delete a form for good, with all its submissions (contacts it created stay). Pages and automations that used it stop working with it. Only when the user clearly asks.",
    { ...subArg, form_id: z.uuid() },
    async ({ sub_account_id, form_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const f = await getForm(tx, sub, form_id);
        if (!f) throw new UserFacingError("No form with that id in this account.");
        await deleteForm(tx, sub, form_id);
        if (await getForm(tx, sub, form_id)) throw new UserFacingError("Your role doesn't allow deleting this form.");
        return { ok: true, deleted: { id: form_id, name: f.name } };
      });
    },
    { destructive: true },
  );

  // ── Split tests (A/B) ──

  tool(
    "list_ab_tests",
    "A page's split tests (A/B), the running one first, each with visitors and conversions per version, conversion rates, lift, confidence and the winner once there's enough data (100 visitors each, 95% confidence).",
    { ...subArg, page_id: z.uuid() },
    async ({ sub_account_id, page_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        await mustPage(tx, sub, page_id);
        const tests = await listAbTests(tx, sub, page_id);
        return Promise.all(
          tests.map(async (t) => {
            const r = await abTestResults(tx, sub, t.id);
            const v = abVerdict({ visitors: r.a.visitors, conversions: goalCount(r.a, t.goal) }, { visitors: r.b.visitors, conversions: goalCount(r.b, t.goal) });
            return {
              id: t.id,
              status: t.status,
              goal: t.goal,
              splitPercent: t.splitPercent,
              variant: { pageId: t.variantPageId, title: t.variantTitle, slug: t.variantSlug, published: t.variantPublished, editorUrl: editor(sub, t.variantPageId) },
              results: r,
              verdict: v,
              winner: t.winner,
              startedAt: iso(t.startedAt),
              endedAt: iso(t.endedAt),
            };
          }),
        );
      });
    },
    { readOnly: true },
  );

  tool(
    "start_ab_test",
    "Start a split test on a published page: visitors to its address see version A (the page) or B. Pass variant_page_id (another page of the same kind) or copy: true for a new draft copy of the page as B (edit and publish B; until then everyone sees A). split_percent is the share that sees B. goal: opt_in, booking or purchase. One running test per page.",
    {
      ...subArg,
      page_id: z.uuid(),
      variant_page_id: z.uuid().optional(),
      copy: z.boolean().optional(),
      split_percent: z.number().int().min(1).max(99).default(50),
      goal: goalArg.default("opt_in"),
    },
    async ({ sub_account_id, page_id, variant_page_id, copy, split_percent, goal }) => {
      const a = await account(sub_account_id);
      if (!variant_page_id === !copy) throw new UserFacingError("Pass either variant_page_id or copy: true.");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        await mustPage(tx, sub, page_id);
        const variant = variant_page_id ?? (await duplicatePageAsVariant(tx, a.scope, page_id)).id;
        const id = await startAbTest(tx, a.scope, { pageId: page_id, variantPageId: variant, splitPercent: split_percent, goal });
        return {
          id,
          variantPageId: variant,
          variantEditorUrl: editor(sub, variant),
          ...(copy ? { next: "B is a draft copy: change it (update_page / update_section) and publish_page it. Until then everyone sees A." } : {}),
        };
      });
    },
  );

  tool(
    "update_ab_test",
    "Change a running split test's share of visitors who see B and/or its goal. Visitors already split keep their version.",
    { ...subArg, page_id: z.uuid(), test_id: z.uuid(), split_percent: z.number().int().min(1).max(99).optional(), goal: goalArg.optional() },
    async ({ sub_account_id, page_id, test_id, split_percent, goal }) => {
      const a = await account(sub_account_id);
      if (split_percent === undefined && goal === undefined) throw new UserFacingError("Pass split_percent, goal or both.");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const t = (await listAbTests(tx, sub, page_id)).find((x) => x.id === test_id);
        if (!t || t.status !== "running") throw new UserFacingError("That test isn't running any more.");
        await updateAbTest(tx, sub, test_id, { splitPercent: split_percent ?? t.splitPercent, goal: goal ?? t.goal });
        return { ok: true, splitPercent: split_percent ?? t.splitPercent, goal: goal ?? t.goal };
      });
    },
  );

  tool(
    "end_ab_test",
    "End a running split test: everyone sees page A again. winner records the result (a, b or none). promote_b with winner b copies B's design into page A (draft, and live when B is live); A keeps its address, funnel step and tracking code.",
    { ...subArg, page_id: z.uuid(), test_id: z.uuid(), winner: z.enum(["a", "b", "none"]).default("none"), promote_b: z.boolean().optional() },
    async ({ sub_account_id, page_id, test_id, winner, promote_b }) => {
      const a = await account(sub_account_id);
      if (promote_b && winner !== "b") throw new UserFacingError("promote_b needs winner: b.");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const t = (await listAbTests(tx, sub, page_id)).find((x) => x.id === test_id);
        if (!t || t.status !== "running") throw new UserFacingError("That test isn't running any more.");
        await endAbTest(tx, sub, test_id, winner === "none" ? null : winner, !!promote_b);
        return { ok: true, winner: winner === "none" ? null : winner, promoted: !!promote_b, message: promote_b ? "Page A now shows B's design." : "Everyone sees page A again." };
      });
    },
  );
}
