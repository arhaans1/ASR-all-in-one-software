import "server-only";
import { listPushDevices, pushEnabled, removePushDevice, sendTestPush, UserFacingError } from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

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
}
