import "server-only";
import { purgeAccountPages } from "@/lib/public-cache";
import {
  buildLaterRecords,
  getBuildSession,
  latestPageSession,
  listBuildCheckpoints,
  listBuildMessages,
  listBuildSessions,
  pageChatHistory,
  removeBuildLaterRecords,
  restoreBuildCheckpoint,
  UserFacingError,
  type CheckpointPage,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Build with AI (docs/AI-BUILDER.md): the app's chat builds with the same tools an outside AI uses over MCP; these read
 * its sessions and restore their versions. Funnels module, RLS.
 */
export function aiBuildTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub: string | undefined) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "funnels");
    return a;
  };
  const link = (sub: string, id: string) => `${ctx.origin}/s/${sub}/build/${id}`;

  tool(
    "list_ai_build_sessions",
    "Build with AI chats in a client account, newest first: title, what they build (funnel, website or page and its id), the newest version number and a link to open the chat in the app. target_id narrows to one funnel, website or page.",
    { ...subArg, target_id: z.uuid().optional(), limit: z.number().int().min(1).max(200).optional() },
    async ({ sub_account_id, target_id, limit }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const rows = await ctx.as((tx) => listBuildSessions(tx, sub, { targetId: target_id, limit }));
      return rows.map((s) => ({
        id: s.id,
        title: s.title,
        target: s.targetKind ? { kind: s.targetKind, id: s.targetId } : null,
        mode: s.mode,
        model: s.model,
        status: s.status,
        version: s.version,
        updatedAt: iso(s.updatedAt),
        url: link(sub, s.id),
      }));
    },
    { readOnly: true },
  );

  tool(
    "get_page_ai_chat",
    'The AI chat of one page, as the page editor\'s AI panel shows it (docs/AI-BUILDER.md "In the page editor"): the newest Build with AI chat about that page, its recent messages and, after each message that changed something, the version to restore (restore_ai_checkpoint) to undo it. null when the page has no chat yet.',
    { ...subArg, page_id: z.uuid(), limit: z.number().int().min(1).max(200).optional().describe("Most recent lines to return (default 30)") },
    async ({ sub_account_id, page_id, limit }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const s = await latestPageSession(tx, sub, page_id);
        if (!s) return null;
        const { lines } = await pageChatHistory(tx, sub, page_id, limit ?? 30);
        return {
          id: s.id,
          title: s.title,
          mode: s.mode,
          version: s.version,
          url: link(sub, s.id),
          lines: lines.map((l) => (l.role === "undo" ? { role: "change", undoToVersion: l.undo } : { role: l.role, text: l.text })),
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "get_ai_build_session",
    "One Build with AI chat: its thread (the person's messages, the AI's answers, each tool it called with a short result) and its versions (v1, v2…: the pages each version holds and the records it created). Use restore_ai_checkpoint to go back to a version.",
    { ...subArg, session_id: z.uuid(), full_results: z.boolean().optional().describe("Include each tool's whole result (long); default: a short summary") },
    async ({ sub_account_id, session_id, full_results }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const s = await getBuildSession(tx, sub, session_id);
        if (!s) throw new UserFacingError("No Build with AI chat with that id in this account.");
        const [messages, checkpoints] = await Promise.all([listBuildMessages(tx, sub, session_id), listBuildCheckpoints(tx, sub, session_id)]);
        const thread = messages.map((m) => {
          const c = m.content as Record<string, unknown>;
          if (m.role === "user") return { turn: m.turn, role: "user", text: c.text, selection: c.selection ?? undefined, at: iso(m.createdAt) };
          if (m.role === "assistant")
            return {
              turn: m.turn,
              role: "assistant",
              text: c.text,
              toolCalls: ((c.toolCalls as { id: string; name: string; args: Record<string, unknown> }[]) ?? []).map((t) => ({
                id: t.id,
                name: t.name,
                args: full_results ? t.args : summariseArgs(t.args),
              })),
              at: iso(m.createdAt),
            };
          return {
            turn: m.turn,
            role: "tool",
            results: ((c.results as { id: string; name: string; content: string; isError?: boolean; summary?: string }[]) ?? []).map((r) => ({
              id: r.id,
              name: r.name,
              ok: !r.isError,
              summary: r.summary,
              ...(full_results ? { content: r.content } : {}),
            })),
          };
        });
        return {
          id: s.id,
          title: s.title,
          target: s.targetKind ? { kind: s.targetKind, id: s.targetId } : null,
          mode: s.mode,
          model: s.model,
          status: s.status,
          lastError: s.lastError,
          url: link(sub, s.id),
          versions: checkpoints.map((c) => ({
            version: c.version,
            turn: c.turn,
            summary: c.summary,
            at: iso(c.createdAt),
            pages: (c.pages as CheckpointPage[]).map((p) => ({ pageId: p.pageId, title: p.title, slug: p.slug })),
            created: c.assets,
          })),
          thread,
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "restore_ai_checkpoint",
    "Go back to a version of a Build with AI chat (like History → Restore in the app): every page the build touched gets its draft from that version (version 0: as it was before the build). Each page's current draft is kept in its own version history first, so this can be undone; live pages change only when published. Records made after that version (forms, calendars, pages, funnels) are listed, not deleted: see list_ai_build_later_records, and ask the person before removing any with delete_ai_build_records.",
    { ...subArg, session_id: z.uuid(), version: z.number().int().min(0) },
    async ({ sub_account_id, session_id, version }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const plan = await ctx.as((tx) => restoreBuildCheckpoint(tx, sub, session_id, version));
      purgeAccountPages(sub);
      return { ok: true, ...plan };
    },
    { destructive: true },
  );

  const kindArg = z.enum(["funnel", "website", "page", "form", "calendar", "product"]);
  tool(
    "list_ai_build_later_records",
    'The records a Build with AI chat made after one of its versions that still exist (docs/AI-BUILDER.md "Restoring"): forms, calendars, pages, funnels, products and websites, each with what uses it ("12 submissions", "3 bookings", "2 sales", "live"), or null. After restore_ai_checkpoint, show these to the person and ask which to delete (delete_ai_build_records).',
    { ...subArg, session_id: z.uuid(), version: z.number().int().min(0) },
    async ({ sub_account_id, session_id, version }) => {
      const a = await account(sub_account_id);
      return { records: await ctx.as((tx) => buildLaterRecords(tx, a.scope.subAccountId, session_id, version)) };
    },
    { readOnly: true },
  );

  tool(
    "delete_ai_build_records",
    "Deletes records a Build with AI chat made after one of its versions, only those the person picked (each must be in list_ai_build_later_records for that version; others are ignored), with the app's own delete for each kind and its rules (a product that sold can't be deleted: archive it; funnels: admins). A record in use (submissions, bookings, sales, a live page) is kept unless confirm_in_use is true, which you set only after naming those records to the person and hearing yes. Returns what was deleted and what was kept, with why.",
    {
      ...subArg,
      session_id: z.uuid(),
      version: z.number().int().min(0),
      records: z
        .array(z.object({ kind: kindArg, id: z.uuid() }))
        .min(1)
        .max(50),
      confirm_in_use: z.boolean().optional().describe("The person confirmed deleting the records in use, by name"),
    },
    async ({ sub_account_id, session_id, version, records, confirm_in_use }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const result = await ctx.as((tx) => removeBuildLaterRecords(tx, sub, session_id, version, records, { confirmInUse: confirm_in_use === true }));
      if (result.removed.some((r) => r.kind === "page" || r.kind === "website" || r.kind === "funnel")) purgeAccountPages(sub);
      return result;
    },
    { destructive: true },
  );
}

/** Tool arguments in the thread without the long parts (whole HTML pages). */
function summariseArgs(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "string" && v.length > 300 ? `${v.slice(0, 120)}… (${v.length} characters)` : v]));
}
