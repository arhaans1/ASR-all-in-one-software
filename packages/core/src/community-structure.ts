/**
 * The portal's structure (docs/PORTAL-THEME.md, docs/COMMUNITY.md "Tiers", "Channels", "Upgrade pages", "Sidebar"):
 * its theme, top-bar tabs, sidebar links and promo card, tiers and what they open, channels' rules, locked groups and
 * upgrade pages, and the draft-then-publish flow for all of them.
 *
 * Structural changes are saved as drafts (portal_drafts, one row per item holding its whole new state). Members only
 * ever see what's published: publishing applies the drafts to the live tables in the caller's transaction, as the
 * person (RLS: account admins), and deletes them; discarding deletes them. Both are audited (portal_drafts' audit
 * trigger, and the live tables' own). Member tiers, product tiers, reads and mutes are not structural and apply at once.
 */
import {
  calendars,
  communities,
  communityChannels,
  communityMemberTiers,
  communityPosts,
  communityTierCourses,
  communityTierGroups,
  communityTiers,
  communityUpgradePages,
  contacts,
  courses,
  portalDrafts,
  portalSettings,
  portalSidebarLinks,
  products,
  productTierAccess,
  profiles,
  type UserTx,
} from "@asr/db";
import { and, asc, desc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { isMenusOnly, mergeMenus, parsePortalTheme, PORTAL_PRESETS, type MenusPatch, type PortalThemeSpec, type ThemeMenus } from "./portal-theme";
import { parseUpgradeContent, lucideName, type UpgradeContent } from "./upgrade-page";
import { sanitizeUpgradeCss, sanitizeUpgradeHtml } from "./upgrade-page-html";

/** `portalId` left out: the account's first portal (whose id is the account's). */
export type PortalScope = { agencyId: string; subAccountId: string; userId: string; portalId?: string };
const portalOf = (s: { subAccountId: string; portalId?: string }) => s.portalId ?? s.subAccountId;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const denied = (error: unknown): never => {
  if (isPermissionDenied(error)) throw new UserFacingError("Only account admins can change the portal's structure.");
  throw error;
};
const problems = (e: z.ZodError) =>
  e.issues
    .map((i) => {
      const at = i.path.length ? `${i.path.join(".")}: ` : "";
      return i.code === "unrecognized_keys" ? `${at}unknown field${i.keys.length > 1 ? "s" : ""} ${i.keys.join(", ")}` : `${at}${i.message}`;
    })
    .join("; ");
function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new UserFacingError(problems(r.error));
  return r.data;
}

