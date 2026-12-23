import { contactIdByEmail, createAgency, createCommunity, createCourse, createSubAccount, enrollByEmail, ensureGeneralCommunity, portalLook, portalShell, setCommunityStatus, studentSpace, updateCourse } from "@asr/core";
import { brandKits, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";

// Community Phase 1's MCP tools against a real database, as real people (row-level security applies): structural
// writes become drafts (members see nothing), the reply names who approves, and publish makes them live.
vi.mock("server-only", () => ({}));
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const { communityStructureTools } = await import("../src/lib/mcp/tools-community-structure");

let t: TestDb;
let owner: string;
let helper: string;
let agencyId: string;
let subAccountId: string;
let generalId: string;
let inner: string;
let courseId: string;
let priya: string;

const as = <T,>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const server = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  helper = await t.createUser("helper@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clay Studio" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: helper, role: "user", modules: ["community"] });
  const scope = { agencyId, subAccountId, userId: owner };
  courseId = await as((tx) => createCourse(tx, scope, "Wheel basics"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Wheel basics", description: "", coverImageUrl: "", status: "published" }));
  await as((tx) => enrollByEmail(tx, scope, courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  priya = (await as((tx) => contactIdByEmail(tx, subAccountId, "priya@example.com")))!;
  generalId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
  inner = await as((tx) => createCommunity(tx, scope, "Inner circle"));
  await as((tx) => setCommunityStatus(tx, subAccountId, inner, "published"));
});
afterAll(async () => {
  await t?.cleanup();
});

function setup(userId: string, opts: { level?: string; agencyMember?: boolean; sub?: string } = {}) {
  const sub = opts.sub ?? subAccountId;
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId,
    origin: "https://crm.example.test",
    as: <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn),
    service: server,
    account: async () => ({ level: opts.level ?? "admin", modules: ["community", "courses"], features: {}, agencyMember: opts.agencyMember ?? true, scope: { agencyId, subAccountId: sub, userId } }),
  };
  communityStructureTools(tool, ctx as never);
  const call = (name: string, args: Record<string, unknown> = {}) => {
    const run = tools.get(name);
    if (!run) throw new Error(`no tool ${name}`);
    return run({ sub_account_id: sub, ...args }) as Promise<Record<string, unknown>>;
  };
  return Object.assign(call, { names: [...tools.keys()] });
}

