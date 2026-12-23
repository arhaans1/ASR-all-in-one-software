import {
  channelPosts,
  currentChannels,
  currentTiers,
  designOptions,
  getCommunityDraft,
  getPortalSettings,
  getUpgradePage,
  groupVisibilities,
  portalLook,
  portalShellState,
  portalThemeState,
  setPortalScope,
} from "@asr/core";
import { effectiveTheme } from "@asr/core/portal-theme";
import { getDatabase, withService } from "@asr/db";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, CardBody, CardHeader, Field, Label, Select } from "@/components/ui";
import { asUser } from "@/lib/session";
import { requireLearning } from "../access";
import {
  changeMemberTierAction,
  deleteUpgradePageAction,
  discardDraftAction,
  publishDraftAction,
  saveChannelsAction,
  saveGroupVisibilityAction,
  saveMenuStyleAction,
  saveMenuTabsAction,
  savePromoAction,
  saveSidebarLinksAction,
  saveThemeDraftAction,
  saveTiersAction,
  saveUpgradePageAction,
  setProductTierAction,
} from "./actions";
import { BadgePreview, ChannelsEditor, MenuTabsEditor, PromoEditor, SidebarLinksEditor, ThemeEditor, TiersEditor, UpgradePageEditor, type UpgradeEdit } from "./editors";

export const metadata = { title: "Design · Courses & Community" };

const SECTIONS = [
  { id: "theme", label: "Theme" },
  { id: "menu", label: "Menu tabs" },
  { id: "sidebar", label: "Sidebar" },
  { id: "tiers", label: "Tiers" },
  { id: "channels", label: "Channels" },
  { id: "groups", label: "Locked groups" },
  { id: "upgrade", label: "Upgrade pages" },
];

/**
 * The Design tab (docs/COMMUNITY.md "Design and drafts"): the portal's theme, menu tabs, sidebar links and promo card,
 * tiers, channels, locked groups and Upgrade pages. Every change here is a draft: members see the portal as it is until
 * someone publishes (here, or an admin through their AI tool with publish_community_draft). Account admins.
 */
