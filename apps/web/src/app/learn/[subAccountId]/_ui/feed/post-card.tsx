import type { LinkPreview, PostTag, RichFeedPost, StudentPoll, TagColor } from "@asr/core";
import { EyeOff, Pin } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { PostVideoPreview } from "@/components/post-video";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import type { ReactNode } from "react";
import { PersonAvatar } from "../level";
import { PortalPoll } from "../poll";
import { MediaGrid, PostActions, PostBody, PostFiles } from "./post-parts";

const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

const TAG_TONE: Record<TagColor, string> = {
  primary: "var(--primary-ink)",
  secondary: "var(--text-soft)",
  success: "var(--success)",
  warning: "var(--warning)",
  danger: "var(--danger)",
  link: "var(--link)",
  muted: "var(--muted)",
};

/** A tag chip: its colour from the theme. `href` makes it a filter link. */
export function TagChip({ tag, href, on }: { tag: PostTag; href?: string; on?: boolean }) {
  const tone = TAG_TONE[tag.color] ?? TAG_TONE.primary;
  const cls = "inline-flex min-h-7 items-center rounded-full border px-2.5 text-[13px] font-medium motion-safe:transition-colors motion-safe:duration-150";
  const style = { color: tone, borderColor: `color-mix(in srgb, ${tone} 35%, transparent)`, backgroundColor: on ? `color-mix(in srgb, ${tone} 16%, transparent)` : `color-mix(in srgb, ${tone} 8%, transparent)` };
  return href ? (
    <Link href={href} className={`${cls} hover:brightness-95`} style={style} aria-current={on ? "true" : undefined} data-tag={tag.slug}>
      #{tag.name}
    </Link>
  ) : (
    <span className={cls} style={style} data-tag={tag.slug}>
      #{tag.name}
    </span>
  );
}

/** A link's preview card (fetched on the server when the post was made). */
export function LinkCard({ link }: { link: LinkPreview }) {
  let host = "";
  try {
    host = new URL(link.url).hostname.replace(/^www\./, "");
  } catch {}
  if (!link.title && !link.description) return null;
  return (
    <a href={link.url} target="_blank" rel="noopener noreferrer nofollow ugc" data-link-card className="mt-3 flex overflow-hidden rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface-alt)] hover:border-[var(--primary)] motion-safe:transition-colors motion-safe:duration-150">
      {link.image_url ? (
        // eslint-disable-next-line @next/next/no-img-element -- the page's own preview image (https)
        <img src={link.image_url} alt="" loading="lazy" referrerPolicy="no-referrer" className="w-24 shrink-0 object-cover sm:w-36" />
      ) : null}
      <span className="min-w-0 flex-1 p-3">
        <span className="block truncate text-[13px] text-[var(--muted)] uppercase">{link.site_name || host}</span>
        {link.title ? <span className="mt-0.5 line-clamp-2 block text-sm font-semibold text-[var(--text)]">{link.title}</span> : null}
        {link.description ? <span className="mt-0.5 line-clamp-2 block text-[13px] leading-relaxed text-[var(--muted)]">{link.description}</span> : null}
      </span>
    </a>
  );
}

/**
 * One post in a feed, the Saved page or a member's profile (docs/COMMUNITY.md "Rich posts"): author with role and
 * tier badges, title, text cut at 6 lines, images, files, link card, poll, tags, then reactions, comments, views,
 * share, bookmark and the "…" menu. `badges` and `menu` (the moderator's) are filled in by the page.
 */
