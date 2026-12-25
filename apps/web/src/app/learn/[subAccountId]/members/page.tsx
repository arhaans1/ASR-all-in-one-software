import { MEMBER_PAGE_SIZE, directoryFilter, directorySort, portalWords, studentMemberDirectory, studentTierBadges, type DirectoryFilter, type TierBadge as TierBadgeData } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { Search, Users, Wifi } from "lucide-react";
import { businessAddressFor, levelLooksFor, requirePortal } from "../_ui/load";
import { CommunityAboutCard } from "../_ui/community-about-card";
import { MemberRowAction } from "../_ui/member-actions";
import { adminWords, MemberAvatar, MemberMeta, RolePill } from "../_ui/member-card";
import { ScrollRow } from "../_ui/scroll-row";
import { PortalShell } from "../_ui/shell";
import { TierBadge } from "../_ui/tier-badge";
import { MemberLevel } from "../_ui/level-badge";
import { NameBadges } from "../_ui/member-badges";
import { nameBadgesFor } from "../_ui/name-badges";
import { EmptyState, PortalCanvas } from "../_ui/ui";
import { MemberSearch } from "./search";
import { MemberSort } from "./sort";
import { chatSettingsHref, portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Members", robots: { index: false } };

const NUM = new Intl.NumberFormat("en-IN");

type Search = { q?: string; f?: string; sort?: string; page?: string };

/**
 * Members tab (docs/COMMUNITY.md "Members tab"), like Skool's: chips for everyone, the admins and who's online, search and
 * sort, one column of member rows in a white box (photo with level, full name, role, @handle, headline and bio, then
 * last active, joined date and location, Chat at the top right; the photo and name open the profile), and the
 * community's About card on the right on wide screens.
 */
export default async function Members({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<Search> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const portal = await requirePortal(sub, "/members");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 60) : "";
  const filter = directoryFilter(sp.f);
  const sort = directorySort(sp.sort);
  const page = Math.min(Math.max(Number.parseInt(sp.page ?? "1", 10) || 1, 1), 1000);
  const { levels: looks } = await levelLooksFor(sub);
  const [dir, tiers] = await portalTx(async (tx) => {
    const d = await studentMemberDirectory(tx, sub, portal.contactId, { q, filter, sort, limit: MEMBER_PAGE_SIZE, offset: (page - 1) * MEMBER_PAGE_SIZE });
    const t = d?.members.length
      ? await studentTierBadges(tx, sub, d.members.map((m) => m.contact_id)).catch(() => ({}) as Record<string, TierBadgeData>)
      : ({} as Record<string, TierBadgeData>);
    return [d, t] as const;
  });
  // The team earns no badges; owners and admins show their role instead.
  const earned = nameBadgesFor(sub, (dir?.members ?? []).filter((m) => !m.team && m.role !== "owner" && m.role !== "admin").map((m) => m.contact_id));
  // Member chat is on: Chat opens a conversation; off, the button says so (not on your own card).
  const chatOn = portal.home.unread_chats != null;
  const settingsHref = chatOn ? null : await chatSettingsHref(sub, portal, base);
  const words = portalWords(portal.home.branding);
  const admins = adminWords(portal.home.branding, words.TeamBadge);
  const counts = dir?.counts ?? { members: 0, admins: 0, team: 0, online: 0 };
  const address = await businessAddressFor(sub);
  const total = dir?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / MEMBER_PAGE_SIZE));
  const color = portal.color;
  const href = (o: { f?: DirectoryFilter; page?: number; q?: string }) => {
    const u = new URLSearchParams();
    const text = o.q ?? q;
    if (text) u.set("q", text);
    const f = o.f ?? filter;
    if (f !== "all") u.set("f", f);
    if (sort !== "recent") u.set("sort", sort);
    if (o.page && o.page > 1) u.set("page", String(o.page));
    const s = u.toString();
    return `${base}/members${s ? `?${s}` : ""}`;
  };
  const chips: { f: DirectoryFilter; label: string; n: number }[] = [
    { f: "all", label: words.Members, n: counts.members },
    { f: "admins", label: admins.Admins, n: counts.admins ?? counts.team },
    { f: "online", label: "Online", n: counts.online },
  ];
  const general = portal.space.general?.access ? dir?.community : null;
  const pill = "inline-flex h-11 items-center rounded-xl bg-white px-4 font-semibold ring-1 ring-black/10 hover:bg-black/[0.03]";

  return (
    <PortalShell sub={sub} tab="members" home={portal.home} wide>
      {/* Like Skool: one column of member rows (about 60% of the page) with the About card on the right. */}
      <PortalCanvas width="max-w-[1140px]" data-members-page="" className="grid gap-4 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_250px] xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-3">
          {/* While searching, the count is how many match. */}
          <h1 className="sr-only" data-testid="members-heading">
            {words.Members} ({NUM.format(q ? total : counts.members)})
          </h1>
          <ScrollRow label={`${words.Members} filters`} what="filters" outerClassName="-mx-3 sm:mx-0" className="flex gap-2 overflow-x-auto px-3 py-0.5 [scrollbar-width:none] sm:px-0.5">
            {chips.map((c) => {
              const active = filter === c.f;
              return (
                <Link
                  key={c.f}
                  href={href({ f: c.f })}
                  scroll={false}
                  data-chip={c.f}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-semibold whitespace-nowrap transition-colors ${active ? "text-white shadow-sm" : "bg-white text-[var(--text-soft)] ring-1 ring-black/10 hover:bg-black/[0.03]"}`}
                  style={active ? { backgroundColor: color } : undefined}
                >
                  {c.f === "online" ? <span className={`size-2 rounded-full ${active ? "bg-current" : "bg-emerald-500"}`} aria-hidden="true" /> : null}
                  {c.label}
                  <span className={`tabular-nums ${active ? "" : "text-[var(--muted)]"}`}>{NUM.format(c.n)}</span>
                </Link>
              );
            })}
          </ScrollRow>
          <div className="flex gap-2">
            <MemberSearch value={q} placeholder={`Search ${words.members}`} />
            <MemberSort value={sort} />
          </div>

          {!dir || !dir.members.length ? (
            <EmptyState
              icon={q ? Search : filter === "online" ? Wifi : Users}
              testId="members-empty"
              title={
                q
                  ? `No one matches “${q}”`
                  : filter === "online"
                    ? "No one is online right now"
                    : filter === "admins"
                      ? `No ${admins.Admins.toLowerCase()} here yet`
                      : `No ${words.members} yet`
              }
              color={color}
              action={
                q || filter !== "all" ? (
                  <Link href={q ? href({ q: "" }) : `${base}/members`} className={pill}>
                    {q ? "Clear search" : `See all ${words.members}`}
                  </Link>
                ) : null
              }
            >
              {q ? "Check the spelling, or search for part of a name, @handle or place." : filter === "online" ? "People show here while they have the portal open." : null}
            </EmptyState>
          ) : (
            <ul
              data-members-list
              className="divide-y divide-black/[0.07] rounded-xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]"
              aria-label={words.Members}
            >
              {dir.members.map((m) => (
                <li
                  key={m.contact_id}
                  data-member={m.contact_id}
                  data-team={m.team ? "true" : undefined}
                  className="relative flex min-w-0 gap-3 p-4 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-black/[0.015] sm:gap-4 sm:px-5"
                >
                  {/* The photo and the name open their profile; the name's link covers the whole row. */}
                  <Link href={`${base}/members/${m.contact_id}`} aria-label={`View ${m.name}'s profile`} data-view-profile className="relative z-10 h-fit shrink-0 rounded-full">
                    <MemberAvatar m={m} color={color} />
                  </Link>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <Link href={`${base}/members/${m.contact_id}`} data-member-name className="max-w-full truncate text-base leading-6 font-bold after:absolute after:inset-0 hover:underline">
                            {m.name}
                          </Link>
                          <RolePill role={m.role} color={color} teamLabel={admins.Admin} />
                          {m.team || m.role === "owner" || m.role === "admin" ? null : <MemberLevel level={m.level} looks={looks} />}
                          {/* Above the name's link (which covers the row), so each badge's name shows on hover. */}
                          <NameBadges all={earned} id={m.contact_id} className="relative z-10" />
                          <TierBadge badge={tiers[m.contact_id]} />
                          {m.me ? <span className="shrink-0 text-[13px] text-[var(--muted)]">(you)</span> : null}
                        </p>
                        <p className="truncate text-[13px] leading-5 text-[var(--muted)]">@{m.handle}</p>
                      </div>
                      <span className="relative z-10">
                        <MemberRowAction base={base} id={m.contact_id} name={m.name} me={m.me} chatOn={chatOn} settingsHref={settingsHref} />
                      </span>
                    </div>
                    {m.headline ? (
                      <p data-headline className="mt-1.5 truncate text-sm font-medium text-[var(--text-soft)]" title={m.headline}>
                        {m.headline}
                      </p>
                    ) : null}
                    {m.bio ? (
                      <p data-bio className={`${m.headline ? "mt-0.5" : "mt-1.5"} line-clamp-2 text-sm text-[var(--text-soft)] sm:line-clamp-1`} title={m.bio}>
                        {m.bio}
                      </p>
                    ) : null}
                    <MemberMeta m={m} stacked />
                  </div>
                </li>
              ))}
            </ul>
          )}

          {pages > 1 ? (
            <nav className="flex items-center justify-between gap-3 pt-1 text-sm" aria-label="Pages">
              <span className="text-[var(--muted)] tabular-nums">
                {NUM.format((page - 1) * MEMBER_PAGE_SIZE + 1)}–{NUM.format(Math.min(page * MEMBER_PAGE_SIZE, total))} of {NUM.format(total)}
              </span>
              <span className="flex gap-2">
                {page > 1 ? (
                  <Link href={href({ page: page - 1 })} className={pill}>
                    Previous
                  </Link>
                ) : null}
                {page < pages ? (
                  <Link href={href({ page: page + 1 })} className={pill}>
                    Next
                  </Link>
                ) : null}
              </span>
            </nav>
          ) : null}
        </div>
        {general ? (
          // Beside the list from lg up (sticky); below it on phones and tablets.
          <aside>
            <div className="lg:sticky lg:top-28">
              <CommunityAboutCard
                community={general}
                color={color}
                heading="h2"
                title={portal.home.business_name}
                address={address}
                stats={[
                  { n: counts.members, label: counts.members === 1 ? words.Member : words.Members, testId: "about-members" },
                  { n: counts.online, label: "Online", testId: "about-online" },
                  { n: counts.admins ?? counts.team, label: (counts.admins ?? counts.team) === 1 ? admins.Admin : admins.Admins, testId: "about-admins" },
                ]}
              />
            </div>
          </aside>
        ) : null}
      </PortalCanvas>
    </PortalShell>
  );
}