describe("Community Phase 1 MCP tools", () => {
  it("has every tool the spec lists", () => {
    const names = setup(owner).names;
    for (const n of [
      "get_portal_theme",
      "set_portal_theme",
      "list_portal_theme_presets",
      "apply_portal_theme_preset",
      "check_portal_theme_contrast",
      "get_portal_menu_style",
      "set_portal_menu_style",
      "reset_portal_menu_style",
      "list_portal_menu_tabs",
      "set_portal_menu_tabs",
      "list_community_tiers",
      "create_community_tier",
      "update_community_tier",
      "reorder_community_tiers",
      "delete_community_tier",
      "set_tier_access",
      "set_product_tier",
      "get_member_tier",
      "set_member_tier",
      "list_tier_members",
      "list_community_channels",
      "create_community_channel",
      "update_community_channel",
      "reorder_community_channels",
      "set_group_locked_visibility",
      "get_upgrade_page",
      "set_upgrade_page",
      "list_upgrade_pages",
      "delete_upgrade_page",
      "list_sidebar_links",
      "set_sidebar_links",
      "get_sidebar_promo",
      "set_sidebar_promo",
      "get_community_draft",
      "publish_community_draft",
      "discard_community_draft",
    ])
      expect(names).toContain(n);
  });

  it("saves a theme as a draft, names the approver, refuses unreadable colours unless accepted, and publishes", async () => {
    const agency = setup(owner, { agencyMember: true });
    const client = setup(owner, { agencyMember: false });
    const preset = await agency("apply_portal_theme_preset", { preset: "warm-beige" });
    expect(preset.draft).toBe(true);
    expect(preset.next).toMatch(/after the agency approves/);
    expect((await client("get_community_draft")).approver).toBe("client admin");
    // Members still see the old look.
    expect((await server((tx) => portalLook(tx, subAccountId)))!.theme).toBeNull();

    await expect(agency("set_portal_theme", { theme: { preset: "custom", colors: { text: "#dddddd", bg: "#ffffff" } } })).rejects.toThrow(/hard to read/);
    await expect(agency("set_portal_theme", { theme: { colors: { nope: "#000000" } } })).rejects.toThrow(/unknown/i);
    await expect(agency("set_portal_theme", { theme: { colors: { primary: "red" } } })).rejects.toThrow(/#4f46e5/);
    const ok = await client("set_portal_theme", { theme: { preset: "soft-blush", colors: { primary: "#9d174d" } } });
    expect(ok.next).toMatch(/after the client admin approves/);
    const got = await agency("get_portal_theme");
    expect((got.effective as { colors: { primary: string } }).colors.primary).toBe("#9d174d");

    const contrast = await agency("check_portal_theme_contrast", { colors: { text: "#777777", bg: "#888888" } });
    expect(contrast.ok).toBe(false);

    // Someone who can't manage the account can't publish.
    await expect(setup(helper, { level: "user" })("publish_community_draft")).rejects.toThrow(/admins/);
    const pub = await agency("publish_community_draft", { keys: ["theme"] });
    expect(pub.published).toEqual(["theme"]);
    expect(((await server((tx) => portalLook(tx, subAccountId)))!.theme as { colors: { primary: string } }).colors.primary).toBe("#9d174d");
  });

  it("reads, changes, resets and publishes the menu styling, field by field, with contrast warnings", async () => {
    type Menus = { left: Record<string, unknown>; top: Record<string, unknown> };
    type Style = { set: Partial<Menus>; menus: Menus; contrast_warnings: string[] };
    const call = setup(owner);
    const read = async () => (await call("get_portal_menu_style")) as unknown as { live: Style; draft: Style | null; defaults: Menus; limits: { left: { size: { max: number } } } };

    const start = await read();
    expect(start).toMatchObject({ live: { set: {}, contrast_warnings: [] }, draft: null, limits: { left: { size: { max: 18 } } } });
    expect(start.live.menus).toEqual(start.defaults);

    const first = await call("set_portal_menu_style", { left: { size: 99, backgroundColor: "#FFFFFF", color: "#cccccc" } });
    expect(first).toMatchObject({ draft: true, set: { left: { size: 18, backgroundColor: "#ffffff", color: "#cccccc" } } });
    expect((first.adjusted as string[])[0]).toMatch(/left.size: 99 became 18/);
    expect((first.contrast_warnings as string[])[0]).toMatch(/Left menu: text on its background is 1\.\d+:1/);
    // Only what's passed changes, over several calls and tools; null puts a field back.
    await call("set_portal_menu_style", { left: { color: null }, top: { bold: false } });
    await call("set_portal_theme", { theme: { preset: "soft-blush", colors: { primary: "#9d174d" } } });
    await call("apply_portal_theme_preset", { preset: "warm-beige" });
    const now = await read();
    expect(now.draft).toMatchObject({ set: { left: { size: 18, backgroundColor: "#ffffff" }, top: { bold: false } }, contrast_warnings: [] });
    expect(now.live.set).toEqual({});

    await expect(call("set_portal_menu_style", {})).rejects.toThrow(/left and \/ or top/);
    await expect(call("set_portal_menu_style", { left: { color: "blue" } })).rejects.toThrow(/left.color must be a colour/);
    await expect(setup(helper, { level: "user" })("set_portal_menu_style", { left: { bold: true } })).rejects.toThrow(/admins/);

    await call("publish_community_draft", { keys: ["theme"] });
    expect(await read()).toMatchObject({ live: { set: { left: { size: 18 }, top: { bold: false } } }, draft: null });
    await call("reset_portal_menu_style", { menu: "left" });
    expect((await read()).draft!.set).toEqual({ top: { bold: false } });
    await call("reset_portal_menu_style");
    await call("publish_community_draft", { keys: ["theme"] });
    const end = await read();
    expect(end.live).toMatchObject({ set: {}, menus: end.defaults });
    expect((await call("get_portal_theme")).live).toMatchObject({ preset: "warm-beige" });
  });

  it("works the menus out from the brand kit's colours on a portal without its own", async () => {
    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "Loom Studio" }));
    await t.admin.insert(brandKits).values({ agencyId, subAccountId: other, colors: ["#0f766e"] }).onConflictDoUpdate({ target: brandKits.subAccountId, set: { colors: ["#0f766e"] } });
    const call = setup(owner, { sub: other });
    expect(((await call("get_portal_theme")).effective as { colors: { primary: string } }).colors.primary).toBe("#0f766e");
    const out = await call("set_portal_menu_style", { top: { size: 16 } });
    expect((out.menus as { left: { activeColor: string } }).left.activeColor).toBe("#0f766e");
    // A reset with nothing live leaves nothing to publish.
    expect(await call("reset_portal_menu_style")).toMatchObject({ draft: false, unpublished_changes: [], set: {} });
  });

  it("drafts tiers, channels, a hidden group, an Upgrade page, menu tabs and the sidebar; publishes them together", async () => {
    const call = setup(owner);
    const silver = await call("create_community_tier", { name: "Silver", badge_color: "#64748b" });
    const gold = await call("create_community_tier", { name: "Gold", group_ids: [inner], course_ids: [courseId] });
    await call("create_community_tier", { name: "Bronze", position: 1 });
    const listed = (await call("list_community_tiers")).tiers as { id: string; name: string; rank: number }[];
    expect(listed.map((x) => x.name)).toEqual(["Bronze", "Silver", "Gold"]);
    const bronze = listed[0]!.id;
    await call("reorder_community_tiers", { tier_ids: [bronze, gold.tier_id, silver.tier_id] });
    expect(((await call("list_community_tiers")).tiers as { name: string }[]).map((x) => x.name)).toEqual(["Bronze", "Gold", "Silver"]);
    await call("reorder_community_tiers", { tier_ids: [bronze, silver.tier_id, gold.tier_id] });
    await call("update_community_tier", { tier_id: silver.tier_id, badge_label: "Silver ✦" });
    await call("delete_community_tier", { tier_id: bronze });
    await call("set_tier_access", { tier_id: silver.tier_id, group_ids: [] });

    const ch = await call("create_community_channel", { community_id: generalId, name: "Announcements", icon: "megaphone", read_only: true, read_only_note: "Team news" });
    await call("update_community_channel", { community_id: generalId, channel_id: ch.channel_id, description: "News from the studio" });
    const channels = (await call("list_community_channels", { community_id: generalId })).channels as { id: string; name: string }[];
    await call("reorder_community_channels", { community_id: generalId, channel_ids: [...channels].reverse().map((c) => c.id) });

    await call("set_group_locked_visibility", { community_id: inner, locked_visibility: "hide" });
    await call("set_upgrade_page", {
      community_id: inner,
      content: { hero: { title: "Join the Inner circle" }, cta: { label: "Chat with us", type: "whatsapp", whatsapp_number: "919876543210" } },
      html: '<h2 onclick="x()">Hi</h2><script>alert(1)</script><form action="https://evil.example"><input></form>',
    });
    const page = (await call("get_upgrade_page", { community_id: inner })).page as { html: string; draft: boolean };
    expect(page.draft).toBe(true);
    expect(page.html).toContain("<h2>Hi</h2>");
    expect(page.html).not.toMatch(/script|onclick|form|input/);
    await expect(call("set_upgrade_page", { community_id: inner, content: { hero: { title: "x" }, cta: { label: "Buy", type: "checkout", product_id: "00000000-0000-4000-8000-000000000000" } } })).rejects.toThrow(/product/i);

    await call("set_portal_menu_tabs", { tabs: [{ label: "Shop", url: "https://example.com/shop", new_tab: true }] });
    await call("set_sidebar_links", { links: [{ label: "Website", url: "https://example.com" }] });
    await call("set_sidebar_promo", { promo: { title: "Kiln workshop", button_label: "Dates", button_url: "https://example.com/k" } });

    const draft = (await call("get_community_draft")).unpublished_changes as { key: string }[];
    expect(draft.map((d) => d.key).sort()).toEqual(["channels:" + generalId, "group:" + inner, "menu_tabs", "sidebar_links", "sidebar_promo", "tiers", "upgrade:" + inner].sort());
    // Nothing live yet.
    expect(await server((tx) => portalShell(tx, subAccountId))).toEqual({ menu_tabs: [], promo: null, links: [] });

    const pub = await call("publish_community_draft");
    expect((pub.remaining as unknown[]).length).toBe(0);
    expect((await server((tx) => portalShell(tx, subAccountId))).menu_tabs).toHaveLength(1);
    const tiers = (await call("list_community_tiers")).tiers as { name: string; rank: number; badge_label: string | null }[];
    expect(tiers.map((x) => [x.name, x.rank])).toEqual([["Silver", 1], ["Gold", 2]]);
    expect(tiers[0]!.badge_label).toBe("Silver ✦");

    // A member on Silver: the hidden Inner circle isn't listed for them; on Gold it is, with its course.
    await call("set_member_tier", { contact_id: priya, tier_id: silver.tier_id });
    const space = await server((tx) => studentSpace(tx, subAccountId, priya));
    expect(space!.groups.map((g) => g.id)).not.toContain(inner);
    const up = await call("set_member_tier", { contact_id: priya, tier_id: gold.tier_id });
    expect((up.gained as { groups: { name: string }[] }).groups.map((g) => g.name)).toContain("Inner circle");
    expect(((await call("get_member_tier", { contact_id: priya })).tier as { name: string }).name).toBe("Gold");
    expect((await call("list_tier_members", { tier_id: gold.tier_id })).members).toHaveLength(1);
    const down = await call("set_member_tier", { contact_id: priya, tier_id: null });
    expect((down.lost as { groups: { name: string }[] }).groups.map((g) => g.name)).toContain("Inner circle");
  });

  it("discards drafts without publishing", async () => {
    const call = setup(owner);
    await call("set_sidebar_promo", { promo: null });
    expect(((await call("get_community_draft")).unpublished_changes as unknown[]).length).toBe(1);
    expect((await call("discard_community_draft")).discarded).toEqual(["sidebar_promo"]);
    expect((await server((tx) => portalShell(tx, subAccountId))).promo).toMatchObject({ title: "Kiln workshop" });
  });
});