export default async function DesignPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ community?: string; upgrade?: string }> }) {
  const { subAccountId: sub } = await params;
  const ctx = await requireLearning(sub);
  if (!ctx.manager) notFound();
  const portalId = ctx.portal.id;
  const sp = await searchParams;
  const data = await asUser(async (tx) => {
    const [draft, themeState, settings, shell, tiers, options, visibility] = await Promise.all([
      getCommunityDraft(tx, sub, portalId),
      portalThemeState(tx, sub, portalId),
      getPortalSettings(tx, sub, portalId),
      portalShellState(tx, sub, portalId),
      currentTiers(tx, sub, portalId),
      designOptions(tx, sub, portalId),
      groupVisibilities(tx, sub, portalId),
    ]);
    const community = options.communities.find((c) => c.id === sp.community) ?? options.communities.find((c) => c.kind === "general") ?? options.communities[0] ?? null;
    const channels = community ? await currentChannels(tx, sub, portalId, community.id) : null;
    const posts: Record<string, { id: string; label: string }[]> = {};
    for (const ch of channels?.channels ?? []) posts[ch.id] = await channelPosts(tx, sub, ch.id);
    const upgradeId = sp.upgrade === "default" ? null : (options.communities.find((c) => c.id === sp.upgrade && c.kind === "group")?.id ?? undefined);
    const upgrade = upgradeId !== undefined ? await getUpgradePage(tx, sub, portalId, upgradeId) : undefined;
    return { draft, themeState, settings, shell, tiers, options, visibility, community, channels, posts, upgradeId, upgrade };
  });
  // Without a theme of its own the portal is drawn from Branding, then the brand kit and the agency: read only, as on the
  // Branding tab, after the checks above, so the editor starts from the colours members really see.
  const look = await withService(getDatabase(), async (tx) => {
    await setPortalScope(tx, portalId);
    return portalLook(tx, sub);
  }).catch(() => null);
  const theme = effectiveTheme(data.themeState.draft ?? data.themeState.live, look ?? data.settings);
  const groups = data.options.communities.filter((c) => c.kind === "group");
  const tierList = data.tiers.tiers.map((t) => ({ id: t.id, name: t.name }));
  const href = (q: Record<string, string>) => `/s/${sub}/learning/design?${new URLSearchParams(q).toString()}`;
  const upgradeGroup = data.upgradeId === undefined ? null : data.upgradeId === null ? { id: "default", name: "Default page" } : groups.find((g) => g.id === data.upgradeId)!;

  return (
    <div className="grid gap-6">
      <DraftBar sub={sub} changes={data.draft.changes} />
      <nav aria-label="Design sections" className="flex flex-wrap gap-2 text-sm">
        {SECTIONS.map((s) => (
          <a key={s.id} href={`#${s.id}`} className="rounded-full border border-line px-3 py-1 text-ink hover:bg-black/5">
            {s.label}
          </a>
        ))}
      </nav>

      <Card id="theme">
        <CardHeader title="Theme" description="One custom theme for the whole portal: no light or dark switch. Start from a preset, then change any colour, and style the left and top menus. The preview shows the draft." />
        <CardBody>
          <ThemeEditor action={saveThemeDraftAction.bind(null, sub)} menusAction={saveMenuStyleAction.bind(null, sub)} initial={theme} />
        </CardBody>
      </Card>

      <Card id="menu">
        <CardHeader title="Menu tabs" description="Extra tabs next to Feed, Courses, Events and Leaderboard. Two show in the top bar; the rest go under More." />
        <CardBody>
          <MenuTabsEditor action={saveMenuTabsAction.bind(null, sub)} initial={data.shell.current.menuTabs} />
        </CardBody>
      </Card>

      <Card id="sidebar">
        <CardHeader title="Sidebar" description="Links under the groups, and a promo card at the bottom of the sidebar." />
        <CardBody className="grid gap-6">
          <div>
            <p className="mb-2 text-sm font-medium text-ink">Links</p>
            <SidebarLinksEditor action={saveSidebarLinksAction.bind(null, sub)} initial={data.shell.current.links} />
          </div>
          <div>
            <p className="mb-2 text-sm font-medium text-ink">Promo card</p>
            <PromoEditor action={savePromoAction.bind(null, sub)} initial={data.shell.current.promo} />
          </div>
        </CardBody>
      </Card>

      <Card id="tiers">
        <CardHeader title="Tiers" description="Ordered levels of membership. A higher tier includes everything the lower ones give. Members on a tier get its groups and courses; a downgrade or partial refund takes away what only the higher tier gave." />
        <CardBody className="grid gap-6">
          <TiersEditor
            action={saveTiersAction.bind(null, sub)}
            initial={data.tiers.tiers.map((t) => ({ id: t.id, name: t.name, badge_label: t.badge_label, badge_color: t.badge_color, badge_icon: t.badge_icon, badge_image_url: t.badge_image_url, description: t.description, group_ids: t.group_ids, course_ids: t.course_ids }))}
            groups={groups}
            courses={data.options.courses}
          />
          {data.tiers.live.length ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <div data-product-tiers>
                <p className="text-sm font-medium text-ink">Products that give a tier</p>
                <p className="text-sm text-muted">Applies at once: the next buyers get the tier.</p>
                <ul className="mt-2 grid gap-2">
                  {data.options.products.map((p) => (
                    <li key={p.id}>
                      <ActionForm action={setProductTierAction.bind(null, sub, p.id)} className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-sm text-ink">{p.name}</span>
                        <Select name="tier_id" defaultValue={p.tier_id ?? ""} aria-label={`Tier for ${p.name}`} className="w-40">
                          <option value="">No tier</option>
                          {data.tiers.live.map((t) => (
                            <option key={t.id} value={t.id}>{t.name}</option>
                          ))}
                        </Select>
                        <SubmitButton size="sm" variant="secondary">Save</SubmitButton>
                      </ActionForm>
                    </li>
                  ))}
                  {!data.options.products.length ? <li className="text-sm text-muted">No products on sale yet.</li> : null}
                </ul>
              </div>
              <div data-change-tier>
                <p className="text-sm font-medium text-ink">Change a member&apos;s tier</p>
                <p className="text-sm text-muted">Applies at once and tells you what they gained or lost.</p>
                <ActionForm action={changeMemberTierAction.bind(null, sub)} className="mt-2 grid gap-2">
                  <Field label="Member's email" name="email" type="email" required />
                  <div>
                    <Label htmlFor="change-tier">Tier</Label>
                    <Select id="change-tier" name="tier_id" defaultValue="">
                      <option value="">No tier</option>
                      {data.tiers.live.map((t) => (
                        <option key={t.id} value={t.id}>{t.name}</option>
                      ))}
                    </Select>
                  </div>
                  <div className="flex justify-end">
                    <SubmitButton>Change tier</SubmitButton>
                  </div>
                </ActionForm>
                <ul className="mt-3 flex flex-wrap gap-2">
                  {data.tiers.live.map((t) => (
                    <li key={t.id} className="flex items-center gap-1.5 text-sm text-muted">
                      <BadgePreview t={t} /> {t.members} {t.members === 1 ? "member" : "members"}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted">Publish your tiers to link products and change members&apos; tiers.</p>
          )}
        </CardBody>
      </Card>

      <Card id="channels">
        <CardHeader title="Channels" description="Each community's channels: name, icon, description, who can post, read-only and a pinned post. Drag to reorder." />
        <CardBody>
          <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Community">
            {data.options.communities.map((c) => (
              <Link
                key={c.id}
                href={`${href({ community: c.id })}#channels`}
                role="tab"
                aria-selected={c.id === data.community?.id}
                className={`rounded-full px-3 py-1 text-sm ${c.id === data.community?.id ? "bg-[var(--brand)] text-white" : "border border-line text-ink hover:bg-black/5"}`}
              >
                {c.kind === "general" ? `${c.name} (main)` : c.name}
              </Link>
            ))}
          </div>
          {data.community && data.channels ? (
            <ChannelsEditor
              key={data.community.id}
              action={saveChannelsAction.bind(null, sub, data.community.id)}
              initial={data.channels.channels.map((c) => ({ id: c.id, name: c.name, emoji: c.emoji, icon: c.icon, description: c.description, posting_rule: c.posting_rule, post_tier_ids: c.post_tier_ids, read_only: c.read_only, read_only_note: c.read_only_note, pinned_post_id: c.pinned_post_id }))}
              tiers={tierList}
              posts={data.posts}
            />
          ) : (
            <p className="text-sm text-muted">No communities yet.</p>
          )}
        </CardBody>
      </Card>

      <Card id="groups">
        <CardHeader title="Locked groups" description="For members without access: show the group with a lock (it opens its Upgrade page, never its posts) or hide it completely." />
        <CardBody>
          <ul className="grid gap-2">
            {data.visibility.map((g) => (
              <li key={g.id}>
                <ActionForm action={saveGroupVisibilityAction.bind(null, sub, g.id)} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm text-ink">
                    {g.name} {g.draft ? <span className="ml-1 rounded-full bg-amber-400 px-1.5 text-[10px] font-semibold text-black">Draft</span> : null}
                  </span>
                  <Select name="locked_visibility" defaultValue={g.locked_visibility} aria-label={`${g.name} when locked`} className="w-56">
                    <option value="show">Show with a lock</option>
                    <option value="hide">Hide from members without access</option>
                  </Select>
                  <SubmitButton size="sm" variant="secondary">Save</SubmitButton>
                  <Link href={`${href({ upgrade: g.id })}#upgrade`} className="text-sm font-medium text-[var(--brand)] hover:underline">Upgrade page</Link>
                </ActionForm>
              </li>
            ))}
            {!data.visibility.length ? <li className="text-sm text-muted">No groups yet.</li> : null}
          </ul>
        </CardBody>
      </Card>

      <Card id="upgrade">
        <CardHeader title="Upgrade pages" description="What members see when they open a locked group: a headline, what's inside, a video, member stories and one button (checkout, booking or WhatsApp). Groups without their own page use the default, or one made from the group." />
        <CardBody>
          <div className="mb-4 flex flex-wrap gap-2">
            {[{ id: "default", name: "Default page" }, ...groups].map((g) => (
              <Link key={g.id} href={`${href({ upgrade: g.id })}#upgrade`} className={`rounded-full px-3 py-1 text-sm ${upgradeGroup?.id === g.id ? "bg-[var(--brand)] text-white" : "border border-line text-ink hover:bg-black/5"}`}>
                {g.name}
              </Link>
            ))}
          </div>
          {upgradeGroup && data.upgrade !== undefined ? (
            <div className="grid gap-4">
              {data.upgrade?.deleted ? <p className="text-sm text-amber-700">Deleting this page is waiting to be published.</p> : null}
              <UpgradePageEditor
                key={upgradeGroup.id}
                action={saveUpgradePageAction.bind(null, sub, data.upgradeId ?? null)}
                initial={(data.upgrade?.content as UpgradeEdit | null) ?? starter(upgradeGroup.name, data.options.products[0]?.id)}
                html={data.upgrade?.html ?? ""}
                css={data.upgrade?.css ?? ""}
                products={data.options.products}
                calendars={data.options.calendars}
              />
              {data.upgrade && !data.upgrade.deleted ? (
                <ActionForm action={deleteUpgradePageAction.bind(null, sub, data.upgradeId ?? null)} className="flex justify-end">
                  <SubmitButton variant="secondary" size="sm" confirm="Delete this Upgrade page? Members then see the default page (after you publish).">Delete this page (draft)</SubmitButton>
                </ActionForm>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted">Pick the default page or a group to edit its Upgrade page.</p>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

function starter(name: string, productId?: string): UpgradeEdit {
  return {
    hero: { eyebrow: "Members only", title: name === "Default page" ? "Unlock this group" : `Join ${name}` },
    inside: [],
    stories: [],
    cta: productId ? { label: "Unlock now", type: "checkout", product_id: productId } : { label: "Ask on WhatsApp", type: "whatsapp", whatsapp_number: "" },
  };
}

/**
 * "Draft — unpublished changes": what's waiting, with Publish and Discard for each change or all of them. Members see
 * none of it until it's published.
 */
function DraftBar({ sub, changes }: { sub: string; changes: { key: string; what: string }[] }) {
  if (!changes.length) {
    return (
      <p data-testid="community-draft-none" className="rounded-xl border border-line bg-surface px-4 py-3 text-sm text-muted">
        Everything here is live. Changes you save are kept as a draft until you publish them.
      </p>
    );
  }
  return (
    <section data-testid="community-draft" aria-label="Unpublished changes" className="rounded-xl border border-amber-300 bg-amber-50 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span data-testid="community-draft-badge" className="rounded-full bg-amber-400 px-2.5 py-0.5 text-xs font-semibold text-black shadow-sm">
          Draft — unpublished changes
        </span>
        <span className="text-sm text-ink">Members still see the published portal.</span>
        <div className="ml-auto flex gap-2">
          <ActionForm action={discardDraftAction.bind(null, sub, null)}>
            <SubmitButton variant="secondary" size="sm" confirm="Discard every unpublished change?">Discard all</SubmitButton>
          </ActionForm>
          <ActionForm action={publishDraftAction.bind(null, sub, null)}>
            <SubmitButton size="sm">
              <span data-testid="publish-all">Publish all</span>
            </SubmitButton>
          </ActionForm>
        </div>
      </div>
      <ul className="mt-3 grid gap-1.5">
        {changes.map((c) => (
          <li key={c.key} data-draft-change={c.key} className="flex flex-wrap items-center gap-2 text-sm text-ink">
            <span className="min-w-0 flex-1">{c.what}</span>
            <ActionForm action={discardDraftAction.bind(null, sub, c.key)}>
              <SubmitButton variant="ghost" size="sm">Discard</SubmitButton>
            </ActionForm>
            <ActionForm action={publishDraftAction.bind(null, sub, c.key)}>
              <SubmitButton variant="secondary" size="sm">Publish</SubmitButton>
            </ActionForm>
          </li>
        ))}
      </ul>
    </section>
  );
}
