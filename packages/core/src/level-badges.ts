/**
 * The ready-made level badges (browser-safe; docs/COMMUNITY.md "Level badges"): 20 original designs that build up from
 * a clay seed to a crowned diamond. Each is a shape, a material (its colours), an emblem and ornaments, drawn as flat
 * SVG by the portal's LevelBadge, so there are no image files. A level without its own pick gets one by its place
 * among the levels: the first is the plainest, the last is always the grandest.
 */
export type BadgeShape = "disc" | "hexagon" | "shield" | "octagon" | "star" | "gem";
export type BadgeEmblem = "seed" | "sprout" | "leaf" | "spark" | "flame" | "bolt" | "compass" | "peak" | "wave" | "star" | "sun" | "feather" | "key" | "heart" | "trophy" | "crown" | "gem";
export type BadgeMaterial = "clay" | "moss" | "copper" | "bronze" | "steel" | "silver" | "jade" | "sapphire" | "ruby" | "amethyst" | "gold" | "platinum" | "diamond";
export type LevelBadgeDesign = {
  key: string;
  name: string;
  shape: BadgeShape;
  material: BadgeMaterial;
  emblem: BadgeEmblem;
  /** Studs round the rim (0 to 3), laurels, wings, rays and a crown: more of them the higher it goes. */
  studs?: 1 | 2 | 3;
  laurel?: boolean;
  wings?: boolean;
  rays?: boolean;
  crown?: boolean;
};

export const LEVEL_BADGES: readonly LevelBadgeDesign[] = [
  { key: "seed", name: "Clay seed", shape: "disc", material: "clay", emblem: "seed" },
  { key: "sprout", name: "Green sprout", shape: "disc", material: "moss", emblem: "sprout" },
  { key: "leaf", name: "Copper leaf", shape: "disc", material: "copper", emblem: "leaf", studs: 1 },
  { key: "spark", name: "Bronze spark", shape: "hexagon", material: "bronze", emblem: "spark" },
  { key: "flame", name: "Bronze flame", shape: "hexagon", material: "bronze", emblem: "flame", studs: 1 },
  { key: "bolt", name: "Steel bolt", shape: "hexagon", material: "steel", emblem: "bolt", studs: 1 },
  { key: "compass", name: "Steel compass", shape: "shield", material: "steel", emblem: "compass", studs: 1 },
  { key: "peak", name: "Silver peak", shape: "shield", material: "silver", emblem: "peak", studs: 2 },
  { key: "feather", name: "Silver feather", shape: "shield", material: "silver", emblem: "feather", laurel: true },
  { key: "wave", name: "Jade wave", shape: "octagon", material: "jade", emblem: "wave", studs: 2 },
  { key: "heart", name: "Jade heart", shape: "octagon", material: "jade", emblem: "heart", laurel: true },
  { key: "key", name: "Sapphire key", shape: "octagon", material: "sapphire", emblem: "key", laurel: true, studs: 2 },
  { key: "star", name: "Sapphire star", shape: "shield", material: "sapphire", emblem: "star", wings: true },
  { key: "ember", name: "Ruby flame", shape: "star", material: "ruby", emblem: "flame", studs: 2 },
  { key: "ruby_wings", name: "Ruby wings", shape: "shield", material: "ruby", emblem: "heart", wings: true, studs: 2 },
  { key: "sun", name: "Amethyst sun", shape: "star", material: "amethyst", emblem: "sun", rays: true },
  { key: "gold_trophy", name: "Gold trophy", shape: "shield", material: "gold", emblem: "trophy", laurel: true, studs: 3 },
  { key: "gold_crown", name: "Gold crown", shape: "octagon", material: "gold", emblem: "star", laurel: true, crown: true, rays: true },
  { key: "platinum", name: "Platinum wings", shape: "star", material: "platinum", emblem: "gem", wings: true, crown: true },
  { key: "diamond", name: "Diamond crown", shape: "gem", material: "diamond", emblem: "gem", wings: true, rays: true, crown: true, studs: 3 },
];
export const LEVEL_BADGE_KEYS = LEVEL_BADGES.map((b) => b.key) as [string, ...string[]];

/** The design a level shows: its own pick, or by its place (1 of `total`) among the levels. */
export function levelBadgeDesign(level: number, total: number, key?: string | null): LevelBadgeDesign {
  const own = key ? LEVEL_BADGES.find((b) => b.key === key) : undefined;
  if (own) return own;
  const n = Math.max(1, total);
  const at = n === 1 ? 0 : (Math.min(Math.max(level, 1), n) - 1) / (n - 1);
  return LEVEL_BADGES[Math.round(at * (LEVEL_BADGES.length - 1))]!;
}

/** What it takes to draw a level's badge anywhere in the portal (app.portal_level_looks). */
export type LevelLook = { level: number; name: string; icon: string | null; badge: string | null; badge_image_url: string | null };

/** "Level 2 · Explorer", or just "Level 2" when the level has no name of its own. */
export function levelLabel(level: number, name?: string | null) {
  const n = name?.trim();
  return n && n !== `Level ${level}` ? `Level ${level} · ${n}` : `Level ${level}`;
}
