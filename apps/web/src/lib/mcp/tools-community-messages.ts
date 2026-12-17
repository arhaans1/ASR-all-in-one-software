import "server-only";
import { getMemberChatSettings, listMemberChatReports, memberChatStats, REPORT_REASON_LABELS, resolveMemberChatReport, setMemberChatSettings, UserFacingError } from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";
import { portalArg, usePortal } from "./tools-portals";

/**
 * Messages in the member portal (docs/COMMUNITY.md "Messages"): the team's side only. Settings (on or off, who can
 * start group chats), counts and members' reports. There is deliberately no tool that reads or sends members' private
 * messages: they're private between the members in them, as in the app.
 */
export function communityMessageTools(tool: ToolFn, ctx: McpCtx) {
  const ADMIN = "Only account admins can change member chat.";
  const account = async (sub: string | undefined, admin?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "community", admin ? { admin } : {});
    return a;
  };
  const settingsUrl = (sub: string) => `${ctx.origin}/s/${sub}/learning/settings#member-chat`;

  tool(
    "get_member_chat_settings",
    "Member chat (Messages) in a community: whether members can message each other, and who can start group chats (everyone, team or off).",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      const s = await ctx.as(async (tx) => getMemberChatSettings(tx, a.scope.subAccountId, await usePortal(tx, a.scope.subAccountId, portal_id)));
      return { enabled: s?.enabled ?? false, group_mode: s?.groupMode ?? "everyone", portal_id: s?.portalId ?? null, settingsUrl: settingsUrl(a.scope.subAccountId) };
    },
    { readOnly: true },
  );

  tool(
    "set_member_chat_settings",
    "Turn member chat (Messages) on or off in a community, and choose who can start group chats: everyone, team (only the team's own portal profiles) or off. Existing conversations and groups stay. Account admins. Ask the user before turning it off.",
    { ...subArg, ...portalArg, enabled: z.boolean().optional(), group_mode: z.enum(["everyone", "team", "off"]).optional() },
    async ({ sub_account_id, portal_id, enabled, group_mode }) => {
      const a = await account(sub_account_id, ADMIN);
      if (enabled === undefined && group_mode === undefined) throw new UserFacingError("Give enabled, group_mode or both.");
      const s = await ctx.as(async (tx) => setMemberChatSettings(tx, a.scope.subAccountId, { enabled, groupMode: group_mode }, await usePortal(tx, a.scope.subAccountId, portal_id)));
      return { enabled: s?.enabled ?? false, group_mode: s?.groupMode ?? "everyone", portal_id: s?.portalId ?? null, settingsUrl: settingsUrl(a.scope.subAccountId) };
    },
  );

  tool(
    "get_member_chat_stats",
    "Member chat counts for a community (never content): conversations, group chats, messages in the last 7 and 30 days, members active in Messages in the last 7 days, and open reports. Left without portal_id: every community of the account.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      return ctx.as(async (tx) => {
        const p = portal_id ? await usePortal(tx, a.scope.subAccountId, portal_id) : null;
        return memberChatStats(tx, a.scope.subAccountId, p);
      });
    },
    { readOnly: true },
  );

  tool(
    "list_member_chat_reports",
    "Members' reports of a conversation or a message in Messages, newest first: the reason, their note, who reported whom, and the reported message's text only when the member chose to share it. Never the conversation itself.",
    { ...subArg, ...portalArg, status: z.enum(["open", "resolved", "dismissed", "all"]).default("open"), limit: z.number().int().min(1).max(200).default(50) },
    async ({ sub_account_id, portal_id, status, limit }) => {
      const a = await account(sub_account_id);
      const list = await ctx.as(async (tx) => {
        if (portal_id) await usePortal(tx, a.scope.subAccountId, portal_id);
        return listMemberChatReports(tx, a.scope.subAccountId, { status, limit });
      });
      return {
        reports: list
          .filter((r) => !portal_id || r.portal_id === portal_id)
          .map((r) => ({
            id: r.id,
            portal_id: r.portal_id,
            reason: r.reason,
            reason_label: REPORT_REASON_LABELS[r.reason] ?? r.reason,
            note: r.note,
            shared_message: r.snapshot,
            about_one_message: r.about_message,
            conversation_kind: r.thread_kind,
            reporter_contact_id: r.reporter_contact_id,
            reporter_name: r.reporter_name,
            reported_contact_id: r.reported_contact_id,
            reported_name: r.reported_name,
            status: r.status,
            created_at: r.created_at,
            resolved_at: r.resolved_at,
            resolved_by: r.resolved_by_name,
            resolution_note: r.resolution_note,
          })),
        settingsUrl: settingsUrl(a.scope.subAccountId),
      };
    },
    { readOnly: true },
  );

  tool(
    "resolve_member_chat_report",
    'Mark a member chat report resolved or dismissed (or open again), with an optional note for the team. Needs "Moderate the community" or account admin. To act on the member, use set_community_member_status or remove_member.',
    { ...subArg, report_id: z.uuid(), status: z.enum(["resolved", "dismissed", "open"]), note: z.string().max(1000).optional() },
    async ({ sub_account_id, report_id, status, note }) => {
      await account(sub_account_id);
      const ok = await ctx.as((tx) => resolveMemberChatReport(tx, report_id, status, note ?? null));
      if (!ok) throw new UserFacingError("There's no such report in this account.");
      return { id: report_id, status };
    },
  );
}
