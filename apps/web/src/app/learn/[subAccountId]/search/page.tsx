import { feedOptions, highlightParts, portalWords, SEARCH_KINDS, studentSearchV2, type PortalSearchV2, type SearchKind } from "@asr/core";
import { BookOpen, CalendarDays, FileText, MessageSquare, PlayCircle, Search, UserRound } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import type { ReactNode } from "react";
import { requirePortal } from "../_ui/load";
import { EmptyState, PageTitle, PortalCanvas } from "../_ui/ui";
import { PortalShell } from "../_ui/shell";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { AutoSelect, RecentSearches, RememberSearch } from "./search-ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Search", robots: { index: false } };

const WHEN = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const TAB_LABEL: Record<SearchKind, string> = { all: "All", posts: "Posts", comments: "Comments", members: "Members", courses: "Courses", events: "Events" };

/** The search words in bold (plain text; nothing from the page is read as HTML). */
function Hi({ text, q }: { text: string; q: string }) {
  return (
    <>
      {highlightParts(text, q).map((p, i) =>
        p.hit ? (
          <mark key={i} className="rounded-sm bg-[var(--primary-soft)] px-0.5 font-semibold text-[var(--text)]">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/** A snippet around the first match, so long posts show the part that matched. */
function around(text: string, q: string, size = 160) {
  const w = q.trim().toLowerCase().split(/\s+/).find((x) => x.length >= 2);
  const at = w ? text.toLowerCase().indexOf(w) : -1;
  if (at < 60 || text.length <= size) return text.slice(0, size) + (text.length > size ? "…" : "");
  const start = Math.max(0, at - 50);
  return `…${text.slice(start, start + size)}${start + size < text.length ? "…" : ""}`;
}

/**
 * One search across the portal (docs/COURSES.md "Portal search"): tabs for posts, comments, members, courses and
 * events, filters by group and tag, the words highlighted, and recent searches kept in the browser. Only what the
 * member can open (app.student_search_v2; app.student_search stays for older callers).
 */
export default async function PortalSearchPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ q?: string; kind?: string; in?: string; tag?: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const kind: SearchKind = SEARCH_KINDS.includes(sp.kind as SearchKind) ? (sp.kind as SearchKind) : "all";
  const inId = typeof sp.in === "string" && /^[0-9a-f-]{36}$/i.test(sp.in) ? sp.in : "";
  const tag = typeof sp.tag === "string" && /^[a-z0-9-]{1,40}$/.test(sp.tag) ? sp.tag : "";
  const self = (over: { kind?: SearchKind; in?: string; tag?: string }) => {
    const u = new URLSearchParams();
    if (q) u.set("q", q);
    const k = over.kind ?? kind;
    if (k !== "all") u.set("kind", k);
    const i = over.in ?? inId;
    if (i) u.set("in", i);
    const t = over.tag ?? tag;
    if (t) u.set("tag", t);
    return `${base}/search${u.size ? `?${u}` : ""}`;
  };
  const portal = await requirePortal(sub, q ? `/search?q=${encodeURIComponent(q)}` : "/search");
  const [found, options] = await portalTx(async (tx) => [
    q.length >= 2 || tag ? await studentSearchV2(tx, sub, portal.contactId, q, { kind, communityId: inId || null, tag: tag || null }) : null,
    await feedOptions(tx, sub, portal.contactId).catch(() => ({ tags: [], member_polls: false })),
  ] as const);
  const total = found ? found.posts.length + found.comments.length + found.members.length + found.courses.length + found.lessons.length + (found.events?.length ?? 0) : 0;
  const words = portalWords(portal.home.branding);
  const places = [...(portal.space.general?.access ? [{ id: portal.space.general.id, name: "Community" }] : []), ...portal.space.groups.filter((g) => g.access).map((g) => ({ id: g.id, name: g.name }))];
  const field = "h-11 rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface)] px-3 text-base text-[var(--text)] outline-none focus:border-[var(--primary)] sm:text-sm";
  return (
    <PortalShell sub={sub} tab="search" home={portal.home}>
      <PortalCanvas width="max-w-3xl" className="space-y-4">
        <PageTitle title="Search" />
        <form role="search" className="space-y-2" data-search-form>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
            <input
              name="q"
              defaultValue={q}
              autoFocus={!q}
              maxLength={100}
              placeholder={`Search posts, comments, ${words.members}, courses and events`}
              aria-label="Search the community"
              className="w-full rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] py-3 pr-4 pl-11 text-base text-[var(--text)] outline-none focus:border-[var(--primary)]"
            />
          </div>
          {kind !== "all" ? <input type="hidden" name="kind" value={kind} /> : null}
          {places.length > 1 || options.tags.length ? (
            <div className="flex flex-wrap gap-2">
              {places.length > 1 ? (
                <AutoSelect name="in" defaultValue={inId} aria-label="Where" className={field}>
                  <option value="">Everywhere</option>
                  {places.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </AutoSelect>
              ) : null}
              {options.tags.length ? (
                <AutoSelect name="tag" defaultValue={tag} aria-label="Tag" className={field}>
                  <option value="">Any tag</option>
                  {options.tags.map((t) => (
                    <option key={t.id} value={t.slug}>
                      #{t.name}
                    </option>
                  ))}
                </AutoSelect>
              ) : null}
              <button className="h-11 rounded-full bg-[var(--primary)] px-5 text-sm font-semibold text-[var(--primary-fg)]">Search</button>
            </div>
          ) : null}
        </form>
        {q || tag ? (
          <nav aria-label="What to search" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 [scrollbar-width:none]" data-search-tabs>
            {SEARCH_KINDS.map((k) => (
              <Link
                key={k}
                href={self({ kind: k })}
                aria-current={kind === k ? "page" : undefined}
                className={`inline-flex h-11 shrink-0 items-center rounded-full px-4 text-sm font-medium motion-safe:transition-colors motion-safe:duration-150 ${kind === k ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]"}`}
              >
                {k === "members" ? words.Members : TAB_LABEL[k]}
              </Link>
            ))}
          </nav>
        ) : null}
        {q.length === 1 && !tag ? <p className="text-sm text-[var(--muted)]">Type at least 2 letters.</p> : null}
        {!q && !tag ? <RecentSearches sub={sub} base={base} /> : null}
        {(q.length >= 2 || tag) && !total ? (
          <div data-testid="search-empty">
            <EmptyState
              icon={Search}
              title={q ? `Nothing matches “${q}”` : "Nothing here yet"}
              color={portal.color}
              action={
                kind !== "all" || inId || tag ? (
                  <Link href={`${base}/search?q=${encodeURIComponent(q)}`} className="inline-flex h-11 items-center rounded-full bg-[var(--primary)] px-5 text-sm font-semibold text-[var(--primary-fg)]">
                    Search everywhere
                  </Link>
                ) : undefined
              }
            >
              Try another word, or fewer words.
            </EmptyState>
          </div>
        ) : null}
        {found && total ? (
          <>
            {q ? <RememberSearch sub={sub} q={q} /> : null}
            <Results found={found} q={q} base={base} memberLabel={words.Members} teamBadge={words.TeamBadge} tagHref={(slug) => self({ tag: slug })} />
          </>
        ) : null}
      </PortalCanvas>
    </PortalShell>
  );
}

type Item = { key: string; href: string; icon: ReactNode; title: string; detail: ReactNode; snippet: string | null };

function Results({ found, q, base, memberLabel, teamBadge, tagHref }: { found: PortalSearchV2; q: string; base: string; memberLabel: string; teamBadge: string; tagHref: (slug: string) => string }) {
  const ic = "size-4 text-[var(--primary-ink)]";
  return (
    <div className="space-y-5">
      <Group
        title="Posts"
        testid="search-posts"
        q={q}
        items={found.posts.map((p) => ({
          key: p.id,
          href: `${base}/community/${p.community_id}/p/${p.id}`,
          icon: <FileText className={ic} aria-hidden="true" />,
          title: p.title || around(p.body, q, 90),
          detail: (
            <>
              {p.author.name} · {p.community}
              {p.comment_count ? ` · ${p.comment_count} ${p.comment_count === 1 ? "comment" : "comments"}` : ""}
              {p.tags?.length ? (
                <>
                  {" · "}
                  {p.tags.map((t) => (
                    <Link key={t.slug} href={tagHref(t.slug)} className="mr-1 text-[var(--link,var(--primary))] hover:underline">
                      #{t.name}
                    </Link>
                  ))}
                </>
              ) : null}
            </>
          ),
          snippet: p.title ? around(p.body, q) : null,
        }))}
      />
      <Group
        title="Comments"
        testid="search-comments"
        q={q}
        items={found.comments.map((c) => ({
          key: c.id,
          href: `${base}/community/${c.community_id}/p/${c.post_id}`,
          icon: <MessageSquare className={ic} aria-hidden="true" />,
          title: around(c.body, q, 120),
          detail: `${c.author.name} on “${c.post}”`,
          snippet: null,
        }))}
      />
      <Group
        title={memberLabel}
        testid="search-members"
        q={q}
        items={found.members.map((m) => ({
          key: m.contact_id,
          href: `${base}/members/${m.contact_id}`,
          icon: <UserRound className={ic} aria-hidden="true" />,
          title: m.name,
          detail: m.team ? teamBadge : null,
          snippet: null,
        }))}
      />
      <Group
        title="Courses"
        testid="search-courses"
        q={q}
        items={found.courses.map((c) => ({
          key: c.id,
          href: `${base}/c/${c.id}`,
          icon: <BookOpen className={ic} aria-hidden="true" />,
          title: c.title,
          detail: c.access ? null : "Not in your courses yet",
          snippet: null,
        }))}
      />
      <Group
        title="Lessons"
        testid="search-lessons"
        q={q}
        items={found.lessons.map((l) => ({
          key: l.id,
          href: `${base}/c/${l.course_id}?l=${l.id}`,
          icon: <PlayCircle className={ic} aria-hidden="true" />,
          title: l.title,
          detail: l.course,
          snippet: null,
        }))}
      />
      <Group
        title="Events"
        testid="search-events"
        q={q}
        items={(found.events ?? []).map((e) => ({
          key: e.id,
          // The event's own page (a repeating one opens on its next date).
          href: `${base}/calendar/${e.id}${e.repeat ? "" : `?at=${encodeURIComponent(new Date(e.starts_at).toISOString())}`}`,
          icon: <CalendarDays className={ic} aria-hidden="true" />,
          title: e.title,
          detail: `${WHEN.format(new Date(e.starts_at))}${e.repeat ? " · repeats" : ""} · ${e.community}`,
          snippet: null,
        }))}
      />
    </div>
  );
}

function Group({ title, testid, items, q }: { title: string; testid: string; items: Item[]; q: string }) {
  if (!items.length) return null;
  return (
    <section data-testid={testid} aria-label={title}>
      <h2 className="mb-3 text-lg leading-snug font-bold tracking-tight text-[var(--text)]">{title}</h2>
      <ul className="divide-y divide-[var(--border)] overflow-hidden rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)]">
        {items.map((i) => (
          <li key={i.key} className="relative">
            <Link href={i.href} className="flex min-h-14 gap-3 px-4 py-3.5 text-[var(--text)] hover:bg-[var(--surface-alt)] motion-safe:transition-colors motion-safe:duration-150">
              <span className="mt-0.5 shrink-0">{i.icon}</span>
              <span className="min-w-0">
                <span className="block truncate font-medium">
                  <Hi text={i.title} q={q} />
                </span>
                {i.snippet ? (
                  <span className="mt-0.5 line-clamp-2 block text-sm leading-relaxed text-[var(--muted)]">
                    <Hi text={i.snippet} q={q} />
                  </span>
                ) : null}
              </span>
            </Link>
            {i.detail ? <p className="-mt-2.5 truncate pr-4 pb-3 pl-11 text-[13px] text-[var(--muted)]">{i.detail}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
