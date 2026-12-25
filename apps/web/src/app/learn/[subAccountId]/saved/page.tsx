import { savedPosts, studentMemberLevels, studentPolls, studentTierBadges, type TierBadge as TierBadgeData } from "@asr/core";
import { Bookmark, ChevronLeft, ChevronRight } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { levelLooksFor, requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { EmptyState, PortalCanvas } from "../_ui/ui";
import { MemberLevel } from "../_ui/level-badge";
import { NameBadges } from "../_ui/member-badges";
import { nameBadgesFor } from "../_ui/name-badges";
import { TierBadge } from "../_ui/tier-badge";
import { PostCard } from "../_ui/feed/post-card";
import { portalTx } from "@/lib/learn";
import { portalBase, portalHome } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Saved", robots: { index: false } };

const PAGE = 20;

/**
 * Saved posts (docs/COMMUNITY.md "Saved posts"): what this member bookmarked, newest save first. Only theirs: the team
 * can't read who saved what. A post they can no longer open (a group they left, a hidden or deleted post) drops out.
 */
export default async function SavedPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ page?: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const sp = await searchParams;
  const page = Math.max(1, Math.min(500, Number.parseInt(sp.page ?? "1", 10) || 1));
  const portal = await requirePortal(sub, "/saved");
  const { home, color } = portal;
  const saved = await portalTx((tx) => savedPosts(tx, sub, portal.contactId, page, PAGE));
  const posts = saved?.posts ?? [];
  const { levels: looks } = await levelLooksFor(sub);
  const [polls, tiers, levels] = await portalTx(async (tx) => [
    await studentPolls(tx, sub, portal.contactId, posts.filter((p) => p.has_poll).map((p) => p.id)),
    await studentTierBadges(tx, sub, posts.map((p) => p.author.contact_id)).catch(() => ({}) as Record<string, TierBadgeData>),
    await studentMemberLevels(tx, sub, posts.map((p) => p.author.contact_id)).catch(() => ({}) as Record<string, number>),
  ] as const);
  const earned = nameBadgesFor(sub, posts.map((p) => p.author.contact_id));

  const nav = (n: number) => (n > 1 ? `${base}/saved?page=${n}` : `${base}/saved`);
  const btn = "inline-flex h-11 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-sm font-medium text-[var(--muted)] hover:text-[var(--text)]";
  return (
    <PortalShell sub={sub} tab="saved" home={home} rail>
      <PortalCanvas width="max-w-[760px]" className="space-y-4" data-saved-page>
        <header className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-[var(--radius-control,12px)] bg-[var(--primary-soft)] text-[var(--primary-ink)]">
            <Bookmark className="size-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-2xl leading-tight font-bold tracking-tight sm:text-[28px] text-[var(--text)]">Saved</h1>
            <p className="mt-0.5 text-[15px] text-[var(--text-soft)]">Posts you bookmarked. Only you can see this list.</p>
          </div>
        </header>
        {posts.length === 0 ? (
          <EmptyState
            icon={Bookmark}
            title={page > 1 ? "No more saved posts" : "Nothing saved yet"}
            color={color}
            testId="saved-empty"
            action={
              <Link href={page > 1 ? nav(1) : portalHome(base)} className="inline-flex h-11 items-center rounded-full bg-[var(--primary)] px-5 text-sm font-semibold text-[var(--primary-fg)]">
                {page > 1 ? "Back to the first page" : "Go to the feed"}
              </Link>
            }
          >
            {page > 1 ? null : "Tap the bookmark on any post to keep it here for later."}
          </EmptyState>
        ) : (
          posts.map((p) => (
            <PostCard
              key={p.id}
              sub={sub}
              post={p}
              url={`${base}/community/${p.community_id}/p/${p.id}`}
              color={color}
              poll={polls.get(p.id) ?? null}
              communityId={p.community_id}
              badges={
                <>
                  <MemberLevel level={p.author.contact_id ? levels[p.author.contact_id] : null} looks={looks} />
                  <NameBadges all={earned} id={p.author.contact_id} />
                  <TierBadge badge={p.author.contact_id ? tiers[p.author.contact_id] : null} />
                </>
              }
              meta={p.community ? <> · <span className="font-medium">{p.community}</span></> : null}
            />
          ))
        )}
        {page > 1 || saved?.has_more ? (
          <nav aria-label="Pages" className="flex items-center justify-between pt-1 text-sm">
            {page > 1 ? (
              <Link href={nav(page - 1)} className={btn}>
                <ChevronLeft className="size-4" aria-hidden="true" /> Newer
              </Link>
            ) : (
              <span />
            )}
            <span className="text-[13px] text-[var(--muted)]">Page {page}</span>
            {saved?.has_more ? (
              <Link href={nav(page + 1)} className={btn}>
                Older <ChevronRight className="size-4" aria-hidden="true" />
              </Link>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
      </PortalCanvas>
    </PortalShell>
  );
}
