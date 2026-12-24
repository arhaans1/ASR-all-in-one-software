import "server-only";
import {
  shareLinkUrl,
  accountTimeZone,
  docHtmlToMarkdown,
  getAgencyAccess,
  getAgencyInvoice,
  getCreditNote,
  getDocVersion,
  getInvoice,
  getSheetVersion,
  isPlatformOwner,
  learningOverviewStats,
  listShareLinks,
  shareLinksForContact,
  UserFacingError,
  webinarWatchReport,
} from "@asr/core";
import { z } from "zod";
import { docAccess } from "@/lib/docs";
import { requireModuleAccess } from "./access";
import type { McpCtx, ToolFn } from "./context";

const subArg = { sub_account_id: z.uuid().optional().describe("Client account id (from list_workspaces)") };

/**
 * Screens that could be seen in the app but not read through MCP: one GST invoice or credit note in full (a client
 * account's, or ASR's to an agency), an old version of a doc or sheet, and Courses & Community › Analytics › Overview.
 * Every read runs as the person (RLS).
 */
export function readExtraTools(tool: ToolFn, ctx: McpCtx) {
  const payments = async (sub: string | undefined) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "payments");
    return a;
  };
  const docs = async (sub: string | undefined) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "docs");
    if (!docAccess(a).view) throw new UserFacingError("You can't open docs in this client account.");
    return a;
  };

  tool(
    "get_tax_invoice",
    "One GST tax invoice in full (seller, buyer, place of supply, lines with HSN/SAC, taxable value, CGST/SGST/IGST, total), as on Payments › Invoices. Ids come from list_tax_invoices. Amounts in paise.",
    { ...subArg, invoice_id: z.uuid() },
    async ({ sub_account_id, invoice_id }) => {
      const a = await payments(sub_account_id);
      const inv = await ctx.as((tx) => getInvoice(tx, a.scope.subAccountId, invoice_id));
      if (!inv) throw new UserFacingError("No invoice with that id in this client account.");
      return { ...inv, amountsIn: "paise", url: `${ctx.origin}/s/${a.scope.subAccountId}/payments/invoices/${invoice_id}` };
    },
    { readOnly: true },
  );

  tool(
    "get_credit_note",
    "One GST credit note in full (the invoice it reverses, reason, lines and taxes, cancelled or not). Ids come from list_tax_invoices. Amounts in paise.",
    { ...subArg, credit_note_id: z.uuid() },
    async ({ sub_account_id, credit_note_id }) => {
      const a = await payments(sub_account_id);
      const cn = await ctx.as((tx) => getCreditNote(tx, a.scope.subAccountId, credit_note_id));
      if (!cn) throw new UserFacingError("No credit note with that id in this client account.");
      return { ...cn, amountsIn: "paise", url: `${ctx.origin}/s/${a.scope.subAccountId}/payments/credit-notes/${credit_note_id}` };
    },
    { readOnly: true },
  );

  tool(
    "get_agency_invoice",
    "One GST invoice from ASR to an agency in full (its plan charge). Agency members see their own agency's (ids from get_agency_billing); the platform owner can read any (list_agency_invoices). Amounts in paise.",
    { invoice_id: z.uuid(), agency_id: z.uuid().optional().describe("Your agency (leave out as the platform owner)") },
    async ({ invoice_id, agency_id }) => {
      if (agency_id) {
        if (!(await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agency_id)))) throw new UserFacingError("You're not a member of that agency.");
      } else if (!(await ctx.as((tx) => isPlatformOwner(tx)))) throw new UserFacingError("Give agency_id (your agency).");
      const inv = await ctx.as((tx) => getAgencyInvoice(tx, invoice_id, agency_id));
      if (!inv) throw new UserFacingError("No invoice with that id that you can see.");
      return { ...inv, amountsIn: "paise", url: agency_id ? `${ctx.origin}/agency/${agency_id}/usage/invoices/${invoice_id}` : `${ctx.origin}/admin/gst/${invoice_id}` };
    },
    { readOnly: true },
  );

  tool(
    "get_doc_version",
    "An old version of a doc in full (ids from list_doc_versions), as Markdown (default), HTML or plain text. restore_doc_version puts it back.",
    { ...subArg, doc_id: z.uuid(), version_id: z.uuid(), format: z.enum(["markdown", "html"]).default("markdown") },
    async ({ sub_account_id, doc_id, version_id, format }) => {
      const a = await docs(sub_account_id);
      const v = await ctx.as((tx) => getDocVersion(tx, a.scope.subAccountId, doc_id, version_id));
      if (!v) throw new UserFacingError("No version with that id for this doc.");
      return { id: v.id, revision: v.revision, title: v.title, label: v.label, at: v.createdAt, format, content: format === "html" ? v.html : docHtmlToMarkdown(v.html) };
    },
    { readOnly: true },
  );

  tool(
    "get_sheet_version",
    "An old version of a sheet (ids from list_sheet_versions): its tabs and cells as saved then. restore_sheet_version puts it back.",
    { ...subArg, sheet_id: z.uuid(), version_id: z.uuid() },
    async ({ sub_account_id, sheet_id, version_id }) => {
      const a = await docs(sub_account_id);
      const v = await ctx.as((tx) => getSheetVersion(tx, a.scope.subAccountId, sheet_id, version_id));
      if (!v) throw new UserFacingError("No version with that id for this sheet.");
      return { id: v.id, revision: v.revision, title: v.title, label: v.label, at: v.createdAt, workbook: v.data };
    },
    { readOnly: true },
  );

  tool(
    "get_learning_analytics",
    "Courses & Community › Analytics › Overview: members and new members (with the 30 days before), active in 7 and 30 days, average course completion, the last 12 weeks of posts, comments and visitors, and a weekday × hour activity heatmap (0 = Monday) on the account's clock. The team's own portal identities aren't counted. Needs Courses or Community; per-course numbers are in the course tools.",
    subArg,
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      const mods = a.modules as readonly string[];
      if (!mods.includes("courses") && !mods.includes("community")) requireModuleAccess(a, "courses");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const tz = await accountTimeZone(tx, sub);
        return { timeZone: tz, ...(await learningOverviewStats(tx, sub, tz)), url: `${ctx.origin}/s/${sub}/learning/analytics` };
      });
    },
    { readOnly: true },
  );
  tool(
    "get_webinar_watch_report",
    "A webinar's Analytics tab, watch time: everyone who watched (newest-longest first, up to 2000) with seconds watched, furthest point reached, % of the session, whether they reached the pitch or left early, rejoins, skips and replay, grouped into buckets, plus totals (watchers, reached the pitch, average %). Times are in seconds.",
    { ...subArg, webinar_id: z.uuid(), limit: z.number().int().min(1).max(2000).default(500) },
    async ({ sub_account_id, webinar_id, limit }) => {
      const a = await ctx.account(sub_account_id);
      const r = await ctx.as((tx) => webinarWatchReport(tx, a.scope.subAccountId, webinar_id, limit));
      if (!r) throw new UserFacingError("No webinar with that id in this account.");
      return r;
    },
    { readOnly: true },
  );

  tool(
    "list_share_links",
    "The inbox's \"Insert a link\" list: the account's public links to drop into a message (active products' checkout, active calendars' booking page, active forms, published pages and webinars, and trigger links), up to 50 of each, as full addresses. With contact_id, each trigger link is that contact's own tracked copy, so their click is recorded and can start \"Trigger link clicked\" automations.",
    { ...subArg, contact_id: z.uuid().optional().describe("The contact the message is for (signs trigger links for them)") },
    async ({ sub_account_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      const links = await ctx.as((tx) => listShareLinks(tx, a.scope.subAccountId));
      const origins = await ctx.audience(a.scope.subAccountId);
      return shareLinksForContact(links, contact_id).map((l) => ({ kind: l.kind, id: l.id, name: l.name, url: shareLinkUrl(l, origins, a.scope.subAccountId) }));
    },
    { readOnly: true },
  );
}
