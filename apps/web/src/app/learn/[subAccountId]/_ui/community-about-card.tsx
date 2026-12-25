import { IntentLink as Link } from "@/components/intent-link";
import type { ReactNode } from "react";
import { card } from "./ui";

/**
 * The main community's About card on the right (Community and Members tabs), like Skool's: its cover image at 16:9 (the
 * brand gradient without one), headed "About this community", then the portal's name as in the header with the business
 * address below (Settings → Account; nothing without one), the description, a row of numbers and, on the Community tab, "See members".
 */
export function CommunityAboutCard({
  community,
  color,
  stats,
  heading = "h1",
  action,
  title,
  address,
}: {
  community: { name: string; description: string | null; cover_image_url?: string | null };
  color: string;
  stats: { n: number; label: string; testId?: string }[];
  /** The "About this community" heading: h1 on the Community tab, h2 elsewhere. */
  heading?: "h1" | "h2";
  action?: { href: string; label: string } | null;
  /** The name the header shows (the business), so the two agree; the community's own name without it. */
  title?: string;
  /** The business address under the name (Settings → Account); nothing when the account has none. */
  address?: string | null;
}): ReactNode {
  const Heading = heading;
  const name = title?.trim() || community.name;
  return (
    <section className={`overflow-hidden ${card}`} aria-label="About this community">
      {community.cover_image_url?.startsWith("https://") ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={community.cover_image_url} alt={`${name} cover image`} data-testid="about-cover" decoding="async" className="aspect-video w-full bg-black/[0.04] object-cover" />
      ) : (
        <div data-testid="about-cover-fallback" className="h-20" style={{ background: `linear-gradient(135deg, ${color}, ${color}99)` }} />
      )}
      <div className="p-4">
        <Heading data-testid="about-heading" className="text-[13px] font-semibold tracking-wide text-[var(--text-soft)] uppercase">
          About this community
        </Heading>
        <p data-testid="about-title" className="mt-1 text-lg leading-snug font-bold">
          {name}
        </p>
        {address ? (
          <p data-testid="about-address" className="truncate text-[13px] text-[var(--muted)]">
            {address}
          </p>
        ) : null}
        {community.description ? <p className="mt-1 text-sm whitespace-pre-wrap text-[var(--muted)]">{community.description}</p> : null}
        <dl className="mt-4 grid divide-x divide-black/5 rounded-xl bg-black/[0.03] py-2.5 text-center" style={{ gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))` }}>
          {stats.map((s) => (
            <div key={s.label} data-testid={s.testId}>
              <dt className="sr-only">{s.label}</dt>
              <dd className="text-base font-bold tabular-nums">{compact(s.n)}</dd>
              <dd className="text-[13px] text-[var(--muted)]">{s.label}</dd>
            </div>
          ))}
        </dl>
        {action ? (
          <Link href={action.href} className="mt-3 flex h-11 items-center justify-center rounded-xl text-sm font-semibold ring-1 ring-black/10 hover:bg-black/[0.03]">
            {action.label}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

/** 1450 → "1.4k", like Skool's About card (the exact number is in the chips). */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${Math.floor(n / 100) / 10}k`.replace(".0k", "k");
  return `${Math.floor(n / 100_000) / 10}m`.replace(".0m", "m");
}
