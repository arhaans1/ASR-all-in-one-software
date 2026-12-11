import { communityFeed, studentJoinInfo } from "@asr/core";
import { Lock, Users } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Feed } from "../../_ui/feed";
import { JoinGroup } from "../../_ui/join";
import { requirePortal } from "../../_ui/load";
import { LOCKED_GROUP, Locked } from "../../_ui/locked";
import { PaidBanner, PortalShell } from "../../_ui/shell";
import { portalTx } from "@/lib/learn";

export const dynamic = "force-dynamic";
export const metadata = { title: "Groups", robots: { index: false } };

/**
 * Groups tab: every group down the side (a row of chips on phones). Groups the member has are
 * clickable and open their discussion; the rest show a lock and, when opened, the Pay button.
 */
export default async function Groups({ params, searchParams }: { params: Promise<{ subAccountId: string; groupId?: string[] }>; searchParams: Promise<{ ch?: string; paid?: string }> }) {
  const { subAccountId: sub, groupId: path } = await params;
  if (path && path.length > 1) notFound();
  const sp = await searchParams;
  const portal = await requirePortal(sub);
  const { space, color, home } = portal;
  const groups = space.groups;
  const selected = path?.[0] ? groups.find((g) => g.id === path[0]) : (groups.find((g) => g.access) ?? groups[0]);
  if (path?.[0] && !selected) notFound();
  const ch = typeof sp.ch === "string" ? sp.ch : null;
  const feed = selected?.access ? await portalTx((tx) => communityFeed(tx, sub, portal.contactId, selected.id, ch)) : null;
  // A locked group without anything to buy may still be joinable (docs/COMMUNITY.md "Joining groups").
  const join = selected && !selected.access ? await portalTx((tx) => studentJoinInfo(tx, sub, portal.contactId, selected.id)) : null;
  const href = (id: string) => `/learn/${sub}/groups/${id}`;

  return (
    <PortalShell sub={sub} tab="groups" home={home} wide>
      <div className="mx-auto grid max-w-6xl gap-5 px-4 py-5 sm:px-5 md:grid-cols-[240px_minmax(0,1fr)]">
        <nav aria-label="Groups" className="-mx-4 flex gap-2 overflow-x-auto px-4 md:mx-0 md:block md:space-y-1 md:overflow-visible md:px-0">
          {groups.map((g) => {
            const on = g.id === selected?.id;
            return (
              <Link
                key={g.id}
                href={href(g.id)}
                aria-current={on ? "page" : undefined}
                className={`flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-sm md:w-full ${on ? "bg-white font-semibold shadow-sm ring-1 ring-black/5" : "text-black/70 hover:bg-white/70"}`}
              >
                <span
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-cover bg-center text-white"
                  style={g.cover_image_url ? { backgroundImage: `url(${JSON.stringify(g.cover_image_url)})` } : { backgroundColor: g.access ? color : "#a1a1aa" }}
                >
                  {g.cover_image_url ? null : <Users className="size-4" aria-hidden="true" />}
                </span>
                <span className="min-w-0 max-w-[10rem] truncate md:line-clamp-2 md:max-w-none md:flex-1 md:whitespace-normal">{g.name}</span>
                {g.access ? null : <Lock className="size-3.5 shrink-0 text-black/40" aria-label="Locked" />}
              </Link>
            );
          })}
          {groups.length === 0 ? <p className="px-3 py-2 text-sm text-black/50">No groups yet.</p> : null}
        </nav>
        <section className="min-w-0 space-y-4">
          <PaidBanner show={sp.paid === "1" && !!selected?.access} what="this group" />
          {selected ? (
            <>
              <div>
                <h1 className="text-xl font-bold">{selected.name}</h1>
                <p className="mt-0.5 text-sm text-black/60">
                  {selected.description ? `${selected.description} · ` : ""}
                  {selected.members} {selected.members === 1 ? "member" : "members"}
                </p>
              </div>
              {selected.access && feed ? (
                <Feed sub={sub} contactId={portal.contactId} feed={feed} base={href(selected.id)} channel={ch} color={color} me={(home.student.first_name ?? home.student.email ?? "You").trim() || "You"} />
              ) : join && !join.removed ? (
                <JoinGroup sub={sub} communityId={selected.id} info={join} />
              ) : (
                <Locked sub={sub} message={LOCKED_GROUP} offers={selected.offers} from={href(selected.id)} color={color} business={home.business_name} />
              )}
            </>
          ) : (
            <p className="rounded-2xl bg-white p-8 text-center text-black/60 shadow-sm ring-1 ring-black/5">Groups will show here once the team adds them.</p>
          )}
        </section>
      </div>
    </PortalShell>
  );
}
