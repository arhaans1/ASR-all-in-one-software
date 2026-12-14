import { communityFeed, feedView, portalWords, studentGroupCourses, studentJoinInfo } from "@asr/core";
import { Lock, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { Feed } from "../../_ui/feed";
import { CommunityBanner } from "../../_ui/community-banner";
import { JoinGroup } from "../../_ui/join";
import { requirePortal } from "../../_ui/load";
import { LOCKED_GROUP, Locked, fromPrice } from "../../_ui/locked";
import { PaidBanner, PortalShell } from "../../_ui/shell";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { ScrollRow } from "../../_ui/scroll-row";
import { EmptyState } from "../../_ui/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Groups", robots: { index: false } };

/**
 * Groups tab: every group down the side (a row of chips on phones). Groups the member has are
 * clickable and open their discussion; the rest show a lock and, when opened, the Pay button.
 */
export default async function Groups({ params, searchParams }: { params: Promise<{ subAccountId: string; groupId?: string[] }>; searchParams: Promise<{ ch?: string; paid?: string; sort?: string; page?: string }> }) {
  const { subAccountId: sub, groupId: path } = await params;
  const base = await portalBase(sub);
  if (path && path.length > 1) notFound();
  const sp = await searchParams;
  const portal = await requirePortal(sub, `/groups${path?.[0] ? `/${path[0]}` : ""}`);
  const { space, color, home } = portal;
  const words = portalWords(home.branding);
  const groups = space.groups;
  const selected = path?.[0] ? groups.find((g) => g.id === path[0]) : (groups.find((g) => g.access) ?? groups[0]);
  if (path?.[0] && !selected) notFound();
  const ch = typeof sp.ch === "string" ? sp.ch : null;
  const feed = selected?.access ? await portalTx((tx) => communityFeed(tx, sub, portal.contactId, selected.id, ch, feedView(sp.sort, sp.page))) : null;
  // A locked group without anything to buy may still be joinable (docs/COMMUNITY.md "Joining groups").
  // "Courses in this group" (docs/COURSES.md "Courses in a group"): what the group gives its members.
  const groupCourses = selected?.access ? await portalTx((tx) => studentGroupCourses(tx, sub, portal.contactId, selected.id)).catch(() => []) : [];
  const join = selected && !selected.access ? await portalTx((tx) => studentJoinInfo(tx, sub, portal.contactId, selected.id)) : null;
  const href = (id: string) => `${base}/groups/${id}`;

  return (
    <PortalShell sub={sub} tab="groups" home={home} wide>
      <div className="mx-auto grid max-w-6xl gap-5 px-4 pt-4 pb-6 sm:px-6 sm:pt-6 md:grid-cols-[240px_minmax(0,1fr)]">
        <ScrollRow label="Groups" outerClassName="-mx-4 md:mx-0" className="flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] md:block md:space-y-1 md:overflow-visible md:px-0">
          {groups.map((g) => {
            const on = g.id === selected?.id;
            return (
              <Link
                key={g.id}
                href={href(g.id)}
                aria-current={on ? "page" : undefined}
                className={`flex min-h-12 shrink-0 items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm md:w-full ${on ? "bg-white font-semibold shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]" : "font-medium text-black/65 ring-1 ring-black/[0.06] hover:bg-white/70 md:ring-0"}`}
              >
                <span
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-cover bg-center text-white"
                  data-group-icon
                  style={g.icon_url || g.cover_image_url ? { backgroundImage: `url(${JSON.stringify(g.icon_url || g.cover_image_url)})` } : { backgroundColor: g.access ? color : "#a1a1aa" }}
                >
                  {g.icon_url || g.cover_image_url ? null : <Users className="size-4" aria-hidden="true" />}
                </span>
                <span className="min-w-0 max-w-[10rem] truncate md:line-clamp-2 md:max-w-none md:flex-1 md:whitespace-normal">{g.name}</span>
                {g.access ? null : <Lock className="size-3.5 shrink-0 text-black/40" aria-label="Locked" />}
              </Link>
            );
          })}
          
        </ScrollRow>
        <section className="min-w-0 space-y-4">
          <PaidBanner show={sp.paid === "1" && !!selected?.access} what="this group" />
          {selected ? (
            <>
              <CommunityBanner url={selected.cover_image_url} name={selected.name} />
              <div className="flex items-center gap-3">
                {selected.icon_url?.startsWith("https://") ? (
                  <span data-testid="group-icon" role="img" aria-label={`${selected.name} icon`} className="size-12 shrink-0 rounded-xl bg-cover bg-center shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]" style={{ backgroundImage: `url(${JSON.stringify(selected.icon_url)})` }} />
                ) : null}
                <div className="min-w-0">
                  <h1 className="text-[22px] leading-tight font-bold tracking-tight">{selected.name}</h1>
                  <p className="mt-1 text-sm text-black/55">
                    {selected.description ? `${selected.description} · ` : ""}
                    {selected.members} {selected.members === 1 ? words.member : words.members}
                  </p>
                </div>
              </div>
              {selected.access && groupCourses.length ? (
                <div data-testid="group-courses-strip">
                  <h2 className="mb-2 text-[15px] font-semibold">Courses in this group</h2>
                  <ScrollRow as="ul" label="Courses in this group" what="courses" outerClassName="-mx-4 sm:mx-0" className="flex gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:px-0">
                    {groupCourses.map((c) => {
                      const price = c.mode === "paid" && !c.has_access ? fromPrice(space.courses.find((x) => x.id === c.id)?.offers ?? []) : null;
                      const note = c.has_access ? "Open" : c.mode === "level" ? `Unlocks at level ${c.level}` : c.opens_at ? opensNote(c.opens_at) : (price ?? "Locked");
                      return (
                        <li key={c.id} className="w-44 shrink-0">
                          <Link href={`${base}/c/${c.id}`} className="flex h-full flex-col overflow-hidden rounded-xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] hover:shadow-md">
                            <span className="block aspect-video bg-cover bg-center" style={c.cover_image_url ? { backgroundImage: `url(${JSON.stringify(c.cover_image_url)})` } : { backgroundColor: color, opacity: 0.85 }} aria-hidden="true" />
                            <span className="flex flex-1 flex-col gap-1 p-2.5">
                              <span className="line-clamp-2 text-sm font-semibold">{c.title}</span>
                              <span className="mt-auto inline-flex items-center gap-1 text-xs text-black/60">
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
              ) : (
                <Locked sub={sub} message={LOCKED_GROUP} offers={selected.offers} from={href(selected.id)} color={color} business={home.business_name} />
              )}
            </>
          ) : (
            <EmptyState icon={Users} title="No groups yet" color={color}>
              Groups will show here once the {words.team} {words.teamPlural ? "add" : "adds"} them.
            </EmptyState>
          )}
        </section>
      </div>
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
