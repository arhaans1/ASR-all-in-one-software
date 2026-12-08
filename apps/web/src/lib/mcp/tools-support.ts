import "server-only";
import {
  findSupportThreadId,
  getSupportThread,
  isSupportStaff,
  listSupportStaff,
  listSupportThreads,
  markSupportRead,
  openSupportTicket,
  removeSupportStaff,
  replyAsCustomer,
  replyAsStaff,
  setSupportStaff,
  solveAsCustomer,
  supportInboxCounts,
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
  agency: t.agencyName,
  clientAccount: t.subAccountName,
  assignedTo: t.assignedName,
  updatedAt: t.updatedAt.toISOString(),
});

/**
 * Support tickets as tools (docs/SUPPORT.md). Customers (agency teams and client accounts) raise tickets to ASR support,
 * read the answers and reply; ASR support staff work the inbox: reply, add notes, assign and set status. Every check
 * is in the database, the same as in the app.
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

  // ── Customers ──────────────────────────────────────────────────────────────────────────────────────────────────
  tool(
    "create_support_ticket",
    "Raise a support ticket with ASR's support team, for a client account (sub_account_id) or for an agency (agency_id). They reply in the app (Help › Support tickets) and by email. Search the help articles first (search_help_articles); ask the user before sending.",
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
    "list_support_tickets",
    "Support tickets you can see: your own, an agency's (for people who manage its team) or a client account's (its admins). Staff see every ticket; use list_support_inbox for the staff view.",
    {
      sub_account_id: z.uuid().optional(),
      agency_id: z.uuid().optional(),
      status: z.enum(["open", "pending", "solved", "active"]).optional().describe("pending: support replied and it's the customer's turn; active: open or pending"),
      limit: z.number().int().min(1).max(200).optional(),
    },
    async ({ sub_account_id, agency_id, status, limit }) => {
      const threads = await ctx.as((tx) => listSupportThreads(tx, ctx.userId, { subAccountId: sub_account_id, agencyId: agency_id, status, kind: "ticket", limit: limit ?? 50 }));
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
    "Reply on a support ticket. As the customer, it reopens the ticket for support; as support staff, it's emailed to the customer and the ticket waits on them (status pending) unless you pass another status. Ask the user before sending.",
    { ticket: ticketArg, message: z.string().min(1).max(20000), status: statusArg.optional().describe("Staff only: the status after the reply (default pending)") },
    async ({ ticket, message, status }) => {
      const { thread: t } = await thread(ticket);
      const asStaff = await ctx.as((tx) => isSupportStaff(tx));
      const id = asStaff ? await ctx.as((tx) => replyAsStaff(tx, t.id, message, { status, via: "mcp" })) : await ctx.as((tx) => replyAsCustomer(tx, t.id, message, "mcp"));
      return { messageId: id, as: asStaff ? "staff" : "customer" };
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
    "ASR support staff: the support inbox (tickets and chats from every agency), newest activity first, with counts.",
    {
      status: z.enum(["open", "pending", "solved", "bot"]).optional().describe("Default: open. bot: chats still with the assistant"),
      assigned: z.string().max(40).optional().describe("me, none (unassigned) or a staff member's user id"),
      query: z.string().max(200).optional().describe("Words in the subject, or a ticket number"),
      limit: z.number().int().min(1).max(200).optional(),
    },
    async ({ status, assigned, query, limit }) => {
      await staff();
      return ctx.as(async (tx) => ({
        counts: await supportInboxCounts(tx, ctx.userId),
        threads: (await listSupportThreads(tx, ctx.userId, { status: status ?? (query ? undefined : "open"), assigned, query, limit: limit ?? 50 })).map(summary),
      }));
    },
    { readOnly: true },
  );

  tool(
    "add_support_note",
    "ASR support staff: add a note to a ticket that only staff see (never emailed).",
    { ticket: ticketArg, note: z.string().min(1).max(20000) },
    async ({ ticket, note }) => {
      await staff();
      const { thread: t } = await thread(ticket);
      return { messageId: await ctx.as((tx) => replyAsStaff(tx, t.id, note, { internal: true, via: "mcp" })) };
    },
  );

  tool(
    "set_support_status",
    "ASR support staff: change a ticket's status (open, pending = waiting on customer, solved) and/or priority.",
    { ticket: ticketArg, status: statusArg.optional(), priority: z.enum(["normal", "high"]).optional() },
    async ({ ticket, status, priority }) => {
      await staff();
      const { thread: t } = await thread(ticket);
      await ctx.as((tx) => updateSupportThread(tx, t.id, { status, priority }));
      return { number: t.number, status: status ?? t.status, priority: priority ?? t.priority };
    },
  );

  tool(
    "assign_support_ticket",
    "ASR support staff: assign a ticket to someone on the support team (list_support_staff), to yourself (me), or to nobody (none).",
    { ticket: ticketArg, to: z.string().max(40).describe("me, none, or a staff member's user id") },
    async ({ ticket, to }) => {
      await staff();
      const { thread: t } = await thread(ticket);
      const assignTo = to === "me" ? ctx.userId : to === "none" ? null : z.uuid().parse(to);
      await ctx.as((tx) => updateSupportThread(tx, t.id, { assignTo }));
      return { number: t.number, assignedTo: assignTo };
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
}
