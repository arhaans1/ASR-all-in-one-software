import "server-only";
import {
  addSuperAdmin,
  cancelSuperAdminInvite,
  listSuperAdminInvites,
  listSuperAdmins,
  removeSuperAdmin,
  renewSuperAdminInvite,
  sendPlatformEmail,
  superAdminInviteEmail,
  findSupportThreadId,
  getChatView,
  getSupportThread,
  handOffSupportChat,
  isAgencyDesk,
  isSupportStaff,
  listSupportStaff,
  listSupportThreads,
  markSupportRead,
  openSupportTicket,
  removeSupportStaff,
  replyAsAgency,
  replyAsCustomer,
  replyAsStaff,
  setSupportStaff,
  solveAsCustomer,
  supportChatTurn,
  supportInboxCounts,
  supportModelForThread,
  updateAgencyThread,
  updateSupportThread,
  UserFacingError,
  type SupportThread,
} from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

const ticketArg = z.string().min(1).max(40).describe("The ticket's number (e.g. 1042 or #1042) or id");
const statusArg = z.enum(["open", "pending", "solved"]);

const summary = (t: SupportThread) => ({
  id: t.id,
  number: t.number,
  subject: t.subject,
  kind: t.kind,
  status: t.status,
  priority: t.priority,
  from: t.requesterName,
  fromEmail: t.requesterEmail,
  desk: t.desk,
  agency: t.agencyName,
  clientAccount: t.subAccountName,
  ...(t.selfManaged ? { clientSelfManaged: true } : {}),
  assignedTo: t.assignedName,
  updatedAt: t.updatedAt.toISOString(),
});

/**
 * Support tickets as tools (docs/SUPPORT.md). An agency's team raises tickets with ASR support; a client account's own
 * people raise them with their agency. Customers read the answers and reply; whoever answers the ticket's desk (ASR's
 * support staff, or the agency's team for its clients) replies, adds notes, assigns and sets status. Every check is in
 * the database, the same as in the app.
 */