const blankToUndefined = (v: unknown) => (v === "" || v === null ? undefined : v);
const opt = <T extends z.ZodTypeAny>(s: T) => z.preprocess(blankToUndefined, s.optional());
/** https://… or a page of the portal (/learning, /groups/<id>). */
const linkUrl = z
  .string()
  .trim()
  .max(1000)
  .refine((u) => /^https:\/\/[^\s"<>]+$/.test(u) || /^\/[A-Za-z0-9/_?=&.%-]*$/.test(u), "Links must start with https:// or be a page of the portal starting with /");
const hex = z
  .string()
  .trim()
  .transform((v) => v.toLowerCase())
  .pipe(z.string().regex(/^#[0-9a-f]{6}$/, "Colours look like #4f46e5"));
/** A Lucide icon name or one emoji. */
const iconOrEmoji = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .refine((v) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) || /^\p{Extended_Pictographic}/u.test(v), "Use a Lucide icon name (such as book-open) or one emoji");

// ── Shapes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const menuTabSchema = z
  .object({
    label: z.string().trim().min(1, "Each tab needs a label").max(24, "Tab labels can be up to 24 characters"),
    url: linkUrl,
    icon: opt(lucideName),
    new_tab: z.boolean().default(false),
  })
  .strict();
export const menuTabsSchema = z.array(menuTabSchema).max(12, "Up to 12 tabs");
export type MenuTab = z.output<typeof menuTabSchema>;

export const sidebarLinkSchema = z
  .object({
    id: opt(z.uuid()),
    label: z.string().trim().min(1, "Each link needs a label").max(40, "Link labels can be up to 40 characters"),
    url: linkUrl,
    icon: opt(iconOrEmoji),
    open_in_new_tab: z.boolean().default(false),
  })
  .strict();
export const sidebarLinksSchema = z.array(sidebarLinkSchema).max(20, "Up to 20 links");
export type SidebarLink = z.output<typeof sidebarLinkSchema> & { id: string };

export const promoSchema = z
  .object({
    enabled: z.boolean().default(true),
    title: z.string().trim().min(1, "Give the promo card a title").max(60),
    text: opt(z.string().trim().max(280)),
    image_url: opt(z.string().trim().max(1000).regex(/^https:\/\/[^\s"<>]+$/, "The image must be an https:// address")),
    button_label: opt(z.string().trim().max(30)),
    button_url: opt(linkUrl),
  })
  .strict()
  .refine((p) => !p.button_label === !p.button_url, "The promo card's button needs both a label and a link");
export type SidebarPromo = z.output<typeof promoSchema>;

export const tierSchema = z
  .object({
    id: opt(z.uuid()),
    name: z.string().trim().min(1, "Each tier needs a name").max(60),
    badge_label: opt(z.string().trim().max(24, "Badge labels can be up to 24 characters")),
    badge_color: opt(hex),
    badge_icon: opt(iconOrEmoji),
    badge_image_url: opt(z.string().trim().max(1000).regex(/^https:\/\/[^\s"<>]+$/, "The badge image must be an https:// address")),
    description: opt(z.string().trim().max(500)),
    group_ids: z.array(z.uuid()).max(200).default([]),
    course_ids: z.array(z.uuid()).max(200).default([]),
  })
  .strict();
/** Tiers lowest first: each one includes everything the ones before it give. */
export const tiersSchema = z.array(tierSchema).max(20, "Up to 20 tiers");
export type Tier = z.output<typeof tierSchema> & { id: string; rank: number };

export const CHANNEL_POSTING_RULES = ["all", "tier", "team"] as const;
export const channelSchema = z
  .object({
    id: opt(z.uuid()),
    name: z.string().trim().min(1, "Each channel needs a name").max(60),
    emoji: opt(z.string().trim().max(16)),
    icon: opt(lucideName),
    description: opt(z.string().trim().max(300, "Channel descriptions can be up to 300 characters")),
    posting_rule: z.enum(CHANNEL_POSTING_RULES, { message: "posting_rule is all, tier or team" }).default("all"),
    post_tier_ids: z.array(z.uuid()).max(20).default([]),
    read_only: z.boolean().default(false),
    read_only_note: opt(z.string().trim().max(200)),
    pinned_post_id: opt(z.uuid()),
  })
  .strict()
  .refine((c) => c.posting_rule !== "tier" || c.post_tier_ids.length > 0, "A channel where only some tiers post needs post_tier_ids");
export const channelsSchema = z.array(channelSchema).max(30, "Up to 30 channels");
export type ChannelDraft = z.output<typeof channelSchema> & { id: string };

export const groupDraftSchema = z.object({ locked_visibility: z.enum(["show", "hide"], { message: "locked_visibility is show or hide" }) }).strict();

export type UpgradePageValue = { content: UpgradeContent; html: string | null; css: string | null } | { deleted: true };

// ── Drafts ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type DraftKey = "theme" | "menu_tabs" | "sidebar_links" | "sidebar_promo" | "tiers" | `channels:${string}` | `group:${string}` | `upgrade:${string}`;
export const isDraftKey = (k: string): k is DraftKey =>
  /^(theme|menu_tabs|sidebar_links|sidebar_promo|tiers|channels:[0-9a-f-]{36}|group:[0-9a-f-]{36}|upgrade:([0-9a-f-]{36}|default))$/.test(k);

export type DraftRow = { key: DraftKey; value: unknown; updatedAt: Date; updatedBy: string | null };
export type DraftChange = { key: DraftKey; what: string; updated_at: string; updated_by: string | null };

/** The portal's unpublished changes, oldest first (RLS: Community or Courses). */
export async function draftRows(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<DraftRow[]> {
  const rows = await tx
    .select({ key: portalDrafts.key, value: portalDrafts.value, updatedAt: portalDrafts.updatedAt, updatedBy: profiles.fullName })
    .from(portalDrafts)
    .leftJoin(profiles, eq(profiles.id, portalDrafts.updatedBy))
    .where(and(eq(portalDrafts.subAccountId, subAccountId), eq(portalDrafts.portalId, portalId)))
    .orderBy(asc(portalDrafts.updatedAt));
  return rows.filter((r) => isDraftKey(r.key)) as DraftRow[];
}

async function communityNames(tx: UserTx, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = await tx.select({ id: communities.id, name: communities.name }).from(communities).where(inArray(communities.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Plain-English list of the unpublished changes, for the Draft badge and MCP replies. */
export async function describeDraft(tx: UserTx, rows: DraftRow[]): Promise<DraftChange[]> {
  const ids = rows.map((r) => r.key.split(":")[1]).filter((v): v is string => !!v && UUID.test(v));
  const names = await communityNames(tx, ids);
  const label = (key: DraftKey, value: unknown) => {
    const [kind, id] = key.split(":") as [string, string | undefined];
    const n = id && names.get(id) ? `"${names.get(id)}"` : "a group";
    switch (kind) {
      case "theme":
        return "Theme (colours, background, corners, font and menu styling)";
      case "menu_tabs":
        return "Top-bar menu tabs";
      case "sidebar_links":
        return "Sidebar links";
      case "sidebar_promo":
        return "Sidebar promo card";
      case "tiers":
        return "Tiers and what each one opens";
      case "channels":
        return `Channels in ${n}`;
      case "group":
        return `Whether ${n} shows to members who can't open it`;
      case "upgrade":
        return (value as { deleted?: boolean })?.deleted
          ? id === "default"
            ? "Removing the default upgrade page"
            : `Removing the upgrade page of ${n}`
          : id === "default"
            ? "The default upgrade page"
            : `Upgrade page of ${n}`;
      default:
        return key;
    }
  };
  return rows.map((r) => ({ key: r.key, what: label(r.key, r.value), updated_at: r.updatedAt.toISOString(), updated_by: r.updatedBy }));
}

export async function getCommunityDraft(tx: UserTx, subAccountId: string, portalId: string = subAccountId) {
  const rows = await draftRows(tx, subAccountId, portalId);
  return { changes: await describeDraft(tx, rows), rows };
}

async function draftValue<T>(tx: UserTx, subAccountId: string, portalId: string, key: DraftKey): Promise<T | undefined> {
  const [row] = await tx
    .select({ value: portalDrafts.value })
    .from(portalDrafts)
    .where(and(eq(portalDrafts.subAccountId, subAccountId), eq(portalDrafts.portalId, portalId), eq(portalDrafts.key, key)))
    .limit(1);
  return row ? (row.value as T) : undefined;
}

/** Saves an item's whole new state as a draft (account admins, RLS). Returns every unpublished change. */
export async function saveDraft(tx: UserTx, scope: PortalScope, key: DraftKey, value: unknown) {
  const portalId = portalOf(scope);
  // As jsonb text, so a null (e.g. "remove the promo card") is stored as JSON null, not SQL NULL.
  const json = sql`${JSON.stringify(value ?? null)}::jsonb`;
  await tx
    .insert(portalDrafts)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId, key, value: json, updatedBy: scope.userId })
    .onConflictDoUpdate({ target: [portalDrafts.portalId, portalDrafts.key], set: { value: json, updatedBy: scope.userId, updatedAt: sql`now()` } })
    .catch(denied);
  return (await getCommunityDraft(tx, scope.subAccountId, portalId)).changes;
}

/** Deletes the drafts given (all when left out) without publishing them. */
export async function discardCommunityDraft(tx: UserTx, scope: PortalScope, keys?: string[]) {
  const portalId = portalOf(scope);
  const where = and(eq(portalDrafts.subAccountId, scope.subAccountId), eq(portalDrafts.portalId, portalId), keys?.length ? inArray(portalDrafts.key, keys) : undefined);
  const gone = await tx.delete(portalDrafts).where(where).returning({ key: portalDrafts.key }).catch(denied);
  return { discarded: gone.map((g) => g.key) };
}

/**
 * Makes the drafts given (all when left out) live, together: if any fails, nothing is published. Tier changes then
 * re-apply every member's tier access (app.resync_portal_tiers).
 */
export async function publishCommunityDraft(tx: UserTx, scope: PortalScope, keys?: string[]) {
  const portalId = portalOf(scope);
  const rows = (await draftRows(tx, scope.subAccountId, portalId)).filter((r) => !keys?.length || keys.includes(r.key));
  if (keys?.length) {
    const missing = keys.filter((k) => !rows.some((r) => r.key === k));
    if (missing.length) throw new UserFacingError(`There's no unpublished change called ${missing.join(", ")}. Call get_community_draft to see them.`);
  }
  const s = { ...scope, portalId };
  // Tiers first: channels' posting tiers point at them.
  const order = (k: string) => (k === "tiers" ? 0 : k === "theme" ? 1 : 2);
  for (const r of [...rows].sort((a, b) => order(a.key) - order(b.key))) {
    const [kind, id] = r.key.split(":") as [string, string | undefined];
    if (kind === "theme") await applyTheme(tx, s, r.value);
    else if (kind === "menu_tabs") await upsertSettings(tx, s, { menuTabs: parse(menuTabsSchema, r.value) });
    else if (kind === "sidebar_promo") await upsertSettings(tx, s, { sidebarPromo: r.value === null ? null : parse(promoSchema, r.value) });
    else if (kind === "sidebar_links") await applySidebarLinks(tx, s, r.value as SidebarLink[]);
    else if (kind === "tiers") await applyTiers(tx, s, r.value as Tier[]);
    else if (kind === "channels" && id) await applyChannels(tx, s, id, r.value as ChannelDraft[]);
    else if (kind === "group" && id) await applyGroup(tx, s, id, parse(groupDraftSchema, r.value));
    else if (kind === "upgrade" && id) await applyUpgrade(tx, s, id === "default" ? null : id, r.value as UpgradePageValue);
  }
  if (rows.length) {
    await tx
      .delete(portalDrafts)
      .where(and(eq(portalDrafts.portalId, portalId), inArray(portalDrafts.key, rows.map((r) => r.key))))
      .catch(denied);
  }
  if (rows.some((r) => r.key === "tiers")) await tx.execute(sql`select app.resync_portal_tiers(${portalId}::uuid)`).catch(denied);
  return { published: rows.map((r) => r.key) };
}

async function upsertSettings(tx: UserTx, s: Required<PortalScope>, set: Partial<typeof portalSettings.$inferInsert>) {
  await tx
    .insert(portalSettings)
    .values({ agencyId: s.agencyId, subAccountId: s.subAccountId, portalId: s.portalId, ...set })
    .onConflictDoUpdate({ target: portalSettings.portalId, set })
    .catch(denied);
}

// ── Theme ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Checks a theme; throws the problems as one message. */
export function checkTheme(input: unknown): PortalThemeSpec {
  const r = parsePortalTheme(input);
  if (r.problems) throw new UserFacingError(r.problems.join("; "));
  return r.theme;
}

/** A theme as stored, live or draft: a whole one, or only menu styling (`{ menus }`) on a portal drawn from its Branding colours. */
export type StoredTheme = PortalThemeSpec | { menus?: ThemeMenus };

/**
 * Saves the theme live. brand_color and accent_color follow its primary and link colours, for everything else that reads
 * them; menu styling alone leaves them (and so the portal's colours) as they are.
 */
async function applyTheme(tx: UserTx, s: Required<PortalScope>, value: unknown) {
  if (isMenusOnly(value)) {
    const { menus } = checkMenus(undefined, value.menus ?? {});
    return upsertSettings(tx, s, { theme: menus ? { menus } : null });
  }
  const theme = checkTheme(value);
  await upsertSettings(tx, s, { theme, brandColor: theme.colors.primary, accentColor: theme.colors.link, font: theme.font });
}

/** The theme as stored (null: none yet, the portal draws one from the brand colours), and the draft if there is one. */
export async function portalThemeState(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<{ live: StoredTheme | null; draft: StoredTheme | null }> {
  const [row] = await tx
    .select({ theme: portalSettings.theme })
    .from(portalSettings)
    .where(and(eq(portalSettings.subAccountId, subAccountId), eq(portalSettings.portalId, portalId)))
    .limit(1);
  const draft = await draftValue<StoredTheme>(tx, subAccountId, portalId, "theme");
  return { live: (row?.theme as StoredTheme | null) ?? null, draft: draft ?? null };
}

function checkMenus(current: ThemeMenus | undefined, patch: unknown) {
  const r = mergeMenus(current, patch);
  if (r.problems) throw new UserFacingError(r.problems.join("; "));
  return r;
}
/** The theme being worked on (the draft, else what's live), one change at a time so two at once don't drop each other. */
async function themeToChange(tx: UserTx, scope: PortalScope) {
  const portalId = portalOf(scope);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`portal-theme:${portalId}`}, 0))`);
  const state = await portalThemeState(tx, scope.subAccountId, portalId);
  return { ...state, current: state.draft ?? state.live };
}

/** Saves a whole theme as a draft. The menu styling stays unless the theme brings its own, which is merged into it. */
export async function draftTheme(tx: UserTx, scope: PortalScope, input: unknown) {
  const { menus: _checked, ...theme } = checkTheme(input);
  const { current } = await themeToChange(tx, scope);
  const { menus } = checkMenus(current?.menus, (input as { menus?: unknown }).menus ?? {});
  return saveDraft(tx, scope, "theme", { ...theme, ...(menus ? { menus } : {}) });
}
/** Starts the theme from a preset; the menu styling stays. */
export async function draftThemePreset(tx: UserTx, scope: PortalScope, preset: string) {
  const theme = PORTAL_PRESETS[preset as keyof typeof PORTAL_PRESETS];
  if (!theme) throw new UserFacingError(`There's no preset called ${preset}. Use ${Object.keys(PORTAL_PRESETS).join(", ")}.`);
  return draftTheme(tx, scope, theme);
}

/**
 * Changes the left and / or top menu's styling as part of the theme's draft: only the fields given change, null puts a
 * field (or a whole menu) back to its default. Everything else in the theme stays as it is.
 */
export async function draftMenuStyles(tx: UserTx, scope: PortalScope, patch: MenusPatch) {
  const { live, draft, current } = await themeToChange(tx, scope);
  const { menus, adjusted } = checkMenus(current?.menus, patch);
  const { menus: _old, ...theme } = current ?? {};
  const next = { ...theme, ...(menus ? { menus } : {}) } as StoredTheme;
  // Nothing set and nothing live: there's no theme to publish, so no draft either.
  if (!Object.keys(next).length && !live) {
    if (draft) await discardCommunityDraft(tx, scope, ["theme"]);
    return { changes: (await getCommunityDraft(tx, scope.subAccountId, portalOf(scope))).changes, adjusted };
  }
  return { changes: await saveDraft(tx, scope, "theme", next), adjusted };
}

// ── Menu tabs, sidebar links, promo ────────────────────────────────────────────────────────────────────────────────

export async function portalShellState(tx: UserTx, subAccountId: string, portalId: string = subAccountId) {
  const [row] = await tx
    .select({ menuTabs: portalSettings.menuTabs, promo: portalSettings.sidebarPromo })
    .from(portalSettings)
    .where(and(eq(portalSettings.subAccountId, subAccountId), eq(portalSettings.portalId, portalId)))
    .limit(1);
  const links = await liveSidebarLinks(tx, subAccountId, portalId);
  const [dTabs, dLinks, dPromo] = await Promise.all([
    draftValue<MenuTab[]>(tx, subAccountId, portalId, "menu_tabs"),
    draftValue<SidebarLink[]>(tx, subAccountId, portalId, "sidebar_links"),
    draftValue<SidebarPromo | null>(tx, subAccountId, portalId, "sidebar_promo"),
  ]);
  const live = { menuTabs: ((row?.menuTabs as MenuTab[] | null) ?? []) as MenuTab[], links, promo: (row?.promo as SidebarPromo | null) ?? null };
  return {
    live,
    draft: { menuTabs: dTabs ?? null, links: dLinks ?? null, promo: dPromo === undefined ? undefined : dPromo },
    current: { menuTabs: dTabs ?? live.menuTabs, links: dLinks ?? live.links, promo: dPromo === undefined ? live.promo : dPromo },
  };
}

async function liveSidebarLinks(tx: UserTx, subAccountId: string, portalId: string): Promise<SidebarLink[]> {
  const rows = await tx
    .select()
    .from(portalSidebarLinks)
    .where(and(eq(portalSidebarLinks.subAccountId, subAccountId), eq(portalSidebarLinks.portalId, portalId)))
    .orderBy(asc(portalSidebarLinks.position), asc(portalSidebarLinks.createdAt));
  return rows.map((r) => ({ id: r.id, label: r.label, url: r.url, icon: r.icon ?? undefined, open_in_new_tab: r.openInNewTab }));
}

export async function draftMenuTabs(tx: UserTx, scope: PortalScope, tabs: unknown) {
  return saveDraft(tx, scope, "menu_tabs", parse(menuTabsSchema, tabs));
}
export async function draftSidebarLinks(tx: UserTx, scope: PortalScope, links: unknown) {
  const list = parse(sidebarLinksSchema, links).map((l) => ({ ...l, id: l.id ?? crypto.randomUUID() }));
  return saveDraft(tx, scope, "sidebar_links", list);
}
export async function draftSidebarPromo(tx: UserTx, scope: PortalScope, promo: unknown) {
  return saveDraft(tx, scope, "sidebar_promo", promo === null ? null : parse(promoSchema, promo));
}

async function applySidebarLinks(tx: UserTx, s: Required<PortalScope>, value: unknown) {
  const list = parse(sidebarLinksSchema, value).map((l) => ({ ...l, id: l.id ?? crypto.randomUUID() }));
  const ids = list.map((l) => l.id);
  await tx
    .delete(portalSidebarLinks)
    .where(and(eq(portalSidebarLinks.portalId, s.portalId), eq(portalSidebarLinks.subAccountId, s.subAccountId), ids.length ? notInArray(portalSidebarLinks.id, ids) : undefined))
    .catch(denied);
  for (const [i, l] of list.entries()) {
    const values = { label: l.label, url: l.url, icon: l.icon ?? null, openInNewTab: l.open_in_new_tab, position: i };
    await tx
      .insert(portalSidebarLinks)
      .values({ id: l.id, agencyId: s.agencyId, subAccountId: s.subAccountId, portalId: s.portalId, ...values })
      .onConflictDoUpdate({ target: portalSidebarLinks.id, set: values, where: eq(portalSidebarLinks.portalId, s.portalId) })
      .catch(denied);
  }
}

// ── Tiers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type TierRow = Tier & { members: number; products: { id: string; name: string }[] };

/** The portal's live tiers, lowest first, with what each opens, its products and how many members have it. */
export async function liveTiers(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<TierRow[]> {
  const tiers = await tx
    .select()
    .from(communityTiers)
    .where(and(eq(communityTiers.subAccountId, subAccountId), eq(communityTiers.portalId, portalId)))
    .orderBy(asc(communityTiers.rank));
  if (!tiers.length) return [];
  const ids = tiers.map((t) => t.id);
  const [groups, crs, prods, counts] = await Promise.all([
    tx.select().from(communityTierGroups).where(inArray(communityTierGroups.tierId, ids)),
    tx.select().from(communityTierCourses).where(inArray(communityTierCourses.tierId, ids)),
    tx
      .select({ tierId: productTierAccess.tierId, id: products.id, name: products.name })
      .from(productTierAccess)
      .innerJoin(products, eq(products.id, productTierAccess.productId))
      .where(inArray(productTierAccess.tierId, ids)),
    effectiveTiers(tx, subAccountId, portalId),
  ]);
  return tiers.map((t) => ({
    id: t.id,
    rank: t.rank,
    name: t.name,
    badge_label: t.badgeLabel ?? undefined,
    badge_color: t.badgeColor ?? undefined,
    badge_icon: t.badgeIcon ?? undefined,
    badge_image_url: t.badgeImageUrl ?? undefined,
    description: t.description ?? undefined,
    group_ids: groups.filter((g) => g.tierId === t.id).map((g) => g.communityId),
    course_ids: crs.filter((c) => c.tierId === t.id).map((c) => c.courseId),
    products: prods.filter((p) => p.tierId === t.id).map((p) => ({ id: p.id, name: p.name })),
    members: counts.filter((c) => c.tier_id === t.id).length,
  }));
}

/** The tiers as they'll be once published: the draft if there is one, else live. */
export async function currentTiers(tx: UserTx, subAccountId: string, portalId: string = subAccountId) {
  const live = await liveTiers(tx, subAccountId, portalId);
  const draft = await draftValue<Tier[]>(tx, subAccountId, portalId, "tiers");
  if (!draft) return { tiers: live, draft: false as const, live };
  const tiers: TierRow[] = draft.map((t, i) => {
    const l = live.find((x) => x.id === t.id);
    return { ...t, rank: i + 1, members: l?.members ?? 0, products: l?.products ?? [] };
  });
  return { tiers, draft: true as const, live };
}

/** Checks a tier list (lowest first) against the portal's groups and courses, and saves it as the draft. */
export async function draftTiers(tx: UserTx, scope: PortalScope, input: unknown) {
  const portalId = portalOf(scope);
  const list = parse(tiersSchema, input).map((t, i) => ({ ...t, id: t.id ?? crypto.randomUUID(), rank: i + 1 }));
  const names = list.map((t) => t.name.toLowerCase());
  if (new Set(names).size !== names.length) throw new UserFacingError("Two tiers have the same name.");
  const groupIds = [...new Set(list.flatMap((t) => t.group_ids))];
  const courseIds = [...new Set(list.flatMap((t) => t.course_ids))];
  if (groupIds.length) {
    const ok = await tx
      .select({ id: communities.id })
      .from(communities)
      .where(and(inArray(communities.id, groupIds), eq(communities.subAccountId, scope.subAccountId), eq(communities.portalId, portalId), eq(communities.kind, "group")));
    const bad = groupIds.filter((g) => !ok.some((o) => o.id === g));
    if (bad.length) throw new UserFacingError(`These aren't groups in this portal: ${bad.join(", ")}`);
  }
  if (courseIds.length) {
    const ok = await tx
      .select({ id: courses.id })
      .from(courses)
      .where(and(inArray(courses.id, courseIds), eq(courses.subAccountId, scope.subAccountId), eq(courses.portalId, portalId)));
    const bad = courseIds.filter((c) => !ok.some((o) => o.id === c));
    if (bad.length) throw new UserFacingError(`These aren't courses in this portal: ${bad.join(", ")}`);
  }
  return { tiers: list, changes: await saveDraft(tx, scope, "tiers", list.map(({ rank: _rank, ...t }) => t)) };
}

async function applyTiers(tx: UserTx, s: Required<PortalScope>, value: unknown) {
  const stored = Array.isArray(value) ? value.map((t) => (t && typeof t === "object" ? Object.fromEntries(Object.entries(t).filter(([k]) => k !== "rank")) : t)) : value;
  const list = parse(tiersSchema, stored).map((t, i) => ({ ...t, id: t.id ?? crypto.randomUUID(), rank: i + 1 }));
  const ids = list.map((t) => t.id);
  // Gone tiers take their members' tier rows with them (their tier access is then re-checked).
  await tx
    .delete(communityTiers)
    .where(and(eq(communityTiers.portalId, s.portalId), eq(communityTiers.subAccountId, s.subAccountId), ids.length ? notInArray(communityTiers.id, ids) : undefined))
    .catch(denied);
  await tx.execute(sql`set constraints community_tiers_rank_key deferred`);
  for (const t of list) {
    const values = {
      name: t.name,
      rank: t.rank,
      badgeLabel: t.badge_label ?? null,
      badgeColor: t.badge_color ?? null,
      badgeIcon: t.badge_icon ?? null,
      badgeImageUrl: t.badge_image_url ?? null,
      description: t.description ?? null,
    };
    await tx
      .insert(communityTiers)
      .values({ id: t.id, agencyId: s.agencyId, subAccountId: s.subAccountId, portalId: s.portalId, ...values })
      .onConflictDoUpdate({ target: communityTiers.id, set: values, where: eq(communityTiers.portalId, s.portalId) })
      .catch(denied);
    await tx
      .delete(communityTierGroups)
      .where(and(eq(communityTierGroups.tierId, t.id), t.group_ids.length ? notInArray(communityTierGroups.communityId, t.group_ids) : undefined))
      .catch(denied);
    await tx
      .delete(communityTierCourses)
      .where(and(eq(communityTierCourses.tierId, t.id), t.course_ids.length ? notInArray(communityTierCourses.courseId, t.course_ids) : undefined))
      .catch(denied);
    if (t.group_ids.length)
      await tx
        .insert(communityTierGroups)
        .values(t.group_ids.map((communityId) => ({ agencyId: s.agencyId, subAccountId: s.subAccountId, tierId: t.id, communityId })))
        .onConflictDoNothing()
        .catch(denied);
    if (t.course_ids.length)
      await tx
        .insert(communityTierCourses)
        .values(t.course_ids.map((courseId) => ({ agencyId: s.agencyId, subAccountId: s.subAccountId, tierId: t.id, courseId })))
        .onConflictDoNothing()
        .catch(denied);
  }
  await tx.execute(sql`set constraints community_tiers_rank_key immediate`);
}

/** Which tier each product gives (live; selling isn't structural). Null takes the product's tier away. */
export async function setProductTier(tx: UserTx, scope: PortalScope, productId: string, tierId: string | null) {
  if (!UUID.test(productId) || (tierId && !UUID.test(tierId))) throw new UserFacingError("Use a product's id and a tier's id.");
  const [product] = await tx
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(and(eq(products.id, productId), eq(products.subAccountId, scope.subAccountId)))
    .limit(1);
  if (!product) throw new UserFacingError("There's no such product in this account.");
  if (!tierId) {
    await tx.delete(productTierAccess).where(and(eq(productTierAccess.productId, productId), eq(productTierAccess.subAccountId, scope.subAccountId))).catch(denied);
    return { product: product.name, tier: null };
  }
  const [tier] = await tx
    .select({ id: communityTiers.id, name: communityTiers.name })
    .from(communityTiers)
    .where(and(eq(communityTiers.id, tierId), eq(communityTiers.subAccountId, scope.subAccountId), eq(communityTiers.portalId, portalOf(scope))))
    .limit(1);
  if (!tier) throw new UserFacingError("There's no such published tier in this portal. Publish the tiers draft first.");
  await tx
    .insert(productTierAccess)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, productId, tierId })
    .onConflictDoUpdate({ target: productTierAccess.productId, set: { tierId } })
    .catch(denied);
  return { product: product.name, tier: tier.name };
}

type TierInfo = {
  tier: { id: string; name: string; rank: number } | null;
  grants: { id: string; tier_id: string; tier: string; rank: number; source: string; status: string; order_id: string | null; subscription_id: string | null; granted_at: string; revoked_at: string | null }[];
  groups: string[];
  courses: string[];
};

/** A member's tier, every tier row they have had, and what their tier opens. Null without Community or Courses. */
export async function getMemberTier(tx: UserTx, subAccountId: string, portalId: string, contactId: string): Promise<TierInfo | null> {
  if (!UUID.test(contactId)) return null;
  const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.subAccountId, subAccountId))).limit(1);
  if (!contact) return null;
  const [row] = (await tx.execute(sql`select app.member_tier_info(${portalId}::uuid, ${contactId}::uuid) as i`)) as unknown as { i: TierInfo | null }[];
  return row?.i ?? null;
}

/**
 * Sets a member's tier by hand (or takes it away with null), at once: their other active tier rows are revoked and a
 * manual one added. Reports the groups and courses they gained and lost. Account admins, or anyone who can edit courses.
 */
export async function setMemberTier(tx: UserTx, scope: PortalScope, contactId: string, tierId: string | null) {
  const portalId = portalOf(scope);
  const before = await getMemberTier(tx, scope.subAccountId, portalId, contactId);
  if (!before) throw new UserFacingError("There's no such contact in this account.");
  if (tierId) {
    const [tier] = await tx
      .select({ id: communityTiers.id })
      .from(communityTiers)
      .where(and(eq(communityTiers.id, tierId), eq(communityTiers.portalId, portalId), eq(communityTiers.subAccountId, scope.subAccountId)))
      .limit(1);
    if (!tier) throw new UserFacingError("There's no such published tier in this portal.");
  }
  await tx
    .update(communityMemberTiers)
    .set({ status: "revoked" })
    .where(and(eq(communityMemberTiers.portalId, portalId), eq(communityMemberTiers.contactId, contactId), eq(communityMemberTiers.status, "active")))
    .catch(denied);
  if (tierId)
    await tx
      .insert(communityMemberTiers)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId, contactId, tierId, source: "manual", grantedBy: scope.userId })
      .catch(denied);
  const after = (await getMemberTier(tx, scope.subAccountId, portalId, contactId))!;
  const diff = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));
  const ids = [...new Set([...before.groups, ...after.groups])];
  const cids = [...new Set([...before.courses, ...after.courses])];
  const gNames = await communityNames(tx, ids);
  const cNames = cids.length ? new Map((await tx.select({ id: courses.id, t: courses.title }).from(courses).where(inArray(courses.id, cids))).map((r) => [r.id, r.t])) : new Map<string, string>();
  const named = (xs: string[], m: Map<string, string>) => xs.map((id) => ({ id, name: m.get(id) ?? id }));
  return {
    before: before.tier,
    after: after.tier,
    gained: { groups: named(diff(after.groups, before.groups), gNames), courses: named(diff(after.courses, before.courses), cNames) },
    lost: { groups: named(diff(before.groups, after.groups), gNames), courses: named(diff(before.courses, after.courses), cNames) },
  };
}

/**
 * Each member's effective tier in the portal (the highest-ranked active row; a subscription's only while its access
 * isn't paused), read as the person (RLS), like app.member_tier.
 */
async function effectiveTiers(tx: UserTx, subAccountId: string, portalId: string) {
  return (await tx.execute(sql`
    select distinct on (m.contact_id) m.contact_id, t.id as tier_id, t.name as tier, m.source, m.granted_at,
      coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'Member') as name, c.email
    from ${communityMemberTiers} m
    join ${communityTiers} t on t.id = m.tier_id
    join ${contacts} c on c.id = m.contact_id
    where m.sub_account_id = ${subAccountId} and m.portal_id = ${portalId} and m.status = 'active'
      and not exists (select 1 from public.subscriptions s where s.id = m.subscription_id and s.access_paused_at is not null)
    order by m.contact_id, t.rank desc, m.granted_at desc`)) as unknown as { contact_id: string; tier_id: string; tier: string; source: string; granted_at: string | Date; name: string; email: string | null }[];
}

/** Members with an active tier in the portal (their effective tier), newest first. */
export async function listTierMembers(tx: UserTx, subAccountId: string, portalId: string, opts: { tierId?: string; limit?: number; offset?: number } = {}) {
  const all = (await effectiveTiers(tx, subAccountId, portalId))
    .filter((r) => !opts.tierId || r.tier_id === opts.tierId)
    .map((r) => ({ contact_id: r.contact_id, name: r.name, email: r.email, tier_id: r.tier_id, tier: r.tier, source: r.source, since: new Date(r.granted_at) }))
    .sort((a, b) => +b.since - +a.since);
  const offset = Math.max(opts.offset ?? 0, 0);
  return { total: all.length, members: all.slice(offset, offset + Math.min(Math.max(opts.limit ?? 100, 1), 500)) };
}

// ── Channels and groups ────────────────────────────────────────────────────────────────────────────────────────────

export type CommunityChannelRow = ChannelDraft & { position: number; team_only: boolean };

export async function liveChannels(tx: UserTx, subAccountId: string, communityId: string): Promise<CommunityChannelRow[]> {
  const rows = await tx
    .select()
    .from(communityChannels)
    .where(and(eq(communityChannels.subAccountId, subAccountId), eq(communityChannels.communityId, communityId)))
    .orderBy(asc(communityChannels.position), asc(communityChannels.createdAt));
  return rows.map((c) => ({
    id: c.id,
    name: c.name,
    emoji: c.emoji ?? undefined,
    icon: c.icon ?? undefined,
    description: c.description ?? undefined,
    posting_rule: c.postingRule as ChannelDraft["posting_rule"],
    post_tier_ids: c.postTierIds,
    read_only: c.readOnly,
    read_only_note: c.readOnlyNote ?? undefined,
    pinned_post_id: c.pinnedPostId ?? undefined,
    position: c.position,
    team_only: c.teamOnly,
  }));
}

async function communityIn(tx: UserTx, subAccountId: string, portalId: string, communityId: string) {
  if (!UUID.test(communityId)) return null;
  const [c] = await tx
    .select({ id: communities.id, name: communities.name, kind: communities.kind, lockedVisibility: communities.lockedVisibility })
    .from(communities)
    .where(and(eq(communities.id, communityId), eq(communities.subAccountId, subAccountId), eq(communities.portalId, portalId)))
    .limit(1);
  return c ?? null;
}

/** A community's channels as they'll be once published (the draft if there is one) and whether that's a draft. */
export async function currentChannels(tx: UserTx, subAccountId: string, portalId: string, communityId: string) {
  const live = await liveChannels(tx, subAccountId, communityId);
  const draft = await draftValue<ChannelDraft[]>(tx, subAccountId, portalId, `channels:${communityId}`);
  if (!draft) return { channels: live, draft: false as const };
  const listed = new Set(draft.map((d) => d.id));
  return {
    channels: [
      ...draft.map((d, i) => ({ ...d, position: i, team_only: d.posting_rule === "team" })),
      ...live.filter((l) => !listed.has(l.id)).map((l, i) => ({ ...l, position: draft.length + i })),
    ],
    draft: true as const,
  };
}

/**
 * Saves a community's channel list (in order) as a draft. Channels left out keep their place after the listed ones;
 * delete_community_channel still deletes at once. Posting tiers must be the portal's (draft or live) tiers, and a
 * pinned post one of the channel's own posts.
 */
export async function draftChannels(tx: UserTx, scope: PortalScope, communityId: string, input: unknown) {
  const portalId = portalOf(scope);
  const community = await communityIn(tx, scope.subAccountId, portalId, communityId);
  if (!community) throw new UserFacingError("There's no such community or group in this portal.");
  const list = parse(channelsSchema, input).map((c) => ({ ...c, id: c.id ?? crypto.randomUUID() }));
  const live = await liveChannels(tx, scope.subAccountId, communityId);
  const liveIds = new Set(live.map((l) => l.id));
  const { tiers } = await currentTiers(tx, scope.subAccountId, portalId);
  const tierIds = new Set(tiers.map((t) => t.id));
  for (const c of list) {
    const bad = c.post_tier_ids.filter((t) => !tierIds.has(t));
    if (bad.length) throw new UserFacingError(`${c.name}: these aren't tiers of this portal: ${bad.join(", ")}`);
    if (c.pinned_post_id) {
      if (!liveIds.has(c.id)) throw new UserFacingError(`${c.name}: a new channel has no posts to pin yet.`);
      const [p] = await tx
        .select({ id: communityPosts.id })
        .from(communityPosts)
        .where(and(eq(communityPosts.id, c.pinned_post_id), eq(communityPosts.channelId, c.id)))
        .limit(1);
      if (!p) throw new UserFacingError(`${c.name}: the pinned post must be one of the channel's own posts.`);
    }
  }
  return { channels: list, changes: await saveDraft(tx, scope, `channels:${communityId}`, list) };
}

async function applyChannels(tx: UserTx, s: Required<PortalScope>, communityId: string, value: unknown) {
  const community = await communityIn(tx, s.subAccountId, s.portalId, communityId);
  if (!community) return; // The community was deleted since: nothing to apply.
  const list = parse(channelsSchema, value).map((c) => ({ ...c, id: c.id ?? crypto.randomUUID() }));
  const live = await liveChannels(tx, s.subAccountId, communityId);
  const liveIds = new Set(live.map((l) => l.id));
  for (const [i, c] of list.entries()) {
    const values = {
      name: c.name,
      emoji: c.emoji ?? null,
      icon: c.icon ?? null,
      description: c.description ?? null,
      postingRule: c.posting_rule,
      teamOnly: c.posting_rule === "team",
      postTierIds: c.posting_rule === "tier" ? c.post_tier_ids : [],
      readOnly: c.read_only,
      readOnlyNote: c.read_only ? (c.read_only_note ?? null) : null,
      pinnedPostId: c.pinned_post_id ?? null,
      position: i,
    };
    if (liveIds.has(c.id)) {
      await tx.update(communityChannels).set(values).where(and(eq(communityChannels.id, c.id), eq(communityChannels.communityId, communityId))).catch(denied);
    } else {
      await tx
        .insert(communityChannels)
        .values({ id: c.id, agencyId: s.agencyId, subAccountId: s.subAccountId, communityId, ...values, pinnedPostId: null })
        .catch(denied);
    }
  }
  const listed = new Set(list.map((c) => c.id));
  for (const [i, l] of live.filter((l) => !listed.has(l.id)).entries()) {
    await tx.update(communityChannels).set({ position: list.length + i }).where(eq(communityChannels.id, l.id)).catch(denied);
  }
}

export async function draftGroupVisibility(tx: UserTx, scope: PortalScope, communityId: string, visibility: "show" | "hide") {
  const community = await communityIn(tx, scope.subAccountId, portalOf(scope), communityId);
  if (!community || community.kind !== "group") throw new UserFacingError("There's no such group in this portal (the main community can't be locked).");
  return saveDraft(tx, scope, `group:${communityId}`, parse(groupDraftSchema, { locked_visibility: visibility }));
}

async function applyGroup(tx: UserTx, s: Required<PortalScope>, communityId: string, value: { locked_visibility: "show" | "hide" }) {
  await tx
    .update(communities)
    .set({ lockedVisibility: value.locked_visibility })
    .where(and(eq(communities.id, communityId), eq(communities.subAccountId, s.subAccountId), eq(communities.kind, "group")))
    .catch(denied);
}

/** Each group's locked visibility as it'll be once published. */
export async function groupVisibilities(tx: UserTx, subAccountId: string, portalId: string = subAccountId) {
  const rows = await tx
    .select({ id: communities.id, name: communities.name, lockedVisibility: communities.lockedVisibility })
    .from(communities)
    .where(and(eq(communities.subAccountId, subAccountId), eq(communities.portalId, portalId), eq(communities.kind, "group")))
    .orderBy(asc(communities.position), asc(communities.createdAt));
  const drafts = (await draftRows(tx, subAccountId, portalId)).filter((r) => r.key.startsWith("group:"));
  return rows.map((r) => {
    const d = drafts.find((x) => x.key === `group:${r.id}`)?.value as { locked_visibility?: string } | undefined;
    return { id: r.id, name: r.name, locked_visibility: (d?.locked_visibility ?? r.lockedVisibility) as "show" | "hide", draft: !!d };
  });
}

// ── Upgrade pages ──────────────────────────────────────────────────────────────────────────────────────────────────

export type UpgradePageState = { community_id: string | null; content: UpgradeContent | null; html: string | null; css: string | null; draft: boolean; deleted?: boolean };

async function liveUpgradePage(tx: UserTx, subAccountId: string, portalId: string, communityId: string | null) {
  const [row] = await tx
    .select()
    .from(communityUpgradePages)
    .where(
      and(
        eq(communityUpgradePages.subAccountId, subAccountId),
        eq(communityUpgradePages.portalId, portalId),
        communityId ? eq(communityUpgradePages.communityId, communityId) : isNull(communityUpgradePages.communityId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** A group's upgrade page (null: the portal's default page) as it'll be once published. */
export async function getUpgradePage(tx: UserTx, subAccountId: string, portalId: string, communityId: string | null): Promise<UpgradePageState | null> {
  const draft = await draftValue<UpgradePageValue>(tx, subAccountId, portalId, `upgrade:${communityId ?? "default"}`);
  if (draft) return "deleted" in draft ? { community_id: communityId, content: null, html: null, css: null, draft: true, deleted: true } : { community_id: communityId, ...draft, draft: true };
  const live = await liveUpgradePage(tx, subAccountId, portalId, communityId);
  if (!live) return null;
  return { community_id: communityId, content: live.content as UpgradeContent, html: live.html, css: live.css, draft: false };
}

/** Every upgrade page of the portal (live, with any drafts over them). */
export async function listUpgradePages(tx: UserTx, subAccountId: string, portalId: string = subAccountId) {
  const live = await tx
    .select({ communityId: communityUpgradePages.communityId, updatedAt: communityUpgradePages.updatedAt })
    .from(communityUpgradePages)
    .where(and(eq(communityUpgradePages.subAccountId, subAccountId), eq(communityUpgradePages.portalId, portalId)));
  const drafts = (await draftRows(tx, subAccountId, portalId)).filter((r) => r.key.startsWith("upgrade:"));
  const keys = new Set([...live.map((l) => l.communityId ?? "default"), ...drafts.map((d) => d.key.slice(8))]);
  const names = await communityNames(tx, [...keys].filter((k) => k !== "default"));
  return [...keys].map((k) => {
    const d = drafts.find((x) => x.key === `upgrade:${k}`);
    return {
      community_id: k === "default" ? null : k,
      group: k === "default" ? "Default page (any locked group without its own)" : (names.get(k) ?? k),
      live: live.some((l) => (l.communityId ?? "default") === k),
      draft: d ? ((d.value as { deleted?: boolean }).deleted ? "delete" : "change") : null,
    };
  });
}

/**
 * Checks an upgrade page and saves it as a draft: the content's shape, that its button's product or calendar is this
 * account's (the product on sale), and the team's own HTML and CSS, cleaned strictly.
 */
export async function draftUpgradePage(tx: UserTx, scope: PortalScope, communityId: string | null, input: { content: unknown; html?: string | null; css?: string | null }) {
  const portalId = portalOf(scope);
  if (communityId) {
    const community = await communityIn(tx, scope.subAccountId, portalId, communityId);
    if (!community || community.kind !== "group") throw new UserFacingError("Upgrade pages are for groups in this portal; leave community_id out for the default page.");
  }
  const parsed = parseUpgradeContent(input.content);
  if (parsed.problems) throw new UserFacingError(parsed.problems.join("; "));
  await checkCtaTarget(tx, scope.subAccountId, parsed.content);
  const value = { content: parsed.content, html: sanitizeUpgradeHtml(input.html), css: sanitizeUpgradeCss(input.css) };
  return { page: value, changes: await saveDraft(tx, scope, `upgrade:${communityId ?? "default"}`, value) };
}

export async function draftDeleteUpgradePage(tx: UserTx, scope: PortalScope, communityId: string | null) {
  const portalId = portalOf(scope);
  const live = await liveUpgradePage(tx, scope.subAccountId, portalId, communityId);
  const key = `upgrade:${communityId ?? "default"}` as DraftKey;
  if (!live) {
    // Nothing live: dropping the draft is enough.
    await discardCommunityDraft(tx, scope, [key]);
    return (await getCommunityDraft(tx, scope.subAccountId, portalId)).changes;
  }
  return saveDraft(tx, scope, key, { deleted: true });
}

async function checkCtaTarget(tx: UserTx, subAccountId: string, content: UpgradeContent) {
  const cta = content.cta;
  if (cta.url) return;
  if (cta.type === "checkout") {
    const [p] = await tx
      .select({ status: products.status })
      .from(products)
      .where(and(eq(products.id, cta.product_id!), eq(products.subAccountId, subAccountId)))
      .limit(1);
    if (!p) throw new UserFacingError("The button's product isn't one of this account's products.");
    if (p.status !== "active") throw new UserFacingError("The button's product isn't on sale (make it active first).");
  }
  if (cta.type === "booking") {
    const [c] = await tx.select({ id: calendars.id }).from(calendars).where(and(eq(calendars.id, cta.calendar_id!), eq(calendars.subAccountId, subAccountId))).limit(1);
    if (!c) throw new UserFacingError("The button's calendar isn't one of this account's calendars.");
  }
}

async function applyUpgrade(tx: UserTx, s: Required<PortalScope>, communityId: string | null, value: UpgradePageValue) {
  const live = await liveUpgradePage(tx, s.subAccountId, s.portalId, communityId);
  if ("deleted" in value) {
    if (live) await tx.delete(communityUpgradePages).where(eq(communityUpgradePages.id, live.id)).catch(denied);
    return;
  }
  const parsed = parseUpgradeContent(value.content);
  if (parsed.problems) throw new UserFacingError(parsed.problems.join("; "));
  if (communityId && !(await communityIn(tx, s.subAccountId, s.portalId, communityId))) return;
  const values = { content: parsed.content, html: sanitizeUpgradeHtml(value.html), css: sanitizeUpgradeCss(value.css), updatedBy: s.userId };
  if (live) await tx.update(communityUpgradePages).set(values).where(eq(communityUpgradePages.id, live.id)).catch(denied);
  else await tx.insert(communityUpgradePages).values({ agencyId: s.agencyId, subAccountId: s.subAccountId, portalId: s.portalId, communityId, ...values }).catch(denied);
}

// ── The portal (app_service, after the signed student session) ─────────────────────────────────────────────────────

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => ((await tx.execute(sql`select ${q} as r`)) as unknown as { r: T | null }[])[0]?.r ?? null;

export type TierBadge = { tier_id: string; name: string; label: string; color: string | null; icon: string | null; image_url: string | null; rank: number };
export type PortalShellData = { menu_tabs: MenuTab[]; promo: SidebarPromo | null; links: Omit<SidebarLink, "id">[] };

/** The published top-bar tabs, sidebar links and promo card. */
export async function portalShell(tx: UserTx, sub: string): Promise<PortalShellData> {
  const r = await one<PortalShellData>(tx, sql`app.portal_shell(${sub}::uuid)`);
  return { menu_tabs: r?.menu_tabs ?? [], promo: r?.promo?.enabled === false ? null : (r?.promo ?? null), links: r?.links ?? [] };
}

/** Tier badges of these people in the portal, by contact id (people without a tier are left out). */
export async function studentTierBadges(tx: UserTx, sub: string, contactIds: (string | null | undefined)[]): Promise<Record<string, TierBadge>> {
  const ids = [...new Set(contactIds.filter((c): c is string => !!c && UUID.test(c)))];
  if (!ids.length) return {};
  return (await one<Record<string, TierBadge>>(tx, sql`app.student_tier_badges(${sub}::uuid, ${`{${ids.join(",")}}`}::uuid[])`)) ?? {};
}

/** Unread posts by others per channel ({ community: { channel: n } }), muted channels left out. */
export async function studentChannelUnread(tx: UserTx, sub: string, contactId: string): Promise<Record<string, Record<string, number>>> {
  return (await one<Record<string, Record<string, number>>>(tx, sql`app.student_channel_unread(${sub}::uuid, ${contactId}::uuid)`)) ?? {};
}
export async function markChannelRead(tx: UserTx, sub: string, contactId: string, channelId: string) {
  return UUID.test(channelId) ? !!(await one<boolean>(tx, sql`app.student_channel_read(${sub}::uuid, ${contactId}::uuid, ${channelId}::uuid)`)) : false;
}
export async function muteChannel(tx: UserTx, sub: string, contactId: string, channelId: string, muted: boolean) {
  return UUID.test(channelId) ? one<boolean>(tx, sql`app.student_channel_mute(${sub}::uuid, ${contactId}::uuid, ${channelId}::uuid, ${muted})`) : null;
}
export type ChannelInfo = {
  id: string;
  name: string;
  emoji: string | null;
  icon: string | null;
  description: string | null;
  posting_rule: "all" | "tier" | "team";
  read_only: boolean;
  read_only_note: string | null;
  members: number;
  muted: boolean;
  people: { contact_id: string; name: string; team: boolean }[];
  /** What opens the channel when the member can't read it yet; null when open. */
  lock?: import("./community").MemberChannelLock | null;
};
export async function channelInfo(tx: UserTx, sub: string, contactId: string, channelId: string) {
  return UUID.test(channelId) ? one<ChannelInfo>(tx, sql`app.student_channel_info(${sub}::uuid, ${contactId}::uuid, ${channelId}::uuid)`) : null;
}

export type StudentUpgradePage = {
  community: { id: string; name: string; description: string | null; cover_image_url: string | null; icon_url: string | null; members: number };
  access: boolean;
  page: { content: UpgradeContent; html: string | null; css: string | null; default: boolean } | null;
  offers: import("./community").AccessOffer[];
};
/** A locked group's Upgrade page for this member; null for a group they can't see (or that isn't a group). */
export async function studentUpgradePage(tx: UserTx, sub: string, contactId: string, communityId: string) {
  return UUID.test(communityId) ? one<StudentUpgradePage>(tx, sql`app.student_upgrade_page(${sub}::uuid, ${contactId}::uuid, ${communityId}::uuid)`) : null;
}

// ── Pick-lists for the Design tab and MCP ──────────────────────────────────────────────────────────────────────────

/** What the Design tab offers: the portal's communities and courses, the account's products on sale and calendars. */
export async function designOptions(tx: UserTx, subAccountId: string, portalId: string = subAccountId) {
  const [groups, courseRows, productRows, calendarRows] = await Promise.all([
    tx
      .select({ id: communities.id, name: communities.name, kind: communities.kind })
      .from(communities)
      .where(and(eq(communities.subAccountId, subAccountId), eq(communities.portalId, portalId)))
      .orderBy(asc(communities.position), asc(communities.createdAt)),
    tx
      .select({ id: courses.id, title: courses.title })
      .from(courses)
      .where(and(eq(courses.subAccountId, subAccountId), eq(courses.portalId, portalId)))
      .orderBy(asc(courses.title)),
    tx
      .select({ id: products.id, name: products.name, tier: productTierAccess.tierId })
      .from(products)
      .leftJoin(productTierAccess, eq(productTierAccess.productId, products.id))
      .where(and(eq(products.subAccountId, subAccountId), eq(products.status, "active")))
      .orderBy(asc(products.name)),
    tx
      .select({ id: calendars.id, name: calendars.name })
      .from(calendars)
      .where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.status, "active")))
      .orderBy(asc(calendars.name)),
  ]);
  return {
    communities: groups.map((g) => ({ id: g.id, name: g.name, kind: g.kind as "general" | "group" })),
    courses: courseRows,
    products: productRows.map((p) => ({ id: p.id, name: p.name, tier_id: p.tier ?? null })),
    calendars: calendarRows,
  };
}

/** A channel's recent posts, for picking the pinned one. */
export async function channelPosts(tx: UserTx, subAccountId: string, channelId: string, limit = 20) {
  const rows = await tx
    .select({ id: communityPosts.id, title: communityPosts.title, body: communityPosts.body, createdAt: communityPosts.createdAt })
    .from(communityPosts)
    .where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.channelId, channelId)))
    .orderBy(desc(communityPosts.createdAt))
    .limit(limit);
  return rows.map((r) => ({ id: r.id, label: (r.title?.trim() || r.body.replace(/\s+/g, " ").slice(0, 60)) || "Post" }));
}

/** The contact with this email in the account (as the user, RLS), for "Change tier" by email. */
export async function contactIdByEmail(tx: UserTx, subAccountId: string, email: string) {
  const [c] = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), sql`lower(${contacts.email}) = ${email.trim().toLowerCase()}`))
    .limit(1);
  return c?.id ?? null;
}
