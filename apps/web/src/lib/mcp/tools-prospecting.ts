import "server-only";
import { deleteProspectAudit, getAgencyAccess, getProspectAudit, listProspectAudits, runProspectAudit, UserFacingError, type ProspectAudit } from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

/** Agency Prospecting (docs/PROSPECTING.md): website audits of prospects, saved for the agency team (RLS). */
export function prospectingTools(tool: ToolFn, ctx: McpCtx) {
  const member = async (agencyId: string) => {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!access) throw new UserFacingError("You're not a member of that agency.");
  };
  const reportUrl = (agencyId: string, id: string) => `${ctx.origin}/agency/${agencyId}/prospecting/${id}`;
  const full = (a: ProspectAudit, agencyId: string) => ({
    id: a.id,
    businessName: a.businessName,
    url: a.finalUrl,
    score: a.score,
    scores: a.result.scores,
    title: a.result.title,
    loadMs: a.result.loadMs,
    failed: a.result.checks.filter((c) => !c.pass).map((c) => ({ area: c.category, check: c.label, detail: c.detail, fix: c.fix, weight: c.weight })),
    passed: a.result.checks.filter((c) => c.pass).map((c) => c.label),
    socials: a.result.socials,
    createdAt: a.createdAt,
    reportUrl: reportUrl(agencyId, a.id),
  });

  tool(
    "run_website_audit",
    "Audit a prospect's website for the agency (Agency → Prospecting): reads the public home page, robots.txt and sitemap.xml and scores 25 checks in four areas (0-100). Saved for the agency team; returns the scores, what failed with how to fix it, and the report link to share.",
    { agency_id: z.uuid(), business_name: z.string().min(1).max(120), url: z.string().min(1).max(2000).describe("The website, e.g. smiledental.in") },
    async ({ agency_id, business_name, url }) => {
      await member(agency_id);
      const audit = await ctx.as(async (tx) => {
        const id = await runProspectAudit(tx, { agencyId: agency_id, userId: ctx.userId }, { businessName: business_name, url });
        return getProspectAudit(tx, id);
      });
      return full(audit!, agency_id);
    },
  );

  tool(
    "list_website_audits",
    "The agency's saved website audits, newest first (up to 100): business, website, score and report link.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await member(agency_id);
      const audits = await ctx.as((tx) => listProspectAudits(tx, agency_id));
      return audits.map((a) => ({ id: a.id, businessName: a.businessName, url: a.finalUrl, score: a.score, createdAt: a.createdAt, reportUrl: reportUrl(agency_id, a.id) }));
    },
    { readOnly: true },
  );

  tool(
    "get_website_audit",
    "One saved website audit with its scores, failed checks (and how to fix each) and passed checks.",
    { agency_id: z.uuid(), audit_id: z.uuid() },
    async ({ agency_id, audit_id }) => {
      await member(agency_id);
      const a = await ctx.as((tx) => getProspectAudit(tx, audit_id));
      if (!a || a.agencyId !== agency_id) throw new UserFacingError("No audit with that id in this agency.");
      return full(a, agency_id);
    },
    { readOnly: true },
  );

  tool(
    "delete_website_audit",
    "Delete a saved website audit (the person who ran it, or an admin who manages the team); its report link stops working. Ask the user first.",
    { agency_id: z.uuid(), audit_id: z.uuid() },
    async ({ agency_id, audit_id }) => {
      await member(agency_id);
      const a = await ctx.as((tx) => getProspectAudit(tx, audit_id));
      if (!a || a.agencyId !== agency_id) throw new UserFacingError("No audit with that id in this agency.");
      await ctx.as((tx) => deleteProspectAudit(tx, agency_id, audit_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