export function supportTools(tool: ToolFn, ctx: McpCtx) {
  async function thread(ref: string) {
    const id = await ctx.as((tx) => findSupportThreadId(tx, ref));
    const found = id ? await ctx.as((tx) => getSupportThread(tx, id)) : null;
    if (!found) throw new UserFacingError("No ticket with that number that you can see.");
    return found;
  }
  async function staff() {
    if (!(await ctx.as((tx) => isSupportStaff(tx)))) throw new UserFacingError("Only ASR support staff can do this.");
  }
  /** Does the caller answer this ticket's desk (ASR's staff on ASR's desk, the agency's team on its own)? */
  async function answers(t: SupportThread) {
    return ctx.as((tx) => (t.desk === "agency" ? isAgencyDesk(tx, t.agencyId) : isSupportStaff(tx)));
  }
  async function answerer(t: SupportThread) {
    if (!(await answers(t))) throw new UserFacingError(t.desk === "agency" ? "Only the agency's team can do this on a client's ticket." : "Only ASR support staff can do this.");
  }

  // ── Customers ──────────────────────────────────────────────────────────────────────────────────────────────────
  tool(
    "create_support_ticket",
    "Raise a support ticket, for a client account (sub_account_id) or for an agency (agency_id). An agency's team writes to ASR support; a client account's own people write to their agency. They reply in the app (Help › Support tickets) and by email. Search the help articles first (search_help_articles); ask the user before sending.",
    {
      sub_account_id: z.uuid().optional().describe("Client account the problem is in (from list_workspaces)"),
      agency_id: z.uuid().optional().describe("The agency, for agency-level questions (or the client account's agency)"),
      subject: z.string().min(1).max(200),
      message: z.string().min(1).max(20000).describe("What happened, what was expected, and steps to see it"),
      urgent: z.boolean().optional().describe("True only when something important has stopped working"),
    },
    async ({ sub_account_id, agency_id, subject, message, urgent }) => {
      let agencyId = agency_id;
      if (sub_account_id) agencyId = (await ctx.account(sub_account_id)).agency.id;
      if (!agencyId) throw new UserFacingError("Give sub_account_id (a client account) or agency_id.");
      const t = await ctx.as((tx) => openSupportTicket(tx, { agencyId: agencyId!, subAccountId: sub_account_id ?? null, subject, body: message, priority: urgent ? "high" : "normal", channel: "mcp" }));
      return { ...t, status: "open", note: "Support replies in the app and by email." };
    },
  );

  tool(
    "ask_support",
    "Ask the help assistant a question about using the app. It answers from the help articles and links them; to carry on the same chat, pass its conversation_id. If it can't help, use request_human_support to hand the chat to a person (ASR support for agencies; the agency for its client accounts, when it turned the client chat on).",
    {
      question: z.string().min(1).max(4000),
      conversation_id: z.uuid().optional().describe("The chat to carry on (from an earlier ask_support)"),
      sub_account_id: z.uuid().optional().describe("Client account the question is about (from list_workspaces); for a new chat"),
      agency_id: z.uuid().optional().describe("The agency, for agency-level questions; for a new chat"),
    },
    async ({ question, conversation_id, sub_account_id, agency_id }) => {
      let scope: { agencyId: string; subAccountId: string | null } | undefined;
      if (!conversation_id) {
        let agencyId = agency_id;
        if (sub_account_id) agencyId = (await ctx.account(sub_account_id)).agency.id;
        if (!agencyId) throw new UserFacingError("Give sub_account_id (a client account) or agency_id, or conversation_id to carry on a chat.");
        scope = { agencyId, subAccountId: sub_account_id ?? null };
      }
      const turn = await supportChatTurn(
        { asUser: ctx.as, service: ctx.service, userId: ctx.userId, modelFor: (id) => supportModelForThread(ctx.service, id), log: (e) => console.error("ask_support", e) },
        { threadId: conversation_id ?? null, scope, message: question, via: "mcp" },
      );
      if (!turn.answer) {
        return { conversation_id: turn.threadId, status: turn.status, note: "A person has this chat; they answer in the app (Help) and by email. Use get_support_ticket to read their replies." };
      }
      return {
        conversation_id: turn.threadId,
        answer: turn.answer.reply,
        articles: turn.articles,
        confident: turn.answer.confident,
        suggest_human: turn.answer.handoff,
      };
    },
  );

  tool(
    "request_human_support",
    "Hand a help chat (from ask_support) to a person (ASR support, or the agency for its client accounts), who answers in the app and by email; as_ticket true turns it into a support ticket instead. Ask the user first.",
    {
      conversation_id: z.uuid(),
      as_ticket: z.boolean().optional().describe("True to turn the chat into a ticket (they get the usual ticket emails)"),
    },
    async ({ conversation_id, as_ticket }) => {
      await ctx.as((tx) => handOffSupportChat(tx, conversation_id, as_ticket ?? false));
      const view = await ctx.as((tx) => getChatView(tx, conversation_id));
      if (!view) throw new UserFacingError("No chat with that id that you can see.");
      return { conversation_id, number: view.number, kind: view.kind, status: view.status, note: "A person will answer in the app (Help) and by email." };
    },
  );

  tool(
    "list_support_tickets",
    "Support tickets you can see: your own, an agency's (for people who manage its team) or a client account's (its admins). Staff see every ticket; use list_support_inbox for the staff view.",
    {
      sub_account_id: z.uuid().optional(),
      agency_id: z.uuid().optional(),
      status: z.enum(["open", "pending", "solved", "active"]).optional().describe("pending: support replied and it's the customer's turn; active: open or pending"),
      limit: z.number().int().min(1).max(200).optional(),
    },
    async ({ sub_account_id, agency_id, status, limit }) => {
      const threads = await ctx.as((tx) => listSupportThreads(tx, ctx.userId, { subAccountId: sub_account_id, agencyId: agency_id, status, kind: "customer", limit: limit ?? 50 }));
      return { tickets: threads.map(summary) };
    },
    { readOnly: true },
  );

  tool(
    "get_support_ticket",
    "Read a support ticket and its conversation (staff also see notes).",
    { ticket: ticketArg },
    async ({ ticket }) => {
      const { thread: t, messages } = await thread(ticket);
      await ctx.as((tx) => markSupportRead(tx, t.id));
      return {
        ...summary(t),
        messages: messages.map((m) => ({ id: m.id, from: m.authorKind, note: m.internal, via: m.via, body: m.body, at: m.createdAt.toISOString() })),
      };
    },
    { readOnly: true },
  );

  tool(
    "reply_support_ticket",
    "Reply on a support ticket. As the customer, it reopens the ticket; as whoever answers it (ASR support staff, or the agency's team on a client's ticket), it's emailed to the customer and the ticket waits on them (status pending) unless you pass another status. Ask the user before sending.",
    { ticket: ticketArg, message: z.string().min(1).max(20000), status: statusArg.optional().describe("Answering side only: the status after the reply (default pending)") },
    async ({ ticket, message, status }) => {
      const { thread: t } = await thread(ticket);
      if (!(await answers(t))) return { messageId: await ctx.as((tx) => replyAsCustomer(tx, t.id, message, "mcp")), as: "customer" };
      const id = await ctx.as((tx) => (t.desk === "agency" ? replyAsAgency(tx, t.id, message, { status, via: "mcp" }) : replyAsStaff(tx, t.id, message, { status, via: "mcp" })));
      return { messageId: id, as: t.desk === "agency" ? "agency" : "staff" };
    },
  );

  tool(
    "solve_support_ticket",
    "Mark your own support ticket as solved (a later reply opens it again). Staff use set_support_status.",
    { ticket: ticketArg },
    async ({ ticket }) => {
      const { thread: t } = await thread(ticket);
      await ctx.as((tx) => solveAsCustomer(tx, t.id));
      return { number: t.number, status: "solved" };
    },
  );

  // ── Support staff ──────────────────────────────────────────────────────────────────────────────────────────────
  tool(
    "list_support_inbox",
    "ASR support staff: the support inbox (agencies' tickets and chats), newest activity first, with counts. With agency_id: that agency's Tickets (its client accounts' tickets, for its team; management self: only from clients who manage their account themselves, who aren't in the Client Hub and reach the agency only this way).",
    {
      status: z.enum(["open", "pending", "solved", "bot"]).optional().describe("Default: open. bot: chats still with the assistant"),
      assigned: z.string().max(40).optional().describe("me, none (unassigned) or a staff member's user id"),
      query: z.string().max(200).optional().describe("Words in the subject, or a ticket number"),
      limit: z.number().int().min(1).max(200).optional(),
      agency_id: z.uuid().optional().describe("An agency's Tickets instead (its team only)"),
      management: z.enum(["managed", "self"]).optional().describe("With agency_id: only tickets from client accounts the agency manages, or only from self-managed ones"),
    },
    async ({ status, assigned, query, limit, agency_id, management }) => {
      if (management && !agency_id) throw new UserFacingError("Pass agency_id with management.");
      if (agency_id) {
        if (!(await ctx.as((tx) => isAgencyDesk(tx, agency_id)))) throw new UserFacingError("Only the agency's team can see its client tickets.");
      } else await staff();
      return ctx.as(async (tx) => ({
        counts: await supportInboxCounts(tx, ctx.userId, agency_id, management),
        threads: (
          await listSupportThreads(tx, ctx.userId, {
            agencyId: agency_id,
            desk: agency_id ? "agency" : "asr",
            management,
            status: status ?? (query ? undefined : "open"),
            assigned,
            query,
            limit: limit ?? 50,
          })
        ).map(summary),
      }));
    },
    { readOnly: true },
  );

  tool(
    "add_support_note",
    "Whoever answers the ticket (ASR support staff, or the agency's team on a client's ticket): add a note the customer never sees (never emailed).",
    { ticket: ticketArg, note: z.string().min(1).max(20000) },
    async ({ ticket, note }) => {
      const { thread: t } = await thread(ticket);
      await answerer(t);
      const o = { internal: true, via: "mcp" as const };
      return { messageId: await ctx.as((tx) => (t.desk === "agency" ? replyAsAgency(tx, t.id, note, o) : replyAsStaff(tx, t.id, note, o))) };
    },
  );

  tool(
    "set_support_status",
    "Whoever answers the ticket (ASR support staff, or the agency's team on a client's ticket): change its status (open, pending = waiting on customer, solved) and/or priority.",
    { ticket: ticketArg, status: statusArg.optional(), priority: z.enum(["normal", "high"]).optional() },
    async ({ ticket, status, priority }) => {
      const { thread: t } = await thread(ticket);
      await answerer(t);
      await ctx.as((tx) => (t.desk === "agency" ? updateAgencyThread(tx, t.id, { status, priority }) : updateSupportThread(tx, t.id, { status, priority })));
      return { number: t.number, status: status ?? t.status, priority: priority ?? t.priority };
    },
  );

  tool(
    "assign_support_ticket",
    "Whoever answers the ticket: assign it to someone on the support team (list_support_staff) or, on a client's ticket, the agency's team (list_agency_team), to yourself (me), or to nobody (none).",
    { ticket: ticketArg, to: z.string().max(40).describe("me, none, or a user id") },
    async ({ ticket, to }) => {
      const { thread: t } = await thread(ticket);
      await answerer(t);
      const assignTo = to === "me" ? ctx.userId : to === "none" ? null : z.uuid().parse(to);
      await ctx.as((tx) => (t.desk === "agency" ? updateAgencyThread(tx, t.id, { assignTo }) : updateSupportThread(tx, t.id, { assignTo })));
      return { number: t.number, assignedTo: assignTo };
    },
  );

  tool(
    "ask_asr_about_client_ticket",
    "The agency's team, on a client account's ticket: ask ASR support about it. Opens a new ticket on ASR's desk about that client account, with your question and the client's first message; the client doesn't see it. Ask the user before sending.",
    { ticket: ticketArg, question: z.string().min(1).max(10000) },
    async ({ ticket, question }) => {
      const { thread: t, messages } = await thread(ticket);
      if (t.desk !== "agency") throw new UserFacingError("That's not a client's ticket on your agency's desk.");
      await answerer(t);
      const first = messages.find((m) => m.authorKind === "customer")?.body ?? "";
      const body = `${question.trim()}\n\n--- From ${t.subAccountName ?? "a client account"}'s ticket #${t.number} ---\n${t.subject}\n\n${first}`.slice(0, 20_000);
      const opened = await ctx.as((tx) =>
        openSupportTicket(tx, { agencyId: t.agencyId, subAccountId: t.subAccountId, subject: `Client ticket #${t.number}: ${t.subject}`.slice(0, 200), body }),
      );
      return { id: opened.id, url: `${ctx.origin}/agency/${t.agencyId}/help/tickets/${opened.id}` };
    },
  );

  tool(
    "list_support_staff",
    "ASR support staff: the support team (owner, admins and support staff), for assigning tickets.",
    {},
    async () => ({ staff: await ctx.as((tx) => listSupportStaff(tx)) }),
    { readOnly: true },
  );

  tool(
    "set_support_staff",
    "Platform owner only: add someone (by the email they signed in with) to the support team as support or admin, or remove them. Platform staff can open the super admin panel; ask the user first.",
    { email: z.email().optional(), role: z.enum(["support", "admin"]).optional(), remove_user_id: z.uuid().optional() },
    async ({ email, role, remove_user_id }) => {
      if (remove_user_id) {
        await ctx.as((tx) => removeSupportStaff(tx, remove_user_id));
        return { removed: remove_user_id };
      }
      if (!email) throw new UserFacingError("Give email (to add) or remove_user_id.");
      return { added: await ctx.as((tx) => setSupportStaff(tx, email, role ?? "support")), role: role ?? "support" };
    },
    { destructive: true },
  );

  /** Email a super admin invite link (platform email); the link comes back too, so it can be passed on by hand. */
  async function sendSuperAdminInvite(email: string, token: string) {
    const link = `${ctx.origin}/admin/join/${token}`;
    const emailed = Boolean(await sendPlatformEmail(superAdminInviteEmail({ to: email, link, invitedBy: null })).catch(() => null));
    return { email, link, emailed };
  }

  tool(
    "list_super_admins",
    "Super admins only: the platform's super admins (they manage every agency, the support team, plans and settings) and open invitations to become one.",
    {},
    async () => ctx.as(async (tx) => ({ superAdmins: await listSuperAdmins(tx), invitations: await listSuperAdminInvites(tx) })),
    { readOnly: true },
  );

  tool(
    "add_super_admin",
    "Super admins only: make someone a super admin by email and phone (both required). With a team account already, they're added at once; otherwise they're emailed an invitation link (7 days) to create an account with that email and accept. Super admins can change everything on the platform: ask the user first.",
    { email: z.email(), phone: z.string().max(40).describe("Their WhatsApp phone number, with country code (e.g. +919876543210; without one it's read as Indian). An invited person can sign in with a WhatsApp code sent to it once they accept; someone with an account gets it on their profile and confirms it themselves first") },
    async ({ email, phone }) => {
      const result = await ctx.as((tx) => addSuperAdmin(tx, email, phone));
      if (result.status === "added") return { status: "added", userId: result.userId };
      return { status: "invited", inviteId: result.inviteId, ...(await sendSuperAdminInvite(result.email, result.token)) };
    },
    { destructive: true },
  );

  tool(
    "resend_super_admin_invite",
    "Super admins only: email a super admin invitation again with a new link (the old link stops working).",
    { invite_id: z.uuid() },
    async ({ invite_id }) => {
      const { email, token } = await ctx.as((tx) => renewSuperAdminInvite(tx, invite_id));
      return { inviteId: invite_id, ...(await sendSuperAdminInvite(email, token)) };
    },
  );

  tool(
    "cancel_super_admin_invite",
    "Super admins only: cancel an open super admin invitation (its link stops working).",
    { invite_id: z.uuid() },
    async ({ invite_id }) => {
      await ctx.as((tx) => cancelSuperAdminInvite(tx, invite_id));
      return { cancelled: invite_id };
    },
    { destructive: true },
  );

  tool(
    "remove_super_admin",
    "Super admins only: remove someone as super admin (user_id from list_super_admins). The platform always keeps at least one. Their agency memberships stay. Ask the user first.",
    { user_id: z.uuid() },
    async ({ user_id }) => {
      await ctx.as((tx) => removeSuperAdmin(tx, user_id));
      return { removed: user_id };
    },
    { destructive: true },
  );
}
