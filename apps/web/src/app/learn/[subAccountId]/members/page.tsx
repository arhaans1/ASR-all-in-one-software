import { MEMBER_PAGE_SIZE, directoryFilter, directorySort, portalWords, studentMemberDirectory, type DirectoryFilter } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { MessageCircle, Search, Users, Wifi } from "lucide-react";
import { requirePortal } from "../_ui/load";
import { CommunityAboutCard } from "../_ui/community-about-card";
import { MemberAvatar, MemberMeta, RolePill } from "../_ui/member-card";
import { ScrollRow } from "../_ui/scroll-row";
import { PortalShell } from "../_ui/shell";
import { EmptyState } from "../_ui/ui";
import { MemberSort } from "./sort";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Members", robots: { index: false } };

const NUM = new Intl.NumberFormat("en-IN");

type Search = { q?: string; f?: string; sort?: string; page?: string };

/**
 * Members tab (docs/COMMUNITY.md "Members tab"), like Skool and GoKollab: chips for everyone, the team and who's online,
 * search and sort, a card per person (role, @handle, bio, when they were last active, joined date, location, Chat), their
 * profile a tap away, and the community's About card on the right on wide screens.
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
  const dir = await portalTx((tx) =>
    studentMemberDirectory(tx, sub, portal.contactId, { q, filter, sort, limit: MEMBER_PAGE_SIZE, offset: (page - 1) * MEMBER_PAGE_SIZE }),
  );
  // Member chat is on: each card gets a Chat button (not your own).
  const chatOn = portal.home.unread_chats != null;
  const words = portalWords(portal.home.branding);
  const teamWord = portal.home.branding?.teamAlias?.trim() || "Team";
  const counts = dir?.counts ?? { members: 0, team: 0, online: 0 };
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
    { f: "team", label: teamWord, n: counts.team },
    { f: "online", label: "Online", n: counts.online },
  ];
  const general = portal.space.general?.access ? dir?.community : null;
  const pill = "inline-flex h-11 items-center rounded-xl bg-white px-4 font-semibold ring-1 ring-black/10 hover:bg-black/[0.03]";

  return (
    <PortalShell sub={sub} tab="members" home={portal.home}>
      <div className="mx-auto grid max-w-5xl gap-4 px-4 pt-4 pb-6 sm:gap-6 sm:px-6 sm:pt-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-3">
          <h1 className="sr-only">
            {words.Members} ({counts.members})
          </h1>
          <ScrollRow label={`${words.Members} filters`} what="filters" outerClassName="-mx-4 sm:mx-0" className="flex gap-2 overflow-x-auto px-4 py-0.5 [scrollbar-width:none] sm:px-0.5">
            {chips.map((c) => {
              const active = filter === c.f;
              return (
                <Link
                  key={c.f}
                  href={href({ f: c.f })}
                  scroll={false}
                  data-chip={c.f}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-semibold whitespace-nowrap transition-colors ${active ? "text-white shadow-sm" : "bg-white text-black/70 ring-1 ring-black/10 hover:bg-black/[0.03]"}`}
                  style={active ? { backgroundColor: color } : undefined}
                >
                  {c.f === "online" ? <span className={`size-2 rounded-full ${active ? "bg-white" : "bg-emerald-500"}`} aria-hidden="true" /> : null}
                  {c.label}
                  <span className={`tabular-nums ${active ? "text-white/80" : "text-black/45"}`}>{NUM.format(c.n)}</span>
                </Link>
              );
            })}
          </ScrollRow>
          <div className="flex gap-2">
            <form className="relative min-w-0 flex-1" role="search" action={`${base}/members`}>
              {filter !== "all" ? <input type="hidden" name="f" value={filter} /> : null}
              {sort !== "recent" ? <input type="hidden" name="sort" value={sort} /> : null}
              <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-black/40" aria-hidden="true" />
              <input
                name="q"
                type="search"
                defaultValue={q}
                placeholder={`Search ${words.members}`}
                aria-label={`Search ${words.members}`}
                className="h-11 w-full rounded-xl bg-white pr-3 pl-10 text-base ring-1 ring-black/10 outline-none focus:ring-black/30 sm:text-sm"
              />
            </form>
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
                    : filter === "team"
                      ? `No ${teamWord.toLowerCase()} here yet`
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
            <ul className="space-y-2.5" aria-label={words.Members}>
              {dir.members.map((m) => (
                <li
                  key={m.contact_id}
                  data-member={m.contact_id}
                  data-team={m.team ? "true" : undefined}
                  className="relative flex gap-3 rounded-xl bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] transition-shadow hover:ring-black/15"
                >
                  <MemberAvatar m={m} color={color} />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-start gap-2">
                      <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        {/* The name opens their profile; the whole card is its tap target. */}
                        <Link href={`${base}/members/${m.contact_id}`} className="max-w-full truncate text-[15px] leading-5 font-bold after:absolute after:inset-0 after:rounded-xl hover:underline">
                          {m.name}
                        </Link>
                        <RolePill role={m.role} color={color} teamLabel={words.TeamBadge} />
                        {m.me ? <span className="shrink-0 text-xs text-black/45">(you)</span> : null}
                        <span className="min-w-0 truncate text-[13px] leading-5 text-black/50 max-sm:flex-1 sm:w-full">@{m.handle}</span>
                      </p>
                      {chatOn && !m.me ? (
                        <Link
                          href={`${base}/chats/${m.contact_id}`}
                          aria-label={`Chat with ${m.name}`}
                          data-chat-button
                          className="relative z-10 -my-1.5 inline-flex size-11 shrink-0 items-center justify-center gap-1.5 rounded-full bg-black/[0.05] text-sm font-semibold text-black/75 ring-1 ring-black/15 hover:bg-black/[0.09] sm:my-0 sm:h-9 sm:w-auto sm:rounded-lg sm:px-3"
                        >
                          <MessageCircle className="size-[18px] sm:size-4" aria-hidden="true" />
                          <span className="max-sm:sr-only">Chat</span>
                        </Link>
                      ) : null}
                    </div>
                    {m.bio ? <p className="mt-1.5 line-clamp-2 text-sm whitespace-pre-line text-black/75">{m.bio}</p> : null}
                    <MemberMeta m={m} />
                  </div>
                </li>
              ))}
            </ul>
          )}

          {pages > 1 ? (
            <nav className="flex items-center justify-between gap-3 pt-1 text-sm" aria-label="Pages">
              <span className="text-black/50 tabular-nums">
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
          <aside className="hidden lg:block">
            <div className="sticky top-28">
              <CommunityAboutCard
                community={general}
                color={color}
                heading="h2"
                stats={[
                  { n: counts.members, label: counts.members === 1 ? words.Member : words.Members, testId: "about-members" },
                  { n: counts.online, label: "Online", testId: "about-online" },
                  { n: counts.team, label: teamWord, testId: "about-team" },
                ]}
              />
            </div>
          </aside>
        ) : null}
      </div>
    </PortalShell>
  );
}
