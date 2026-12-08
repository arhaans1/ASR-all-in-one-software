import "server-only";
import {
  createMenuLink,
  deleteMenuLink,
  EMAIL_SIGNATURE_MAX,
  getAgencyAccess,
  getEmailSignature,
  listMenuLinks,
  MENU_LINK_LIMIT,
  moveMenuLink,
  saveEmailSignature,
  updateMenuLink,
  UserFacingError,
} from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

/**
 * Personal and agency settings: the connected person's email signature (docs/CONVERSATIONS.md "Email signature") and
 * the agency's custom menu links in client accounts (docs/HIERARCHY.md "Custom menu links"). Both run as the person,
 * so RLS decides (their own profile row; menu links need agency owners).
 */
export function settingsTools(tool: ToolFn, ctx: McpCtx) {
  tool(
    "get_email_signature",
    "The connected person's email signature, added under the emails they send from the inbox (empty when none).",
    {},
    async () => ({ signature: await ctx.as((tx) => getEmailSignature(tx)), url: `${ctx.origin}/account/signature` }),
    { readOnly: true },
  );

  tool(
    "set_email_signature",
    `Set the connected person's email signature (plain text, up to ${EMAIL_SIGNATURE_MAX} characters; empty removes it). It's theirs only, in every account they work in.`,
    { signature: z.string().max(EMAIL_SIGNATURE_MAX) },
    async ({ signature }) => ({ signature: await ctx.as((tx) => saveEmailSignature(tx, signature)) }),
  );

  const agency = async (agencyId: string) => {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!access) throw new UserFacingError("You're not a member of that agency.");
  };
  const settingsUrl = (agencyId: string) => `${ctx.origin}/agency/${agencyId}/settings`;

  tool(
    "list_menu_links",
    "The agency's custom menu links: extra links in its client accounts' sidebars (label, https link with optional {{account.id}} / {{account.name}}, opened in a new tab or inside the app, and which client accounts; null = all), in menu order.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agency(agency_id);
      return { links: await ctx.as((tx) => listMenuLinks(tx, agency_id)), limit: MENU_LINK_LIMIT, url: settingsUrl(agency_id) };
    },
    { readOnly: true },
  );

  tool(
    "save_menu_link",
    `Add a custom menu link to the agency's client accounts (up to ${MENU_LINK_LIMIT}), or change one (link_id; send every field again). Agency owners only. open_in: new_tab (default) or embed (inside the app; the site must allow framing). sub_account_ids: the client accounts that show it; leave out for all.`,
    {
      agency_id: z.uuid(),
      link_id: z.uuid().optional(),
      label: z.string().min(1).max(40),
      url: z.string().max(2000).describe("https:// link; {{account.id}} and {{account.name}} are filled in per client account"),
      open_in: z.enum(["new_tab", "embed"]).default("new_tab"),
      sub_account_ids: z.array(z.uuid()).min(1).max(500).optional(),
    },
    async ({ agency_id, link_id, label, url, open_in, sub_account_ids }) => {
      await agency(agency_id);
      const input = { label, url, openIn: open_in, subAccountIds: sub_account_ids ?? null };
      const id = await ctx.as(async (tx) => {
        if (!link_id) return createMenuLink(tx, agency_id, input);
        await updateMenuLink(tx, agency_id, link_id, input);
        return link_id;
      });
      return { id, url: settingsUrl(agency_id) };
    },
  );

  tool(
    "move_menu_link",
    "Move a custom menu link up or down the menu. Agency owners only.",
    { agency_id: z.uuid(), link_id: z.uuid(), direction: z.enum(["up", "down"]) },
    async ({ agency_id, link_id, direction }) => {
      await agency(agency_id);
      await ctx.as((tx) => moveMenuLink(tx, agency_id, link_id, direction));
      return { ok: true };
    },
  );

  tool(
    "delete_menu_link",
    "Remove a custom menu link from every client account. Agency owners only. Ask the user first.",
    { agency_id: z.uuid(), link_id: z.uuid() },
    async ({ agency_id, link_id }) => {
      await agency(agency_id);
      await ctx.as((tx) => deleteMenuLink(tx, agency_id, link_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
