import "server-only";
import {
  canManage,
  canManageQrNumber,
  disconnectChannel,
  getWhatsAppQrNumber,
  listWhatsAppGroups,
  releaseEmbeddedChannel,
  removeWhatsAppQrChannel,
  retrySubAccountRegistration,
  saveWhatsAppGroups,
  setDefaultWhatsAppQr,
  setWhatsAppQrCreateContacts,
  setWhatsAppQrOwner,
  turnOffWhatsAppGroup,
  UserFacingError,
  whatsappQrConfigured,
  workerClient,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Conversations → Channels as tools, with the page's checks (Conversations in the plan; admins for account-wide
 * changes; a WhatsApp (QR) number's owner or an admin for that number). Connecting a channel needs a password, a
 * token or a phone scan, so it stays in the app; these tools disconnect, tidy and look after what is connected.
 * Runs as the person (RLS); only the steps the page also runs server side use the service role, after those checks.
 */
export function channelTools(tool: ToolFn, ctx: McpCtx, deps: { worker?: () => Pick<ReturnType<typeof workerClient>, "logout"> | null } = {}) {
  const worker = deps.worker ?? (() => (whatsappQrConfigured() ? workerClient() : null));

  const member = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "conversations");
    return a;
  };
  const admin = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "conversations", { admin: "Only admins can connect and change channels." });
    return a;
  };
  /** A WhatsApp (QR) number this person may manage (their own; admins: any), as on the number's card. */
  const ownNumber = async (sub: string | undefined, channelId: string, verb = "remove") => {
    const a = await member(sub);
    const n = await ctx.as((tx) => getWhatsAppQrNumber(tx, a.scope.subAccountId, channelId));
    if (!n) throw new UserFacingError("That WhatsApp number isn't on this account any more.");
    if (!canManageQrNumber(n, { userId: ctx.userId, admin: canManage(a.level) })) throw new UserFacingError(`You can ${verb} only your own WhatsApp number. Ask an admin to change this one.`);
    return { a, n };
  };
  const scopeOf = (a: Awaited<ReturnType<typeof member>>) => ({ ...a.scope, userId: ctx.userId });

  tool(
    "disconnect_channel",
    "Disconnect a messaging channel of a client account (Conversations → Channels → Disconnect): email (the account's own SMTP), whatsapp (the official API number), imap (the connected mailbox) or chat (the website chat widget). Past messages stay. For a WhatsApp (QR) number use remove_whatsapp_number. Ask the user first.",
    { ...subArg, channel: z.enum(["email", "whatsapp", "imap", "chat"]) },
    async ({ sub_account_id, channel }) => {
      const a = await member(sub_account_id);
      const sub = a.scope.subAccountId;
      // A number connected with Embedded Signup: stop ASR's app getting its webhooks first (admins only), as the page does.
      if (channel === "whatsapp" && canManage(a.level)) await ctx.service((s) => releaseEmbeddedChannel(s, sub));
      await ctx.as((tx) => disconnectChannel(tx, sub, channel));
      return { ok: true, channel };
    },
    { destructive: true },
  );

  tool(
    "retry_whatsapp_registration",
    "Register the account's WhatsApp API number with Meta again when its registration failed (get_messaging_channels shows it). Admins. pin: the number's 6-digit two-step verification PIN, if it has one. Returns whether it's registered and Meta's reason if not.",
    { ...subArg, pin: z.string().regex(/^\d{6}$/, "The PIN is 6 digits.").optional() },
    async ({ sub_account_id, pin }) => {
      const a = await admin(sub_account_id);
      return ctx.service((s) => retrySubAccountRegistration(s, a.scope.subAccountId, { pin: pin ?? null }));
    },
  );

  // ── WhatsApp (QR) numbers (linking a number needs a phone scan in the app) ──
  tool(
    "remove_whatsapp_number",
    "Unlink and remove a WhatsApp (QR) number (list_whatsapp_numbers): its own owner or an admin. The phone is logged out of ASR; past messages stay. Automations and messages that used it fall back to the default number. Ask the user first.",
    { ...subArg, whatsapp_number_id: z.uuid() },
    async ({ sub_account_id, whatsapp_number_id }) => {
      const { a, n } = await ownNumber(sub_account_id, whatsapp_number_id);
      await worker()?.logout(n.id).catch(() => {}); // the worker may be down; forget it here anyway, as the page does
      await ctx.as((tx) => removeWhatsAppQrChannel(tx, a.scope.subAccountId, n.id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "set_default_whatsapp_number",
    "Make a WhatsApp (QR) number the account's default: messages and automations that don't pick a number send from it (admins).",
    { ...subArg, whatsapp_number_id: z.uuid() },
    async ({ sub_account_id, whatsapp_number_id }) => {
      const a = await admin(sub_account_id);
      await ctx.as((tx) => setDefaultWhatsAppQr(tx, a.scope.subAccountId, whatsapp_number_id));
      return { ok: true };
    },
  );

  tool(
    "set_whatsapp_number_owner",
    "Give a WhatsApp (QR) number to a team member (owner_user_id from list_account_people), or make it shared (null). Admins. A person's own number is where their conversations and the closer's messages send from.",
    { ...subArg, whatsapp_number_id: z.uuid(), owner_user_id: z.uuid().nullable() },
    async ({ sub_account_id, whatsapp_number_id, owner_user_id }) => {
      const a = await admin(sub_account_id);
      await ctx.as((tx) => setWhatsAppQrOwner(tx, a.scope.subAccountId, whatsapp_number_id, owner_user_id));
      return { ok: true };
    },
  );

  tool(
    "set_whatsapp_number_create_contacts",
    "Whether messages to a WhatsApp (QR) number (list_whatsapp_numbers) from people who aren't contacts yet create a contact and a conversation: its own owner or an admin. false (the default): only messages from existing contacts are saved, the rest are dropped here and stay on the phone. WhatsApp groups that are on and the official WhatsApp API aren't affected.",
    { ...subArg, whatsapp_number_id: z.uuid(), create_contacts: z.boolean() },
    async ({ sub_account_id, whatsapp_number_id, create_contacts }) => {
      const { n } = await ownNumber(sub_account_id, whatsapp_number_id, "change");
      await ctx.as((tx) => setWhatsAppQrCreateContacts(tx, n.id, create_contacts));
      return { ok: true, create_contacts };
    },
  );

  // ── WhatsApp groups on a linked number ──
  tool(
    "list_whatsapp_groups",
    "The WhatsApp groups a linked WhatsApp (QR) number is in, fresh from WhatsApp: jid, name, size, whether it's on for this number (its messages are recorded and you can message it as a contact tagged 'wa group') or on for another number.",
    { ...subArg, whatsapp_number_id: z.uuid() },
    async ({ sub_account_id, whatsapp_number_id }) => {
      const a = await member(sub_account_id);
      return ctx.as((tx) => listWhatsAppGroups(tx, scopeOf(a), whatsapp_number_id));
    },
    { readOnly: true },
  );

  tool(
    "save_whatsapp_groups",
    "Turn on exactly these groups for a linked WhatsApp (QR) number (from list_whatsapp_groups: jid and name); the number's other groups are turned off. Each group on becomes a contact tagged 'wa group'. Returns how many are on and off.",
    { ...subArg, whatsapp_number_id: z.uuid(), groups: z.array(z.object({ jid: z.string().min(1).max(200), name: z.string().max(200) })).max(500) },
    async ({ sub_account_id, whatsapp_number_id, groups }) => {
      const a = await member(sub_account_id);
      return ctx.as((tx) => saveWhatsAppGroups(tx, scopeOf(a), whatsapp_number_id, groups));
    },
  );

  tool(
    "turn_off_whatsapp_group",
    "Turn off one WhatsApp group by its contact id: nothing more is sent to it or recorded from it. The contact and its past messages stay.",
    { ...subArg, contact_id: z.uuid() },
    async ({ sub_account_id, contact_id }) => {
      const a = await member(sub_account_id);
      await ctx.as((tx) => turnOffWhatsAppGroup(tx, scopeOf(a), contact_id));
      return { ok: true };
    },
  );
}
