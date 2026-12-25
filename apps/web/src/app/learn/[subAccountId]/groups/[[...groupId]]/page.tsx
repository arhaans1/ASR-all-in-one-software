import { communityFeedV2, feedFilters, feedView, markChannelRead, portalWords, studentGroupCourses, studentJoinInfo, studentUpgradePage } from "@asr/core";
import { Lock, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { Feed } from "../../_ui/feed";
import { CommunityBanner } from "../../_ui/community-banner";
import { JoinGroup } from "../../_ui/join";
import { requirePortal } from "../../_ui/load";
import { fromPrice } from "../../_ui/locked";
import { UpgradePage } from "../../_ui/upgrade-page";
import { requestOrigin } from "@/lib/actions";
import { PaidBanner, PortalShell } from "../../_ui/shell";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { ScrollRow } from "../../_ui/scroll-row";
import { EmptyState, PortalCanvas } from "../../_ui/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Groups", robots: { index: false } };

/**
 * A group (docs/COMMUNITY.md "Groups"): the sidebar lists every group (the drawer on phones). A group the member has
 * opens its discussion, a channel at /groups/<id>?c=<channel> or /groups/<id>/c/<channel>; a locked one shows its
 * Upgrade page, never its posts, channels or members. A hidden locked group isn't listed and its address is not found.
 */
