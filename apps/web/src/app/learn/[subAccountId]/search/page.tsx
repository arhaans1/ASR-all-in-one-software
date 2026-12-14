import { portalWords, studentSearch, type PortalSearch } from "@asr/core";
import { BookOpen, FileText, MessageSquare, PlayCircle, Search, UserRound } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import type { ReactNode } from "react";
import { requirePortal } from "../_ui/load";
import { EmptyState } from "../_ui/ui";
import { PortalShell } from "../_ui/shell";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Search", robots: { index: false } };

/**
 * One search across the portal (docs/COURSES.md "Portal search"): posts, comments, members, courses and lessons the
 * member can open, up to 10 of each (app.student_search).
 */
export default async function PortalSearchPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ q?: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const raw = (await searchParams).q;
  const q = typeof raw === "string" ? raw.trim().slice(0, 100) : "";
  const portal = await requirePortal(sub, q ? `/search?q=${encodeURIComponent(q)}` : "/search");
  const found = q.length >= 2 ? await portalTx((tx) => studentSearch(tx, sub, portal.contactId, q)) : null;
  const total = found ? found.posts.length + found.comments.length + found.members.length + found.courses.length + found.lessons.length : 0;
  const words = portalWords(portal.home.branding);
  const memberLabel = words.Members;
  return (
    <PortalShell sub={sub} tab="search" home={portal.home}>
      <div className="mx-auto max-w-3xl space-y-5 px-4 pt-4 pb-6 sm:px-6 sm:pt-6">
        <form role="search" className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-black/40" aria-hidden="true" />
          <input
            name="q"
            defaultValue={q}
            autoFocus={!q}
            minLength={2}
            maxLength={100}
            placeholder={`Search posts, comments, ${words.members}, courses and lessons`}
            aria-label="Search the community"
            className="w-full rounded-2xl border border-black/10 bg-white py-3 pr-4 pl-11 text-base shadow-sm outline-none focus:border-black/30"
          />
        </form>
        {q.length === 1 ? <p className="text-sm text-black/55">Type at least 2 letters.</p> : null}
        {q.length >= 2 && !total ? (
          <div data-testid="search-empty">
            <EmptyState icon={Search} title={`Nothing matches “${q}”`} color={portal.color}>
              Try another word, or fewer words.
            </EmptyState>
          </div>
        ) : null}
        {found && total ? <Results found={found} base={base} color={portal.color} memberLabel={memberLabel} teamBadge={words.TeamBadge} /> : null}
      </div>
    </PortalShell>
  );
}

function Results({ found, base, color, memberLabel, teamBadge }: { found: PortalSearch; base: string; color: string; memberLabel: string; teamBadge: string }) {
  return (
    <div className="space-y-5">
      <Group title="Posts" testid="search-posts" items={found.posts.map((p) => ({
        key: p.id,
        href: `${base}/community/${p.community_id}/p/${p.id}`,
        icon: <FileText className="size-4" style={{ color }} aria-hidden="true" />,
        title: p.title || p.body.slice(0, 80),
        detail: `${p.author.name} · ${p.community}`,
        snippet: p.title ? p.body : null,
      }))} />
      <Group title="Comments" testid="search-comments" items={found.comments.map((c) => ({
        key: c.id,
        href: `${base}/community/${c.community_id}/p/${c.post_id}`,
        icon: <MessageSquare className="size-4" style={{ color }} aria-hidden="true" />,
        title: c.body.slice(0, 120),
        detail: `${c.author.name} on “${c.post}”`,
        snippet: null,
      }))} />
      <Group title={memberLabel} testid="search-members" items={found.members.map((m) => ({
        key: m.contact_id,
        href: `${base}/members?q=${encodeURIComponent(m.name)}`,
        icon: <UserRound className="size-4" style={{ color }} aria-hidden="true" />,
        title: m.name,
        detail: m.team ? teamBadge : null,
        snippet: null,
      }))} />
      <Group title="Courses" testid="search-courses" items={found.courses.map((c) => ({
        key: c.id,
        href: `${base}/c/${c.id}`,
        icon: <BookOpen className="size-4" style={{ color }} aria-hidden="true" />,
        title: c.title,
        detail: c.access ? null : "Not in your courses yet",
        snippet: null,
      }))} />
      <Group title="Lessons" testid="search-lessons" items={found.lessons.map((l) => ({
        key: l.id,
        href: `${base}/c/${l.course_id}?l=${l.id}`,
        icon: <PlayCircle className="size-4" style={{ color }} aria-hidden="true" />,
        title: l.title,
        detail: l.course,
        snippet: null,
      }))} />
    </div>
  );
}

function Group({ title, testid, items }: { title: string; testid: string; items: { key: string; href: string; icon: ReactNode; title: string; detail: string | null; snippet: string | null }[] }) {
  if (!items.length) return null;
  return (
    <section data-testid={testid} aria-label={title}>
      <h2 className="mb-2 px-1 text-[13px] font-semibold text-black/50">{title}</h2>
      <ul className="divide-y divide-black/[0.06] overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
        {items.map((i) => (
          <li key={i.key}>
            <Link href={i.href} className="flex min-h-14 gap-3 px-4 py-3.5 hover:bg-black/[0.02]">
              <span className="mt-0.5 shrink-0">{i.icon}</span>
              <span className="min-w-0">
                <span className="block truncate font-medium">{i.title}</span>
                {i.detail ? <span className="block truncate text-xs text-black/50">{i.detail}</span> : null}
                {i.snippet ? <span className="mt-0.5 line-clamp-2 block text-sm text-black/65">{i.snippet}</span> : null}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
