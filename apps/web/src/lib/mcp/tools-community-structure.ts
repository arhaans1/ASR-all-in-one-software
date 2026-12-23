import "server-only";
import {
  channelPosts,
  checkTheme,
  currentChannels,
  currentTiers,
  designOptions,
  discardCommunityDraft,
  draftChannels,
  draftDeleteUpgradePage,
  draftGroupVisibility,
  draftMenuStyles,
  draftMenuTabs,
  draftSidebarLinks,
  draftSidebarPromo,
  draftTheme,
  draftThemePreset,
  draftTiers,
  draftUpgradePage,
  getCommunityDraft,
  getMemberTier,
  getPortalSettings,
  getUpgradePage,
  groupVisibilities,
  listTierMembers,
  listUpgradePages,
  portalLook,
  portalShellState,
  portalThemeState,
  publishCommunityDraft,
  setMemberTier,
  setPortalScope,
  setProductTier,
  UserFacingError,
  type DraftChange,
  type TierRow,
} from "@asr/core";
import {
  checkMenuContrast,
  checkThemeContrast,
  effectiveTheme,
  MENU_LIMITS,
  menuContrastWarnings,
  menuDefaults,
  PORTAL_PRESETS,
  PORTAL_THEME_PRESETS,
  PRESET_LABELS,
  resolveMenus,
  THEME_COLOR_KEYS,
  type MenusPatch,
  type PortalThemeColors,
} from "@asr/core/portal-theme";
import type { UserTx } from "@asr/db";
import { PORTAL_FONTS } from "@asr/core/portal-look";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";
import { portalArg, usePortal } from "./tools-portals";

/**
 * Community Phase 1 (docs/COMMUNITY.md "Design and drafts", docs/PORTAL-THEME.md): the portal's theme, menu tabs, tiers,
 * channels, locked groups, Upgrade pages and sidebar. Structural changes are saved as a draft that members don't see:
 * the reply says so and names who approves (the agency on an agency connection, the client admin on the client's own),
 * then publish_community_draft makes them live. Routine items (a product's tier, a member's tier) apply at once.
 */
