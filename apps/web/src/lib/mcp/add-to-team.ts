import { activateAdded, addedMessage, agencyAppOrigin, INVITE_VALID_DAYS } from "@asr/core";
import type { McpCtx } from "./context";

export const phoneArg = "Their WhatsApp phone number, with country code (e.g. +919876543210; without one it's read as Indian). A new account can sign in with a WhatsApp code sent to it";

/**
 * Puts the person an invitation was just written for (by ctx.as) on the team at once, like the app's Add user
 * (docs/ARCHITECTURE.md "Adding people"). `link` only when their account couldn't be made and they still have to accept.
 */
export async function addToTeam(ctx: McpCtx, p: Omit<Parameters<typeof activateAdded>[0], "origin" | "asUser" | "asService">) {
  const r = await activateAdded({ ...p, origin: agencyAppOrigin(p.agency.branding) ?? ctx.origin, asUser: ctx.as, asService: ctx.service });
  const email = p.email.trim().toLowerCase();
  return {
    email,
    status: r.status,
    emailed: r.emailed,
    ...(r.status === "active" ? { whatsappSignIn: r.phone } : { link: r.link, expiresInDays: INVITE_VALID_DAYS }),
    message: addedMessage(email, r),
  };
}