export default async function Groups({ params, searchParams }: { params: Promise<{ subAccountId: string; groupId?: string[] }>; searchParams: Promise<{ ch?: string; c?: string; paid?: string; sort?: string; page?: string; tag?: string; type?: string; saved?: string }> }) {
  const { subAccountId: sub, groupId: path } = await params;
  const base = await portalBase(sub);
  // /groups, /groups/<id> or /groups/<id>/c/<channel>.
  if (path && !(path.length === 1 || (path.length === 3 && path[1] === "c"))) notFound();
  const sp = await searchParams;
  const portal = await requirePortal(sub, `/groups${path?.[0] ? `/${path[0]}` : ""}`);
  const { space, color, home } = portal;
  const words = portalWords(home.branding);
  const groups = space.groups;
  const selected = path?.[0] ? groups.find((g) => g.id === path[0]) : (groups.find((g) => g.access) ?? groups[0]);
  if (path?.[0] && !selected) notFound();
  const raw = path?.[2] ?? (typeof sp.c === "string" ? sp.c : typeof sp.ch === "string" ? sp.ch : null);
  const ch = raw && /^[0-9a-f-]{36}$/i.test(raw) ? raw : null;
  if (path?.[2] && !ch) notFound();
  const feed = selected?.access
    ? await portalTx(async (tx) => {
        const f = await communityFeedV2(tx, sub, portal.contactId, selected.id, ch, { ...feedView(sp.sort, sp.page), filters: feedFilters(sp) });
        if (f) for (const c of ch ? [ch] : f.channels.map((x) => x.id)) await markChannelRead(tx, sub, portal.contactId, c);
        return f;
      })
    : null;
  // A locked group without anything to buy may still be joinable (docs/COMMUNITY.md "Joining groups").
  // "Courses in this group" (docs/COURSES.md "Courses in a group"): what the group gives its members.
  const groupCourses = selected?.access ? await portalTx((tx) => studentGroupCourses(tx, sub, portal.contactId, selected.id)).catch(() => []) : [];
  const join = selected && !selected.access ? await portalTx((tx) => studentJoinInfo(tx, sub, portal.contactId, selected.id)) : null;
  // A locked group's Upgrade page (null: the group isn't there for this member).
  const upgrade = selected && !selected.access ? await portalTx((tx) => studentUpgradePage(tx, sub, portal.contactId, selected.id)) : null;
  if (selected && !selected.access && !upgrade) notFound();
  const href = (id: string) => `${base}/groups/${id}`;

  return (
    <PortalShell sub={sub} tab="groups" home={home} active={{ community: selected?.id ?? null, channel: ch }} rail={selected?.access ? true : false}>
      <PortalCanvas width="max-w-[760px]">
        <section className="min-w-0 space-y-5">
          <PaidBanner show={sp.paid === "1" && !!selected?.access} what="this group" />
          {selected ? (
            <>
              <CommunityBanner url={selected.cover_image_url} name={selected.name} />
              <div className="flex items-center gap-3">
                {selected.icon_url?.startsWith("https://") ? (
                  <span data-testid="group-icon" role="img" aria-label={`${selected.name} icon`} className="size-12 shrink-0 rounded-xl bg-cover bg-center shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]" style={{ backgroundImage: `url(${JSON.stringify(selected.icon_url)})` }} />
                ) : null}
                <div className="min-w-0">
                  <h1 className="text-2xl leading-tight font-bold tracking-tight sm:text-[28px]">{selected.name}</h1>
                  <p className="mt-1 text-[15px] text-[var(--text-soft)]">
                    {selected.description ? `${selected.description} · ` : ""}
                    {selected.members} {selected.members === 1 ? words.member : words.members}
                  </p>
                </div>
              </div>
              {selected.access && groupCourses.length ? (
                <div data-testid="group-courses-strip">
                  <h2 className="mb-3 text-lg leading-snug font-bold tracking-tight">Courses in this group</h2>
                  <ScrollRow as="ul" label="Courses in this group" what="courses" outerClassName="-mx-3 sm:mx-0" className="flex gap-3 overflow-x-auto px-3 pb-1 [scrollbar-width:none] sm:px-0">
                    {groupCourses.map((c) => {
                      const price = c.mode === "paid" && !c.has_access ? fromPrice(space.courses.find((x) => x.id === c.id)?.offers ?? []) : null;
                      const note = c.has_access ? "Open" : c.mode === "level" ? `Unlocks at level ${c.level}` : c.opens_at ? opensNote(c.opens_at) : (price ?? "Locked");
                      return (
                        <li key={c.id} className="w-44 shrink-0">
                          <Link href={`${base}/c/${c.id}`} className="flex h-full flex-col overflow-hidden rounded-xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] hover:shadow-md">
                            <span className="block aspect-video bg-cover bg-center" style={c.cover_image_url ? { backgroundImage: `url(${JSON.stringify(c.cover_image_url)})` } : { backgroundColor: color, opacity: 0.85 }} aria-hidden="true" />
                            <span className="flex flex-1 flex-col gap-1 p-2.5">
                              <span className="line-clamp-2 text-sm font-semibold">{c.title}</span>
                              <span className="mt-auto inline-flex items-center gap-1 text-[13px] text-[var(--muted)]">
                                {c.has_access ? null : <Lock className="size-3" aria-hidden="true" />}
                                {note}
                              </span>
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ScrollRow>
                </div>
              ) : null}
              {selected.access && feed ? (
                <Feed sub={sub} contactId={portal.contactId} feed={feed} base={href(selected.id)} channel={ch} color={color} me={(home.student.first_name ?? home.student.email ?? "You").trim() || "You"} />
              ) : join && !join.removed ? (
                <JoinGroup sub={sub} communityId={selected.id} info={join} words={words} />
              ) : upgrade ? (
                <UpgradePage page={upgrade} base={base} from={href(selected.id)} bookingOrigin={await requestOrigin()} business={home.business_name} />
              ) : null}
            </>
          ) : (
            <EmptyState icon={Users} title="No groups yet" color={color}>
              Groups will show here once the {words.team} {words.teamPlural ? "add" : "adds"} them.
            </EmptyState>
          )}
        </section>
      </PortalCanvas>
    </PortalShell>
  );
}

/** "Opens tomorrow", "Opens in 5 days" or "Opens on 3 Feb" for a course the group gives later. */
function opensNote(iso: string) {
  const at = new Date(iso);
  const days = Math.ceil((at.getTime() - Date.now()) / 86_400_000);
  if (days <= 0) return "Opening soon";
  if (days === 1) return "Opens tomorrow";
  if (days <= 14) return `Opens in ${days} days`;
  return `Opens on ${at.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`;
}
