import "server-only";
import {
  createMenuLink,
  DEFAULT_BRAND_COLOR,
  deleteMenuLink,
  EMAIL_SIGNATURE_MAX,
  getAgencyAccess,
  getEmailSignature,
  listMenuLinks,
  MENU_LINK_LIMIT,
  moveMenuLink,
  onboardingSettings,
  resolveBranding,
  saveEmailSignature,
  setAgencyLogo,
  updateAgencySettings,
  updateMenuLink,
  updateOnboardingSettings,
  UserFacingError,
} from "@asr/core";
import { emailLogoPreview } from "@asr/core/email-footer";
import { z } from "zod";
import { purgeAppDomainBrands } from "@/lib/app-domain";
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
    async () => ({ signature: await ctx.as((tx) => getEmailSignature(tx)), url: `${ctx.origin}/account/email` }),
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
    return access;
  };
  const agencySettings = (a: { id: string; name: string; branding: Record<string, unknown> }) => {
    const brand = resolveBranding(a.branding);
    const onboarding = onboardingSettings(a.branding);
    return { name: a.name, primaryColor: brand.primaryColor ?? DEFAULT_BRAND_COLOR, logoUrl: brand.logoUrl, logoUrlDark: brand.logoUrlDark, emailLogo: emailLogoPreview(brand.logoUrl, brand.logoUrlDark, ctx.origin), metaBusinessId: onboarding.metaBusinessId, welcomeVideoUrl: onboarding.welcomeVideoUrl, metaInstructions: onboarding.metaInstructions, metaVideoUrl: onboarding.metaVideoUrl, url: settingsUrl(a.id) };
  };
  const settingsUrl = (agencyId: string) => `${ctx.origin}/agency/${agencyId}/settings`;
  /** Menu links belong to the agency: pass agency_id, or any of its client accounts' sub_account_id (like every other tool). */
  const menuArg = {
    agency_id: z.uuid().optional().describe("Agency id; or pass sub_account_id instead"),
    sub_account_id: z.uuid().optional().describe("Any client account of the agency (from list_workspaces); used when agency_id is left out"),
  };
  const menuAgency = async (agencyId: string | undefined, subAccountId: string | undefined) => {
    const id = agencyId ?? (await ctx.account(subAccountId)).scope.agencyId;
    await agency(id);
    return id;
  };

  tool(
    "list_menu_links",
    "The agency's custom menu links: extra links in its client accounts' sidebars (label, https link with optional {{account.id}} / {{account.name}}, opened in a new tab or inside the app, and which client accounts; null = all), in menu order.",
    { ...menuArg },
    async ({ agency_id: agencyArg, sub_account_id }) => {
      const agency_id = await menuAgency(agencyArg, sub_account_id);
      return { links: await ctx.as((tx) => listMenuLinks(tx, agency_id)), limit: MENU_LINK_LIMIT, url: settingsUrl(agency_id) };
    },
    { readOnly: true },
  );

  tool(
    "save_menu_link",
    `Add a custom menu link to the agency's client accounts (up to ${MENU_LINK_LIMIT}), or change one (link_id; send every field again). Agency owners only. open_in: new_tab (default) or embed (inside the app; the site must allow framing). sub_account_ids: the client accounts that show it; leave out for all.`,
    {
      ...menuArg,
      link_id: z.uuid().optional(),
      label: z.string().min(1).max(40),
      url: z.string().max(2000).describe("https:// link; {{account.id}} and {{account.name}} are filled in per client account"),
      open_in: z.enum(["new_tab", "embed"]).default("new_tab"),
      sub_account_ids: z.array(z.uuid()).min(1).max(500).optional(),
    },
    async ({ agency_id: agencyArg, sub_account_id, link_id, label, url, open_in, sub_account_ids }) => {
      const agency_id = await menuAgency(agencyArg, sub_account_id);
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
    { ...menuArg, link_id: z.uuid(), direction: z.enum(["up", "down"]) },
    async ({ agency_id: agencyArg, sub_account_id, link_id, direction }) => {
      const agency_id = await menuAgency(agencyArg, sub_account_id);
      await ctx.as((tx) => moveMenuLink(tx, agency_id, link_id, direction));
      return { ok: true };
    },
  );

  tool(
    "delete_menu_link",
    "Remove a custom menu link from every client account. Agency owners only. Ask the user first.",
    { ...menuArg, link_id: z.uuid() },
    async ({ agency_id: agencyArg, sub_account_id, link_id }) => {
      const agency_id = await menuAgency(agencyArg, sub_account_id);
      await ctx.as((tx) => deleteMenuLink(tx, agency_id, link_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "get_agency_settings",
    "The agency's settings: its name, brand colour and logo (used in client accounts and its emails) and optional dark-mode logo (logoUrlDark: light text, shown by mail apps in dark mode; emailLogo: the logo pictures emails show in light mode, Gmail's dark mode and dark-mode mail apps), and client onboarding (the Meta Business ID clients add as a partner, the welcome video on the onboarding page).",
    { agency_id: z.uuid() },
    async ({ agency_id }) => agencySettings((await agency(agency_id)).agency),
    { readOnly: true },
  );

  tool(
    "update_agency_settings",
    "Change the agency's name, brand colour (#rrggbb, dark enough for white button text), Meta Business ID, welcome video link, or the Meta access instructions and video shown on the client's Meta step (links are https; \"\" removes one). Agency owners only. Pass only what changes; the logo is changed in the app.",
    {
      agency_id: z.uuid(),
      name: z.string().min(2).max(100).optional(),
      primary_color: z.string().max(7).optional(),
      meta_business_id: z.string().max(20).optional(),
      welcome_video_url: z.string().max(1000).optional(),
      meta_instructions: z.string().max(1000).optional(),
      meta_video_url: z.string().max(1000).optional(),
    },
    async ({ agency_id, name, primary_color, meta_business_id, welcome_video_url, meta_instructions, meta_video_url }) => {
      const before = await agency(agency_id);
      if (before.role !== "owner" && before.role !== "platform_admin") throw new UserFacingError("Only agency owners can change these settings.");
      const now = agencySettings(before.agency);
      if (name !== undefined || primary_color !== undefined) {
        await ctx.as((tx) => updateAgencySettings(tx, agency_id, { name: name ?? now.name, primaryColor: primary_color ?? now.primaryColor }));
        purgeAppDomainBrands();
      }
      if (meta_business_id !== undefined || welcome_video_url !== undefined || meta_instructions !== undefined || meta_video_url !== undefined) {
        await ctx.as((tx) =>
          updateOnboardingSettings(tx, agency_id, {
            metaBusinessId: meta_business_id ?? now.metaBusinessId ?? "",
            welcomeVideoUrl: welcome_video_url ?? now.welcomeVideoUrl ?? "",
            ...(meta_instructions !== undefined ? { metaInstructions: meta_instructions } : {}),
            ...(meta_video_url !== undefined ? { metaVideoUrl: meta_video_url } : {}),
          }),
        );
      }
      return agencySettings((await agency(agency_id)).agency);
    },
  );

  tool(
    "set_agency_logo",
    "Set or remove the agency's logo (variant light, the default) or its optional dark-mode logo (variant dark: a version with light text that mail apps in dark mode show on the dark background; without one, emails show the normal logo on a white panel). url: an https image link (upload_media gives one), or null to remove. Agency owners only. Returns the agency settings.",
    { agency_id: z.uuid(), variant: z.enum(["light", "dark"]).default("light"), url: z.url({ protocol: /^https$/ }).max(1000).nullable() },
    async ({ agency_id, variant, url }) => {
      const before = await agency(agency_id);
      if (before.role !== "owner" && before.role !== "platform_admin") throw new UserFacingError("Only agency owners can change these settings.");
      await ctx.as((tx) => setAgencyLogo(tx, agency_id, url, variant));
      purgeAppDomainBrands();
      return agencySettings((await agency(agency_id)).agency);
    },
  );
}
