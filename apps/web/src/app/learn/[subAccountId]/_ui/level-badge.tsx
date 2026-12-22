import { levelBadgeArt } from "@asr/core/level-badge-art";
import { levelBadgeDesign, levelLabel, type LevelLook } from "@asr/core/level-badges";

/**
 * A level's badge (docs/COMMUNITY.md "Level badges"): the team's own image, else its ready-made design (its pick, or by
 * its place among the levels). Small ones (beside names, on photos) show the level's number instead of the emblem.
 * No state and no server imports, so pages and client components both use it.
 */
export function LevelBadge({
  level,
  look,
  total,
  size = 20,
  className = "",
  decorative = false,
}: {
  level: number;
  look?: Pick<LevelLook, "name" | "badge" | "badge_image_url"> | null;
  /** How many levels there are. */
  total: number;
  /** Pixels; under 40 it's the numbered version. */
  size?: number;
  className?: string;
  /** The level is written right beside it: nothing for screen readers to say twice. */
  decorative?: boolean;
}) {
  const label = levelLabel(level, look?.name);
  const a11y = decorative ? ({ "aria-hidden": true } as const) : ({ role: "img", "aria-label": label } as const);
  if (look?.badge_image_url?.startsWith("https://"))
    return (
      // eslint-disable-next-line @next/next/no-img-element -- the team's own badge image
      <img src={look.badge_image_url} alt={decorative ? "" : label} title={label} data-level-badge={level} loading="lazy" decoding="async" width={size} height={size} className={`shrink-0 object-contain ${className}`} style={{ width: size, height: size }} />
    );
  const small = size < 40;
  const art = levelBadgeArt(levelBadgeDesign(level, total, look?.badge), small);
  return (
    <span {...a11y} title={label} data-level-badge={level} className={`inline-flex shrink-0 ${className}`} style={{ width: size, height: size }}>
      <svg viewBox={small ? "11 12 58 58" : "0 0 80 80"} width={size} height={size} aria-hidden="true" focusable="false">
        {art.paths.map((p, i) => (
          <path key={i} d={p.d} fill={p.fill} opacity={p.opacity} />
        ))}
        {art.emblem ? (
          <>
            <path d={art.emblem.d} fill={art.emblem.shade} fillRule="evenodd" transform={art.emblem.shadeTransform} />
            <path d={art.emblem.d} fill={art.emblem.fill} fillRule="evenodd" transform={art.emblem.transform} />
          </>
        ) : (
          <text x="40" y="42" textAnchor="middle" dominantBaseline="central" fontSize={level > 9 ? 25 : 30} fontWeight="800" fill={art.ink}>
            {level}
          </text>
        )}
      </svg>
    </span>
  );
}

/** A member's level badge beside their name (posts, comments, lists); nothing for the team, who have no level. */
export function MemberLevel({ level, looks, className }: { level: number | null | undefined; looks: LevelLook[]; className?: string }) {
  if (!level) return null;
  return <LevelBadge level={level} look={looks.find((l) => l.level === level)} total={looks.length} size={20} className={className} />;
}
