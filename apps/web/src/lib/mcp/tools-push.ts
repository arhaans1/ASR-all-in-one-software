import "server-only";
import {
  type ChannelChange,
  getMyNotificationSettings,
  getNotificationDefaults,
  listPushDevices,
  NOTIFICATION_TYPES,
  type NotificationSetting,
  notificationType,
  pushEnabled,
  removePushDevice,
  resetMyNotificationSettings,
  resetNotificationDefaults,
  sendTestPush,
  setMyNotificationSettings,
  setNotificationDefaults,
  UserFacingError,
} from "@asr/core";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

const changesArg = z
  .array(z.object({ type: z.string().max(60), push: z.boolean().optional(), email: z.boolean().optional(), in_app: z.boolean().optional() }))
  .max(100)
  .optional()
  .describe("Switches to change, by type (keys from get_notification_defaults). Leave a switch out to keep it.");
const myChangesArg = z
  .array(z.object({ type: z.string().max(60), push: z.boolean().optional(), email: z.boolean().optional(), in_app: z.boolean().optional(), sound: z.boolean().optional().describe("sale only: play the cash-register sound in the phone app.") }))
  .max(100)
  .optional()
  .describe("Switches to change, by type (keys from get_my_notification_settings). Leave a switch out to keep it.");
const resetArg = z.boolean().optional().describe("true forgets this level's own choices first, so it follows the next level again.");
const levelArg = z.enum(["account", "agency"]).describe("account: what the account chose for its own team. agency: what the agency set for that account to begin with.");
const toChanges = (list: { type: string; push?: boolean; email?: boolean; in_app?: boolean; sound?: boolean }[] = []): ChannelChange[] =>
  list.map((c) => ({ type: c.type, ...(c.push === undefined ? {} : { push: c.push }), ...(c.email === undefined ? {} : { email: c.email }), ...(c.in_app === undefined ? {} : { inApp: c.in_app }), ...(c.sound === undefined ? {} : { sound: c.sound }) }));
const settingsOut = (list: NotificationSetting[]) =>
  list.map((s) => ({
    type: s.type,
    label: notificationType(s.type)?.label ?? s.type,
    push: s.channels.push,
    email: s.channels.email,
    in_app: s.channels.inApp,
    ...(s.sound === undefined ? {} : { sound: s.sound }),
    changed: s.own,
    ...(s.varies ? { depends_on_account: true } : {}),
  }));
const TYPE_KEYS = NOTIFICATION_TYPES.map((t) => t.key).join(", ");


/**
 * Your own phone and desktop notifications (Web Push). Turning them on needs the browser itself (it asks for
 * permission and creates the subscription), so that stays in the app at /account/notifications.
 */
export function pushTools(tool: ToolFn, ctx: McpCtx) {
  tool(
    "list_my_push_devices",
    "Your devices that get phone or desktop notifications (new messages in conversations assigned to you, team alerts): browsers, and phones with the ASR CRM app. Turn them on in each browser at /account/notifications, or in the app.",
    {},
    async () => {
      const devices = await ctx.as((tx) => listPushDevices(tx));
      return { enabled_on_server: pushEnabled(), settings_url: `${ctx.origin}/account/notifications`, devices: devices.map((d) => ({ id: d.id, label: d.label, type: d.app ? "phone_app" : "browser", added_at: d.createdAt, last_notified_at: d.lastSentAt })) };
    },
    { readOnly: true },
  );

  tool(
    "remove_my_push_device",
    "Stop notifications on one of your devices (id from list_my_push_devices).",
    { device_id: z.uuid() },
    async ({ device_id }) => {
      const removed = await ctx.as((tx) => removePushDevice(tx, { id: device_id }));
      if (!removed) throw new UserFacingError("Device not found. Call list_my_push_devices to see your devices.");
      return { removed: true };
    },
    { destructive: true, strict: true },
  );

  tool(
    "send_test_push_notification",
    "Send a test notification to all your devices, to check they get notifications.",
    {},
    async () => {
      if (!pushEnabled()) throw new UserFacingError("Notifications aren't set up on this server yet.");
      const r = await ctx.as((tx) => sendTestPush(tx));
      if (!r.devices) throw new UserFacingError(`You have no devices yet. Turn notifications on at ${ctx.origin}/account/notifications.`);
      return { devices: r.devices, reached: r.sent };
    },
  );

  tool(
    "get_my_notification_settings",
    "What you're notified about, by type: push (your devices), email and in_app for each. changed: you chose at least one switch yourself; otherwise it follows your account's defaults.",
    {},
    async () => ({ settings: settingsOut(await ctx.as((tx) => getMyNotificationSettings(tx, ctx.userId))), settings_url: `${ctx.origin}/account/notifications#types` }),
    { readOnly: true },
  );

  tool(
    "set_my_notification_settings",
    `Switch your own notifications on or off by type. Your choices win over every account's defaults. Types: ${TYPE_KEYS}. Returns all your settings.`,
    { changes: myChangesArg, reset: resetArg },
    async ({ changes, reset }) => {
      if (!changes?.length && !reset) throw new UserFacingError("Pass changes, or reset: true.");
      return ctx.as(async (tx) => {
        if (reset) await resetMyNotificationSettings(tx, ctx.userId);
        await setMyNotificationSettings(tx, ctx.userId, toChanges(changes));
        return { settings: settingsOut(await getMyNotificationSettings(tx, ctx.userId)) };
      });
    },
  );

  tool(
    "get_notification_defaults",
    "A client account's default notification settings by type, for everyone on its team who hasn't chosen for themselves. The account's own changes sit on top of what the agency set for it.",
    { ...subArg, level: levelArg },
    async ({ sub_account_id, level }) => {
      const a = await ctx.account(sub_account_id);
      return { level, settings: settingsOut(await ctx.as((tx) => getNotificationDefaults(tx, a.scope.subAccountId, level))) };
    },
    { readOnly: true },
  );

  tool(
    "set_notification_defaults",
    `Change a client account's default notification settings by type. level account needs "Edit settings" on the account; level agency is for agency owners. A person's own choices still win. Types: ${TYPE_KEYS}. Returns the saved defaults.`,
    { ...subArg, level: levelArg, changes: changesArg, reset: resetArg },
    async ({ sub_account_id, level, changes, reset }) => {
      if (!changes?.length && !reset) throw new UserFacingError("Pass changes, or reset: true.");
      const a = await ctx.account(sub_account_id);
      return ctx.as(async (tx) => {
        if (reset) await resetNotificationDefaults(tx, a.scope, level);
        await setNotificationDefaults(tx, a.scope, level, toChanges(changes));
        return { level, settings: settingsOut(await getNotificationDefaults(tx, a.scope.subAccountId, level)) };
      });
    },
  );
}