export function PostCard({
  sub,
  post: p,
  url,
  tagHref,
  color,
  poll,
  communityId,
  badges,
  menu,
  meta,
  showHidden,
}: {
  sub: string;
  post: RichFeedPost;
  url: string;
  tagHref?: (slug: string) => string;
  color: string;
  poll?: StudentPoll | null;
  communityId?: string;
  /** Role and tier badges next to the name. */
  badges?: ReactNode;
  /** The moderator's menu. */
  menu?: ReactNode;
  /** Extra text after the time (channel, last comment). */
  meta?: ReactNode;
  showHidden?: boolean;
}) {
  const images = (p.media ?? []).filter((m) => m.kind === "image");
  const files = (p.media ?? []).filter((m) => m.kind === "file");
  // Older posts keep their one image in image_url; Phase 2 posts list it in media too.
  const legacyImage = !images.length && p.image_url ? p.image_url : null;
  return (
    <article data-post={p.id} className={`rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] motion-safe:transition-colors motion-safe:duration-200 ${p.hidden ? "opacity-75" : ""}`}>
      {p.pinned ? (
        <p className="flex items-center gap-1.5 border-b border-[var(--border)] px-4 py-2.5 text-[13px] font-semibold text-[var(--muted)] sm:px-5">
          <Pin className="size-3.5" aria-hidden="true" /> Pinned
        </p>
      ) : null}
      {showHidden && p.hidden ? (
        <p data-hidden-badge className="flex items-center gap-1.5 border-b border-[var(--border)] bg-[var(--surface-alt)] px-4 py-2 text-[13px] font-medium text-[var(--muted)] sm:px-5">
          <EyeOff className="size-3.5" aria-hidden="true" /> Hidden from members. Only moderators see it.
        </p>
      ) : null}
      <div className="p-4 sm:p-5">
        <div className="flex items-center gap-3">
          <PersonAvatar name={p.author.name} team={!!p.author.team} brand={color} />
          <div className="min-w-0 flex-1">
            <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-sm">
              <span className="truncate font-semibold">{p.author.name}</span>
              {badges}
            </p>
            <p className="truncate text-[13px] text-[var(--muted)]">
              <Link href={url} className="hover:underline">
                <time dateTime={p.created_at}>{TIME.format(new Date(p.created_at))}</time>
              </Link>
              {p.edited_at ? " · Edited" : ""}
              {meta}
            </p>
          </div>
          {menu}
        </div>
        {p.title ? (
          <h2 className="mt-3 text-[17px] leading-snug font-semibold">
            <Link href={url} className="hover:underline">
              {p.title}
            </Link>
          </h2>
        ) : null}
        <PostBody body={p.body} className={p.title ? "mt-1" : "mt-3"} />
        {images.length ? (
          <MediaGrid images={images} alt={p.title || `${p.author.name}'s image`} />
        ) : legacyImage ? (
          <Link href={url} className="mt-3 block">
            {/* eslint-disable-next-line @next/next/no-img-element -- an https image chosen by the team, or a member's upload */}
            <img src={legacyImage} alt="" loading="lazy" className="max-h-96 w-full rounded-[var(--radius-control,12px)] object-cover" />
          </Link>
        ) : (
          <Link href={url} className="block" tabIndex={-1}>
            <PostVideoPreview body={p.body} />
          </Link>
        )}
        <PostFiles sub={sub} files={files} />
        {p.link && !legacyImage ? <LinkCard link={p.link} /> : null}
        {poll && communityId ? <PortalPoll sub={sub} communityId={communityId} poll={poll} color={color} /> : null}
        {p.tags?.length ? (
          <p className="mt-3 flex flex-wrap gap-1.5" aria-label="Tags">
            {p.tags.map((t) => (
              <TagChip key={t.id} tag={t} href={tagHref?.(t.slug)} />
            ))}
          </p>
        ) : null}
        <PostActions
          sub={sub}
          postId={p.id}
          url={url}
          reactions={p.reactions ?? { total: p.like_count, counts: p.like_count ? { like: p.like_count } : {}, top: p.like_count ? ["like"] : [], mine: p.liked ? "like" : null }}
          comments={p.comment_count}
          views={p.views ?? 0}
          saved={!!p.saved}
          mine={p.mine}
          menu
        />
      </div>
    </article>
  );
}

/** Grey blocks while a feed loads. */
export function PostSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading posts">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] p-5">
          <div className="flex items-center gap-3">
            <span className="size-10 rounded-full bg-[var(--surface-alt)] motion-safe:animate-pulse" />
            <span className="h-3 w-32 rounded bg-[var(--surface-alt)] motion-safe:animate-pulse" />
          </div>
          <span className="mt-4 block h-3 w-full rounded bg-[var(--surface-alt)] motion-safe:animate-pulse" />
          <span className="mt-2 block h-3 w-4/5 rounded bg-[var(--surface-alt)] motion-safe:animate-pulse" />
          <span className="mt-2 block h-3 w-3/5 rounded bg-[var(--surface-alt)] motion-safe:animate-pulse" />
        </div>
      ))}
    </div>
  );
}
