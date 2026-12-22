import type { NameBadge } from "@asr/core";
import { Award, CalendarCheck, Crown, Flame, Gem, Heart, Medal, MessageCircle, Rocket, Sparkles, Star, Target, ThumbsUp, Trophy, Zap, type LucideIcon } from "lucide-react";

/** The common badge icons by name. (Every Lucide icon would be too much for members' browsers.) */
const ICONS: Record<string, LucideIcon> = {
  award: Award,
  "calendar-check": CalendarCheck,
  crown: Crown,
  flame: Flame,
  gem: Gem,
  heart: Heart,
  medal: Medal,
  "message-circle": MessageCircle,
  rocket: Rocket,
  sparkles: Sparkles,
  star: Star,
  target: Target,
  "thumbs-up": ThumbsUp,
  trophy: Trophy,
  zap: Zap,
};

/**
 * A badge's picture (docs/COMMUNITY.md "Badges"): the team's own image, else its emoji or icon in the badge's colour.
 * Always decorative: the badge's name is written beside it or read out by what holds it. No state and no server
 * imports, so pages and client components both use it.
 */
export function BadgePicture({ badge, size, className = "" }: { badge: Pick<NameBadge, "icon" | "color" | "image_url">; size: number; className?: string }) {
  if (badge.image_url?.startsWith("https://"))
    return (
      // eslint-disable-next-line @next/next/no-img-element -- the team's own badge image
      <img src={badge.image_url} alt="" loading="lazy" decoding="async" width={size} height={size} data-badge-image className={`shrink-0 object-contain ${className}`} style={{ width: size, height: size }} />
    );
  const color = badge.color && /^#[0-9a-f]{6}$/i.test(badge.color) ? badge.color : "var(--primary, #4f46e5)";
  const icon = badge.icon?.trim();
  const emoji = icon && !/^[a-z0-9-]+$/.test(icon) ? icon.slice(0, 8) : null;
  const Icon = (icon && Object.hasOwn(ICONS, icon) ? ICONS[icon] : null) ?? Award;
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full leading-none ${className}`}
      style={{ width: size, height: size, color, backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)`, fontSize: size * 0.58 }}
    >
      {emoji ?? <Icon style={{ width: size * 0.62, height: size * 0.62 }} />}
    </span>
  );
}
