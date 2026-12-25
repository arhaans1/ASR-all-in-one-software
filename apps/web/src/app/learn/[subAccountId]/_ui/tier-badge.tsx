import type { TierBadge as Badge } from "@asr/core";
import { NamedIcon } from "./icon";
import { inkOf } from "./ink";

/**
 * A member's tier next to their name (docs/COMMUNITY.md "Tiers"): the badge label in the tier's colour (or its image),
 * on post cards, comments, the directory, profiles, the leaderboard, chats and event attendees.
 */
export function TierBadge({ badge, className = "" }: { badge: Badge | null | undefined; className?: string }) {
  if (!badge) return null;
  const color = badge.color && /^#[0-9a-f]{6}$/i.test(badge.color) ? badge.color : null;
  return (
    <span
      data-tier-badge
      title={`${badge.name} tier`}
      className={`inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full px-1.5 text-[13px] leading-none font-semibold ${color ? "" : "bg-[var(--primary-soft)] text-[var(--primary-ink)]"} ${className}`}
      style={color ? { color: inkOf(color), backgroundColor: `${color}1f`, boxShadow: `inset 0 0 0 1px ${color}40` } : undefined}
    >
      {badge.image_url?.startsWith("https://") ? (
        // eslint-disable-next-line @next/next/no-img-element -- the team's own badge image
        <img src={badge.image_url} alt="" loading="lazy" className="size-3.5 rounded-full object-cover" />
      ) : (
        <NamedIcon name={badge.icon} className="size-3" />
      )}
      <span className="max-w-[8rem] truncate">{badge.label}</span>
    </span>
  );
}