export function communityStructureTools(tool: ToolFn, ctx: McpCtx) {
  const ADMIN = "Only account admins can change the community's design.";
  const account = async (sub: string | undefined, admin?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "community", admin ? { admin } : {});
    return a;
  };
  type Acc = Awaited<ReturnType<typeof account>>;

  /** Runs `fn` as the person, in the portal given (the first when left out), with the draft scope. */
  const inPortal = <T>(a: Acc, portalId: string | undefined, fn: (tx: UserTx, scope: Acc["scope"] & { portalId: string }) => Promise<T>) =>
    ctx.as(async (tx) => {
      const p = await usePortal(tx, a.scope.subAccountId, portalId);
      return fn(tx, { ...a.scope, portalId: p });
    });

  /** The reply to a structural write: it's a draft, what's waiting, and who approves before publishing. */
  const drafted = (a: Acc, result: DraftChange[] | { changes: DraftChange[] }, extra: Record<string, unknown> = {}) => ({
    draft: true,
    ...extra,
    unpublished_changes: (Array.isArray(result) ? result : result.changes).map((c) => ({ key: c.key, what: c.what })),
    next: `Call publish_community_draft to make these live, after the ${a.agencyMember ? "agency" : "client admin"} approves. Members see nothing until then; discard_community_draft drops them.`,
    adminUrl: `${ctx.origin}/s/${a.scope.subAccountId}/learning/design`,
  });

  const tierOut = (t: TierRow) => ({
    id: t.id,
    name: t.name,
    rank: t.rank,
    badge_label: t.badge_label ?? null,
    badge_color: t.badge_color ?? null,
    badge_icon: t.badge_icon ?? null,
    badge_image_url: t.badge_image_url ?? null,
    description: t.description ?? null,
    group_ids: t.group_ids,
    course_ids: t.course_ids,
    members: t.members,
    products: t.products,
  });
  /** A tier as the draft list takes it (no rank or counts). */
  const tierInput = (t: TierRow | Record<string, unknown>) => {
    const r = t as Record<string, unknown>;
    return Object.fromEntries(["id", "name", "badge_label", "badge_color", "badge_icon", "badge_image_url", "description", "group_ids", "course_ids"].map((k) => [k, r[k] ?? undefined]).filter(([, v]) => v !== undefined && v !== null));
  };
  const channelInput = (c: Record<string, unknown>) =>
    Object.fromEntries(["id", "name", "emoji", "icon", "description", "posting_rule", "post_tier_ids", "read_only", "read_only_note", "pinned_post_id"].map((k) => [k, c[k] ?? undefined]).filter(([, v]) => v !== undefined && v !== null));

  const hexColor = z.string().describe("#rrggbb");
  const themeShape = z
    .object({
      preset: z.string().optional().describe(`${PORTAL_THEME_PRESETS.join(", ")} or custom`),
      colors: z.record(z.string(), z.unknown()).describe(`Colours as #rrggbb: ${THEME_COLOR_KEYS.join(", ")}; plus tier {<key>: colour} and medal {gold, silver, bronze}. Left out: the preset's`),
      background: z.record(z.string(), z.unknown()).optional().describe('{type: flat} | {type: gradient, gradient: {from, to, angle}} | {type: pattern, pattern: {kind: dots|polka|grid|diagonal|dashes, color, size 8-64, opacity 0.02-0.2}} | {type: image, imageUrl: https://…, tile}'),
      radius: z.object({ card: z.number().int().optional(), control: z.number().int().optional() }).optional().describe("card 12-16, control 8-12 (px)"),
      font: z.string().optional(),
      menus: z.record(z.string(), z.unknown()).optional().describe("Left and top menu styling, as set_portal_menu_style takes it (merged into what's there); left out: kept as it is"),
    })
    .passthrough();
  /** The menus' own fields: null puts one back to its default. Sizes and corners out of range are moved into it. */
  const menuStyle = (menu: "left" | "top") => {
    const { size, radius } = MENU_LIMITS[menu];
    const color = (what: string) => z.union([hexColor, z.null()]).optional().describe(`${what} (#rrggbb)`);
    return z
      .union([
        z
          .object({
            background: z.boolean().nullable().optional().describe(menu === "left" ? "Show the card behind the menu (default on)" : "Show a box behind the tabs (default off; a backgroundColor turns it on)"),
            backgroundColor: color("The background"),
            radius: z.number().nullable().optional().describe(`The background's corners, ${radius.min}-${radius.max} px`),
            font: z.enum(PORTAL_FONTS).nullable().optional(),
            size: z.number().nullable().optional().describe(`Text size, ${size.min}-${size.max} px (default 15)${menu === "left" ? "; channels are 1 px smaller" : "; on phones the bottom tabs use 10-12 px"}`),
            color: color("The text"),
            bold: z.boolean().nullable().optional(),
            italic: z.boolean().nullable().optional(),
            underline: z.boolean().nullable().optional(),
            activeBackground: color("The current page's highlight"),
            activeColor: color("The current page's text"),
          })
          .strict(),
        z.null(),
      ])
      .optional();
  };

  /**
   * The theme as stored and as members will see it once the draft is published. A portal without its own colours is drawn
   * from Branding, then the brand kit and the agency (app.portal_look, read only after the person's own access checks).
   */
  const themeNow = async (tx: UserTx, s: Acc["scope"] & { portalId: string }) => {
    const [state, settings] = await Promise.all([portalThemeState(tx, s.subAccountId, s.portalId), getPortalSettings(tx, s.subAccountId, s.portalId)]);
    const look =
      (await ctx
        .service(async (service) => {
          await setPortalScope(service, s.portalId);
          return portalLook(service, s.subAccountId);
        })
        .catch(() => null)) ?? settings;
    return { state, look, effective: effectiveTheme(state.draft ?? state.live, look) };
  };
  const menusOut = async (tx: UserTx, s: Acc["scope"] & { portalId: string }) => {
    const { effective } = await themeNow(tx, s);
    return { set: effective.menus ?? {}, menus: resolveMenus(effective), contrast: checkMenuContrast(effective), contrast_warnings: menuContrastWarnings(effective) };
  };

  // ── Theme ──────────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "get_portal_theme",
    "A community's one custom theme (docs/PORTAL-THEME.md): live (null, or only menus: drawn from the Branding colours), draft (unpublished, or null) and effective (what members see once the draft is published), with menus (the left and top menus' whole look) and contrast checks of the effective colours and menus. There are no light and dark modes: one theme per portal.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => {
        const { state, effective } = await themeNow(tx, s);
        return { portalId: s.portalId, live: state.live, draft: state.draft, effective, menus: resolveMenus(effective), contrast: checkThemeContrast(effective.colors), menu_contrast: checkMenuContrast(effective) };
      });
    },
    { readOnly: true },
  );

  tool(
    "list_portal_theme_presets",
    "The four theme presets (Warm Beige, Soft Blush, Crisp White, Futuristic Dark) with their full colours, background, radius and font, to start a theme from.",
    {},
    async () => ({ presets: PORTAL_THEME_PRESETS.map((p) => ({ preset: p, label: PRESET_LABELS[p], theme: PORTAL_PRESETS[p] })) }),
    { readOnly: true },
  );

  tool(
    "check_portal_theme_contrast",
    "Check theme colours for readability (WCAG): text on the background and cards, secondary text, button text on the main colour (3:1) and links. Pass colors (any left out come from preset, default crisp-white). Changes nothing.",
    { colors: z.record(z.string(), hexColor), preset: z.enum(PORTAL_THEME_PRESETS).optional() },
    async ({ colors, preset }) => {
      const base = PORTAL_PRESETS[preset ?? "crisp-white"].colors;
      const merged = { ...base, ...Object.fromEntries(Object.entries(colors).map(([k, v]) => [k, v.toLowerCase()])) } as PortalThemeColors;
      for (const k of THEME_COLOR_KEYS) if (!/^#[0-9a-f]{6}$/.test(merged[k])) throw new UserFacingError(`colors.${k} must be a colour like #4f46e5`);
      const checks = checkThemeContrast(merged);
      return { ok: checks.every((c) => c.ok), checks };
    },
    { readOnly: true },
  );

  tool(
    "set_portal_theme",
    "Save a community's whole custom theme as a draft (account admins): preset, colors (#rrggbb; unknown keys are refused), background, radius and font. The left and top menus' styling stays as it is (change it with set_portal_menu_style). Members see it once published (publish_community_draft). If colours fail the contrast check, it's refused with the problems unless accept_contrast_warnings is true (only after the admin agrees).",
    { ...subArg, ...portalArg, theme: themeShape, accept_contrast_warnings: z.boolean().optional() },
    async ({ sub_account_id, portal_id, theme, accept_contrast_warnings }) => {
      const a = await account(sub_account_id, ADMIN);
      const checked = checkTheme(theme);
      const failing = checkThemeContrast(checked.colors).filter((c) => !c.ok);
      if (failing.length && !accept_contrast_warnings) {
        throw new UserFacingError(`Some colours are hard to read: ${failing.map((c) => `${c.what} ${c.ratio.toFixed(1)}:1 (needs ${c.min}:1)`).join("; ")}. Change them, or pass accept_contrast_warnings: true once the admin agrees.`);
      }
      return inPortal(a, portal_id, async (tx, s) => {
        const changes = await draftTheme(tx, s, theme);
        const { contrast_warnings: menus } = await menusOut(tx, s);
        return drafted(a, changes, { contrast_warnings: [...failing.map((c) => c.what), ...menus] });
      });
    },
  );

  tool(
    "apply_portal_theme_preset",
    "Start a community's theme from a preset (saved as a draft; account admins): warm-beige, soft-blush, crisp-white or futuristic-dark. The menus' styling stays. Change colours afterwards with set_portal_theme.",
    { ...subArg, ...portalArg, preset: z.enum(PORTAL_THEME_PRESETS) },
    async ({ sub_account_id, portal_id, preset }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => drafted(a, await draftThemePreset(tx, s, preset)));
    },
  );

  // ── Menu styling ───────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "get_portal_menu_style",
    "How a community's left menu (Feed, channels, Messages, Members, groups) and top menu (Feed, Courses, Events, Leaderboard; the bottom tabs on phones) look: background (on or off, colour, corners), text (font, size, colour, bold, italic, underline) and the current page's highlight. live and draft (null: nothing unpublished) each give set (only what the team changed) and menus (the whole look, with defaults filled in from the theme) with WCAG AA contrast; defaults is what a reset gives; limits are the allowed sizes.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => {
        const { state, look, effective } = await themeNow(tx, s);
        const out = (stored: unknown) => {
          const theme = effectiveTheme(stored, look);
          return { set: theme.menus ?? {}, menus: resolveMenus(theme), contrast: checkMenuContrast(theme), contrast_warnings: menuContrastWarnings(theme) };
        };
        return { portalId: s.portalId, live: out(state.live), draft: state.draft ? out(state.draft) : null, defaults: menuDefaults(effective), limits: MENU_LIMITS, adminUrl: `${ctx.origin}/s/${s.subAccountId}/learning/design#theme` };
      });
    },
    { readOnly: true },
  );

  tool(
    "set_portal_menu_style",
    'Change how a community\'s left and / or top menu looks, as a draft (account admins). Pass only what changes, e.g. {left: {size: 16, activeColor: "#ffffff"}}: every other menu and theme setting stays as it is, and null puts one field back to its default. Sizes and corners out of range are moved into it (adjusted says which). contrast_warnings lists text that is hard to read (below 4.5:1): tell the user and suggest a better colour. Part of the theme\'s draft: publish with publish_community_draft (keys ["theme"]) after approval.',
    { ...subArg, ...portalArg, left: menuStyle("left"), top: menuStyle("top") },
    async ({ sub_account_id, portal_id, left, top }) => {
      const a = await account(sub_account_id, ADMIN);
      const patch = Object.fromEntries(Object.entries({ left, top }).filter(([, v]) => v !== undefined)) as MenusPatch;
      if (!Object.values(patch).some((v) => v === null || Object.keys(v ?? {}).length)) throw new UserFacingError("Pass left and / or top with what to change.");
      return inPortal(a, portal_id, async (tx, s) => {
        const { changes, adjusted } = await draftMenuStyles(tx, s, patch);
        return drafted(a, changes, { adjusted, ...(await menusOut(tx, s)) });
      });
    },
  );

  tool(
    "reset_portal_menu_style",
    "Put a community's left menu, top menu or both (the default) back to the default styling, as a draft (account admins). Colours, fonts and everything else in the theme stay. Publish with publish_community_draft (keys [\"theme\"]) after approval.",
    { ...subArg, ...portalArg, menu: z.enum(["left", "top", "both"]).optional() },
    async ({ sub_account_id, portal_id, menu }) => {
      const a = await account(sub_account_id, ADMIN);
      const patch: MenusPatch = { ...(menu !== "top" ? { left: null } : {}), ...(menu !== "left" ? { top: null } : {}) };
      return inPortal(a, portal_id, async (tx, s) => {
        const { changes } = await draftMenuStyles(tx, s, patch);
        const out = drafted(a, changes, await menusOut(tx, s));
        // Nothing was live, so the reset only dropped the draft.
        return changes.some((c) => c.key === "theme") ? out : { ...out, draft: false, next: "The menus are back to the defaults and nothing is waiting to be published for the theme." };
      });
    },
  );

  // ── Menu tabs ──────────────────────────────────────────────────────────────────────────────────────────────────

  const tabSchema = z.object({ label: z.string().max(24), url: z.string().describe("https://… or a portal page such as /learning"), icon: z.string().optional().describe("A Lucide icon name, kebab-case"), new_tab: z.boolean().optional() }).strict();

  tool(
    "list_portal_menu_tabs",
    "The extra tabs in a community's top bar (after Feed, Courses, Events and Leaderboard; two show, the rest go under More): live, draft (null: no change waiting) and current.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => {
        const st = await portalShellState(tx, s.subAccountId, s.portalId);
        return { live: st.live.menuTabs, draft: st.draft.menuTabs, current: st.current.menuTabs };
      });
    },
    { readOnly: true },
  );

  tool(
    "set_portal_menu_tabs",
    "Replace a community's extra menu tabs (up to 12, in order; [] removes them), saved as a draft (account admins).",
    { ...subArg, ...portalArg, tabs: z.array(tabSchema).max(12) },
    async ({ sub_account_id, portal_id, tabs }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => drafted(a, await draftMenuTabs(tx, s, tabs)));
    },
  );

  // ── Tiers ──────────────────────────────────────────────────────────────────────────────────────────────────────

  const tierFields = {
    name: z.string().max(60).optional(),
    badge_label: z.string().max(24).optional(),
    badge_color: hexColor.optional(),
    badge_icon: z.string().max(40).optional().describe("A Lucide icon name or an emoji"),
    badge_image_url: z.string().optional().describe("https:// image"),
    description: z.string().max(500).optional(),
    group_ids: z.array(z.uuid()).optional().describe("Groups this tier adds (higher tiers include them)"),
    course_ids: z.array(z.uuid()).optional().describe("Courses this tier adds (higher tiers include them)"),
  };
  const tiersNow = async (tx: UserTx, s: { subAccountId: string; portalId: string }) => (await currentTiers(tx, s.subAccountId, s.portalId)).tiers;
  const findTier = (list: TierRow[], id: string) => {
    const t = list.find((x) => x.id === id);
    if (!t) throw new UserFacingError("No tier with that tier_id in this community (list_community_tiers shows them).");
    return t;
  };

  tool(
    "list_community_tiers",
    "A community's tiers, lowest first: a higher tier includes every lower tier's groups and courses. Each: id, name, rank, badge, description, group_ids, course_ids, members (on it now) and products (that give it). draft: true when the list shown is an unpublished draft.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => {
        const t = await currentTiers(tx, s.subAccountId, s.portalId);
        return { draft: t.draft, tiers: t.tiers.map(tierOut), live: t.draft ? t.live.map(tierOut) : undefined };
      });
    },
    { readOnly: true },
  );

  tool(
    "create_community_tier",
    "Add a tier (saved as a draft; account admins). position: 1 is the lowest; left out, it goes on top (the highest).",
    { ...subArg, ...portalArg, ...tierFields, name: z.string().min(1).max(60), position: z.number().int().min(1).optional() },
    async ({ sub_account_id, portal_id, position, ...fields }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => {
        const list: Record<string, unknown>[] = (await tiersNow(tx, s)).map(tierInput);
        const id = crypto.randomUUID();
        list.splice(position ? Math.min(position - 1, list.length) : list.length, 0, { id, group_ids: [], course_ids: [], ...fields });
        return drafted(a, await draftTiers(tx, s, list), { tier_id: id });
      });
    },
  );

  tool(
    "update_community_tier",
    "Change a tier's name, badge, description, groups or courses (saved as a draft; account admins). Pass only what changes; group_ids and course_ids replace the lists.",
    { ...subArg, ...portalArg, tier_id: z.uuid(), ...tierFields },
    async ({ sub_account_id, portal_id, tier_id, ...fields }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => {
        const tiers = await tiersNow(tx, s);
        findTier(tiers, tier_id);
        const list = tiers.map((t) => (t.id === tier_id ? { ...tierInput(t), ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) } : tierInput(t)));
        return drafted(a, await draftTiers(tx, s, list));
      });
    },
  );

  tool(
    "set_tier_access",
    "Set which groups and courses a tier adds (saved as a draft; account admins). Higher tiers include them too. Pass group_ids and/or course_ids; each replaces that list.",
    { ...subArg, ...portalArg, tier_id: z.uuid(), group_ids: z.array(z.uuid()).optional(), course_ids: z.array(z.uuid()).optional() },
    async ({ sub_account_id, portal_id, tier_id, group_ids, course_ids }) => {
      const a = await account(sub_account_id, ADMIN);
      if (!group_ids && !course_ids) throw new UserFacingError("Pass group_ids or course_ids.");
      return inPortal(a, portal_id, async (tx, s) => {
        const tiers = await tiersNow(tx, s);
        findTier(tiers, tier_id);
        const list = tiers.map((t) => (t.id === tier_id ? { ...tierInput(t), ...(group_ids ? { group_ids } : {}), ...(course_ids ? { course_ids } : {}) } : tierInput(t)));
        return drafted(a, await draftTiers(tx, s, list));
      });
    },
  );

  tool(
    "reorder_community_tiers",
    "Put a community's tiers in order, lowest first (saved as a draft; account admins). Pass every tier's id. Once published, members' access follows the new order.",
    { ...subArg, ...portalArg, tier_ids: z.array(z.uuid()).min(1) },
    async ({ sub_account_id, portal_id, tier_ids }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => {
        const tiers = await tiersNow(tx, s);
        if (tier_ids.length !== tiers.length || tiers.some((t) => !tier_ids.includes(t.id))) throw new UserFacingError(`Pass every tier's id once: ${tiers.map((t) => `${t.name} (${t.id})`).join(", ")}.`);
        return drafted(a, await draftTiers(tx, s, tier_ids.map((id) => tierInput(findTier(tiers, id)))));
      });
    },
  );

  tool(
    "delete_community_tier",
    "Remove a tier (saved as a draft; account admins). Once published, its members lose what only that tier gave (unless another purchase or enrollment gives it) and its products stop giving a tier. Ask the user first, and say how many members are on it.",
    { ...subArg, ...portalArg, tier_id: z.uuid() },
    async ({ sub_account_id, portal_id, tier_id }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => {
        const tiers = await tiersNow(tx, s);
        const gone = findTier(tiers, tier_id);
        return drafted(a, await draftTiers(tx, s, tiers.filter((t) => t.id !== tier_id).map(tierInput)), { removed: gone.name, members_on_it: gone.members });
      });
    },
    { destructive: true },
  );

  tool(
    "set_product_tier",
    "Make a product give a tier to its buyers, or none (tier_id null; account admins). Applies at once (not a draft): it changes nobody until the next purchase. A full refund then takes the portal away unless another purchase or enrollment gives it; a partial refund or downgrade takes away only what the higher tier alone gave.",
    { ...subArg, ...portalArg, product_id: z.uuid(), tier_id: z.uuid().nullable() },
    async ({ sub_account_id, portal_id, product_id, tier_id }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => setProductTier(tx, s, product_id, tier_id));
    },
  );

  tool(
    "get_member_tier",
    "A contact's tier in a community: the tier (highest they hold), where it came from (purchase, subscription or manual) and every active grant.",
    { ...subArg, ...portalArg, contact_id: z.uuid() },
    async ({ sub_account_id, portal_id, contact_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => {
        const t = await getMemberTier(tx, s.subAccountId, s.portalId, contact_id);
        if (!t) throw new UserFacingError("There's no such contact in this account.");
        return t;
      });
    },
    { readOnly: true },
  );

  tool(
    "set_member_tier",
    "Change a contact's tier (or none with tier_id null; account admins). Applies at once and reports the groups and courses they gained and lost. Their posts stay. Ask the user before taking a tier away.",
    { ...subArg, ...portalArg, contact_id: z.uuid(), tier_id: z.uuid().nullable() },
    async ({ sub_account_id, portal_id, contact_id, tier_id }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => setMemberTier(tx, s, contact_id, tier_id));
    },
  );

  tool(
    "list_tier_members",
    "The community's members on a tier (all tiers when tier_id is left out), up to 200 at a time: contact, name, email, tier, source and when it was given.",
    { ...subArg, ...portalArg, tier_id: z.uuid().optional(), limit: z.number().int().min(1).max(200).optional(), offset: z.number().int().min(0).optional() },
    async ({ sub_account_id, portal_id, tier_id, limit, offset }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => listTierMembers(tx, s.subAccountId, s.portalId, { tierId: tier_id, limit: limit ?? 50, offset: offset ?? 0 }));
    },
    { readOnly: true },
  );

  // ── Channels ───────────────────────────────────────────────────────────────────────────────────────────────────

  const channelFields = {
    name: z.string().max(60).optional(),
    emoji: z.string().max(16).optional(),
    icon: z.string().max(40).optional().describe("A Lucide icon name, kebab-case (message-circle)"),
    description: z.string().max(300).optional(),
    posting_rule: z.enum(["all", "tier", "team"]).optional().describe("Who posts: all members, some tiers (post_tier_ids) or the team only"),
    post_tier_ids: z.array(z.uuid()).optional(),
    read_only: z.boolean().optional().describe("Nobody posts or comments (the team included); the note says why"),
    read_only_note: z.string().max(200).optional(),
    pinned_post_id: z.uuid().nullable().optional().describe("One of the channel's own posts, shown at its top (null unpins)"),
  };
  const channelsNow = async (tx: UserTx, s: { subAccountId: string; portalId: string }, communityId: string) => {
    const c = await currentChannels(tx, s.subAccountId, s.portalId, communityId);
    return c.channels.map((x) => channelInput(x as unknown as Record<string, unknown>));
  };

  tool(
    "list_community_channels",
    "A community's channels in order: id, name, emoji, icon, description, posting_rule (all, tier or team), post_tier_ids, read_only and its note, pinned_post_id, plus recent posts to pin. draft: true when this is an unpublished draft.",
    { ...subArg, ...portalArg, community_id: z.uuid() },
    async ({ sub_account_id, portal_id, community_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => {
        const c = await currentChannels(tx, s.subAccountId, s.portalId, community_id);
        const channels = await Promise.all(c.channels.map(async (ch) => ({ ...ch, recent_posts: await channelPosts(tx, s.subAccountId, ch.id, 10) })));
        return { draft: c.draft, channels };
      });
    },
    { readOnly: true },
  );

  tool(
    "create_community_channel",
    "Add a channel to a community (saved as a draft; account admins), at the end unless position (1 = first).",
    { ...subArg, ...portalArg, community_id: z.uuid(), ...channelFields, name: z.string().min(1).max(60), position: z.number().int().min(1).optional() },
    async ({ sub_account_id, portal_id, community_id, position, ...fields }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => {
        const list = await channelsNow(tx, s, community_id);
        const id = crypto.randomUUID();
        list.splice(position ? Math.min(position - 1, list.length) : list.length, 0, channelInput({ id, ...fields }));
        return drafted(a, await draftChannels(tx, s, community_id, list), { channel_id: id });
      });
    },
  );

  tool(
    "update_community_channel",
    "Change a channel (saved as a draft; account admins): name, emoji, icon, description (up to 300), posting_rule, post_tier_ids, read_only and its note, pinned_post_id. Pass only what changes.",
    { ...subArg, ...portalArg, community_id: z.uuid(), channel_id: z.uuid(), ...channelFields },
    async ({ sub_account_id, portal_id, community_id, channel_id, ...fields }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => {
        const list = await channelsNow(tx, s, community_id);
        if (!list.some((c) => c.id === channel_id)) throw new UserFacingError("No channel with that id in this community (list_community_channels shows them).");
        const patch = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
        const next = list.map((c) => (c.id === channel_id ? channelInput({ ...c, ...patch, pinned_post_id: patch.pinned_post_id === null ? undefined : (patch.pinned_post_id ?? c.pinned_post_id) }) : c));
        return drafted(a, await draftChannels(tx, s, community_id, next));
      });
    },
  );

  tool(
    "reorder_community_channels",
    "Put a community's channels in order (saved as a draft; account admins). Pass every channel's id.",
    { ...subArg, ...portalArg, community_id: z.uuid(), channel_ids: z.array(z.uuid()).min(1) },
    async ({ sub_account_id, portal_id, community_id, channel_ids }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => {
        const list = await channelsNow(tx, s, community_id);
        if (channel_ids.length !== list.length || list.some((c) => !channel_ids.includes(c.id as string))) throw new UserFacingError(`Pass every channel's id once: ${list.map((c) => `${c.name} (${c.id})`).join(", ")}.`);
        return drafted(a, await draftChannels(tx, s, community_id, channel_ids.map((id) => list.find((c) => c.id === id)!)));
      });
    },
  );

  // ── Locked groups and Upgrade pages ────────────────────────────────────────────────────────────────────────────

  tool(
    "set_group_locked_visibility",
    "For members without access to a group: show it with a lock (it opens the group's Upgrade page, never its posts, channels or members) or hide it (not listed; its address is not found). Saved as a draft (account admins).",
    { ...subArg, ...portalArg, community_id: z.uuid(), locked_visibility: z.enum(["show", "hide"]) },
    async ({ sub_account_id, portal_id, community_id, locked_visibility }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => drafted(a, await draftGroupVisibility(tx, s, community_id, locked_visibility), { groups: await groupVisibilities(tx, s.subAccountId, s.portalId) }));
    },
  );

  const upgradeArg = { community_id: z.uuid().nullable().optional().describe("The group; null or left out: the default page for locked groups without their own") };

  tool(
    "list_upgrade_pages",
    "A community's Upgrade pages: the default one and each group's, whether it's live and any unpublished change (change or delete). Also the groups, products on sale and calendars a page's button can use.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => {
        const o = await designOptions(tx, s.subAccountId, s.portalId);
        return { pages: await listUpgradePages(tx, s.subAccountId, s.portalId), groups: o.communities.filter((c) => c.kind === "group"), products: o.products, calendars: o.calendars };
      });
    },
    { readOnly: true },
  );

  tool(
    "get_upgrade_page",
    "A group's Upgrade page (or the default one) as it'll be once published: content (hero, inside cards, video, stories, cta, note), html, css and whether that's a draft. null: none yet (members see one made from the group).",
    { ...subArg, ...portalArg, ...upgradeArg },
    async ({ sub_account_id, portal_id, community_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => ({ page: await getUpgradePage(tx, s.subAccountId, s.portalId, community_id ?? null) }));
    },
    { readOnly: true },
  );

  tool(
    "set_upgrade_page",
    'Write a group\'s Upgrade page, or the default one (saved as a draft; account admins). content: {hero: {eyebrow?, title, subtitle?, image_url?}, inside_title?, inside: [{icon? (Lucide), title, text?}] (up to 9), video?: {url (YouTube, Vimeo or Bunny), title?}, stories_title?, stories: [{name, quote, result?, photo_url?}] (up to 6), cta: {label, type: checkout (product_id: a product on sale in this account) | booking (calendar_id) | whatsapp (whatsapp_number with country code, whatsapp_message?), url? (a page of this portal instead)}, note?}. Optional html and css replace the cards and stories; they are cleaned strictly: no scripts, forms, iframes, event handlers or outside styles.',
    { ...subArg, ...portalArg, ...upgradeArg, content: z.record(z.string(), z.unknown()), html: z.string().max(100_000).nullable().optional(), css: z.string().max(50_000).nullable().optional() },
    async ({ sub_account_id, portal_id, community_id, content, html, css }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => drafted(a, await draftUpgradePage(tx, s, community_id ?? null, { content, html: html ?? null, css: css ?? null })));
    },
  );

  tool(
    "delete_upgrade_page",
    "Delete a group's Upgrade page or the default one (saved as a draft; account admins). Once published, the group uses the default page, or one made from the group.",
    { ...subArg, ...portalArg, ...upgradeArg },
    async ({ sub_account_id, portal_id, community_id }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => drafted(a, await draftDeleteUpgradePage(tx, s, community_id ?? null)));
    },
    { destructive: true },
  );

  // ── Sidebar ────────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_sidebar_links",
    "The links under the groups in a community's sidebar: live, draft (null: no change waiting) and current.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => {
        const st = await portalShellState(tx, s.subAccountId, s.portalId);
        return { live: st.live.links, draft: st.draft.links, current: st.current.links };
      });
    },
    { readOnly: true },
  );

  tool(
    "set_sidebar_links",
    "Replace the sidebar's links (up to 20, in order; [] removes them), saved as a draft (account admins). Each: label, url (https:// or a portal page like /learning), icon (Lucide name or emoji), open_in_new_tab.",
    { ...subArg, ...portalArg, links: z.array(z.object({ id: z.uuid().optional(), label: z.string().max(40), url: z.string(), icon: z.string().max(40).optional(), open_in_new_tab: z.boolean().optional() }).strict()).max(20) },
    async ({ sub_account_id, portal_id, links }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => drafted(a, await draftSidebarLinks(tx, s, links)));
    },
  );

  tool(
    "get_sidebar_promo",
    "The promo card at the bottom of a community's sidebar: live, draft and current (null: none).",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => {
        const st = await portalShellState(tx, s.subAccountId, s.portalId);
        return { live: st.live.promo, draft: st.draft.promo ?? null, has_draft: st.draft.promo !== undefined, current: st.current.promo };
      });
    },
    { readOnly: true },
  );

  tool(
    "set_sidebar_promo",
    "Set the sidebar's promo card, or remove it with promo null (saved as a draft; account admins): enabled, title (up to 60), text (up to 280), image_url (https), button_label and button_url (both or neither).",
    {
      ...subArg,
      ...portalArg,
      promo: z.object({ enabled: z.boolean().optional(), title: z.string().max(60), text: z.string().max(280).optional(), image_url: z.string().optional(), button_label: z.string().max(30).optional(), button_url: z.string().optional() }).strict().nullable(),
    },
    async ({ sub_account_id, portal_id, promo }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => drafted(a, await draftSidebarPromo(tx, s, promo)));
    },
  );

  // ── Drafts ─────────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "get_community_draft",
    "A community's unpublished changes (theme, menu tabs, tiers, channels, locked groups, Upgrade pages, sidebar): key, what changed, when and by whom. Members see none of them until publish_community_draft.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, s) => {
        const d = await getCommunityDraft(tx, s.subAccountId, s.portalId);
        return { portalId: s.portalId, unpublished_changes: d.changes, approver: a.agencyMember ? "agency" : "client admin", adminUrl: `${ctx.origin}/s/${s.subAccountId}/learning/design` };
      });
    },
    { readOnly: true },
  );

  tool(
    "publish_community_draft",
    "Make a community's unpublished changes live, all together (or only the keys given, from get_community_draft); if any fails, nothing is published (account admins). Only call this after the approver (the agency on an agency connection, the client admin on the client's own) has approved. Tier changes re-apply every member's access.",
    { ...subArg, ...portalArg, keys: z.array(z.string()).optional() },
    async ({ sub_account_id, portal_id, keys }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => ({ ...(await publishCommunityDraft(tx, s, keys)), remaining: (await getCommunityDraft(tx, s.subAccountId, s.portalId)).changes }));
    },
  );

  tool(
    "discard_community_draft",
    "Drop a community's unpublished changes (all, or only the keys given) without publishing them (account admins). The portal stays as it is. Ask the user first.",
    { ...subArg, ...portalArg, keys: z.array(z.string()).optional() },
    async ({ sub_account_id, portal_id, keys }) => {
      const a = await account(sub_account_id, ADMIN);
      return inPortal(a, portal_id, async (tx, s) => discardCommunityDraft(tx, s, keys));
    },
    { destructive: true },
  );
}
