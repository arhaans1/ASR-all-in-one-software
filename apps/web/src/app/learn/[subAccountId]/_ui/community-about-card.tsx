import { IntentLink as Link } from "@/components/intent-link";
import type { ReactNode } from "react";
import { card } from "./ui";

/**
 * The main community's About card on the right (Community and Members tabs), like Skool's: its cover image at 16:9 (the
 * brand gradient without one), name, description, a row of numbers and, on the Community tab, "See members".
 */
export function CommunityAboutCard({
  community,
  color,
  stats,
  heading = "h1",
  action,
}: {
  community: { name: string; description: string | null; cover_image_url?: string | null };
  color: string;
  stats: { n: number; label: string; testId?: string }[];
  /** h1 on the Community tab (its page title), h2 elsewhere. */
  heading?: "h1" | "h2";
  action?: { href: string; label: string } | null;
}): ReactNode {
  const Heading = heading;
  return (
    <section className={`overflow-hidden ${card}`} aria-label="About this community">
      {community.cover_image_url?.startsWith("https://") ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={community.cover_image_url} alt={`${community.name} cover image`} data-testid="about-cover" decoding="async" className="aspect-video w-full bg-black/[0.04] object-cover" />
      ) : (
        <div data-testid="about-cover-fallback" className="h-20" style={{ background: `linear-gradient(135deg, ${color}, ${color}99)` }} />
      )}
      <div className="p-4">
        <Heading className="text-lg leading-snug font-bold">{community.name}</Heading>
        {community.description ? <p className="mt-1 text-sm whitespace-pre-wrap text-black/60">{community.description}</p> : null}
        <dl className="mt-4 grid divide-x divide-black/5 rounded-xl bg-black/[0.03] py-2.5 text-center" style={{ gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))` }}>
          {stats.map((s) => (
            <div key={s.label} data-testid={s.testId}>
              <dt className="sr-only">{s.label}</dt>
              <dd className="text-base font-bold tabular-nums">{compact(s.n)}</dd>
              <dd className="text-[11px] text-black/50">{s.label}</dd>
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
