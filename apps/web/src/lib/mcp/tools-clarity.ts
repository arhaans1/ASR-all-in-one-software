import "server-only";
import {
  clarityHeatmapsUrl,
  clarityProjectUrl,
  clarityRecordingsUrl,
  clarityReport,
  disconnectClarity,
  getClaritySettings,
  saveClaritySettings,
  syncClarityAccount,
  UserFacingError,
  type ClaritySettings,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Microsoft Clarity as tools (docs/CLARITY.md): read a client account's stored Clarity UX numbers (Reporting), set up its
 * project and API token (the account's admins, RLS), refresh within Clarity's 10-a-day limit, and disconnect. Settings
 * are read and written as the person; the export API is called by the service role only after their own read of the
 * settings (as the app's Refresh). The token is never returned.
 */
export function clarityTools(tool: ToolFn, ctx: McpCtx) {
  const reporting = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "reporting");
    return a;
  };
  const tab = (sub: string) => `${ctx.origin}/s/${sub}/reporting/clarity`;
  const out = (s: ClaritySettings | null) =>
    s
      ? {
          project_id: s.projectId,
          enabled: s.enabled,
          api_token: s.tokenHint ? `saved (ends ${s.tokenHint})` : "none",
          synced_at: iso(s.syncedAt),
          error: s.error,
          clarity_url: clarityProjectUrl(s.projectId),
          heatmaps_url: clarityHeatmapsUrl(s.projectId),
          recordings_url: clarityRecordingsUrl(s.projectId),
        }
      : null;

  tool(
    "get_clarity_report",
    "A client account's Microsoft Clarity UX numbers, from the daily snapshots (each covers the 24 hours before it was read): sessions, distinct users, pages per session, scroll depth, engagement time, dead clicks, rage clicks, quick backs, excessive scrolling, script errors and error clicks (count, sessions, % of sessions), and the top pages, devices, browsers, operating systems, countries and referrers; plus up to `days` earlier snapshots' sessions and issue rates, and links to the project's heatmaps and recordings in Clarity. Needs Reporting.",
    { ...subArg, days: z.number().int().min(1).max(90).default(14).describe("Snapshots of history to include") },
    async ({ sub_account_id, days }) => {
      const a = await reporting(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const s = await getClaritySettings(tx, sub);
        if (!s) throw new UserFacingError(`Microsoft Clarity isn't connected to this client account yet (in the app: ${tab(sub)}, or set_clarity_settings).`);
        const r = await clarityReport(tx, sub, s.projectId, { days });
        return {
          settings: out(s),
          latest: r.latest ? { day: r.latest.day, read_at: iso(r.latest.syncedAt), ...r.latest.metrics } : null,
          previous: r.previous ? { day: r.previous.day, read_at: iso(r.previous.syncedAt), ...r.previous.metrics } : null,
          history: r.history,
          url: tab(sub),
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "set_clarity_settings",
    "Connect or change the client account's Microsoft Clarity project: project_id (Clarity → Settings → Overview; letters and digits) and, optionally, api_token (Clarity → Settings → Data Export → Generate new API token; stored encrypted, never shown again; leave it out to keep the saved one). With enabled true the Clarity script loads on the account's published pages on its own domains. Admins of the account. A new token is tested once (1 of Clarity's 10 daily requests). Ask the user first.",
    { ...subArg, project_id: z.string().regex(/^[A-Za-z0-9]{6,24}$/), api_token: z.string().min(20).max(4000).optional(), enabled: z.boolean().default(true) },
    async ({ sub_account_id, project_id, api_token, enabled }) => {
      const a = await reporting(sub_account_id);
      const sub = a.scope.subAccountId;
      const saved = await ctx.as((tx) => saveClaritySettings(tx, a.scope, { projectId: project_id, token: api_token, enabled }));
      const test = api_token && saved.enabled ? await syncClarityAccount(ctx.service, sub, { manual: true }) : null;
      return { settings: out(saved), test: test ? test.status : null, ...(test && test.status === "error" ? { test_error: test.message } : {}), url: tab(sub) };
    },
  );

  tool(
    "refresh_clarity",
    "Read the client account's Microsoft Clarity numbers now (the last 24 hours) instead of waiting for the daily read. Clarity allows 10 requests a day per project: this works at most once an hour per account and 8 times a day per token (status cooldown or quota with wait_seconds otherwise). Needs Reporting.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await reporting(sub_account_id);
      const sub = a.scope.subAccountId;
      const s = await ctx.as((tx) => getClaritySettings(tx, sub));
      if (!s?.tokenHint || !s.enabled) throw new UserFacingError("Connect Microsoft Clarity with an API token (and keep it turned on) first.");
      const r = await syncClarityAccount(ctx.service, sub, { manual: true });
      if (r.status === "error") throw new UserFacingError(r.message);
      return { ...r, url: tab(sub) };
    },
  );

  tool(
    "disconnect_clarity",
    "Remove the client account's Microsoft Clarity project and API token: the script stops loading on its pages and the stored numbers go. Nothing changes in Clarity itself. Admins of the account. Ask the user first.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await reporting(sub_account_id);
      await ctx.as((tx) => disconnectClarity(tx, a.scope.subAccountId));
      return { ok: true };
    },
    { destructive: true },
  );
}
