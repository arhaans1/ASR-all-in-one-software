import type { BadgeEmblem, BadgeMaterial, BadgeShape, LevelBadgeDesign } from "./level-badges";

// The ready-made level badges as flat SVG paths in an 80×80 box (browser-safe; docs/COMMUNITY.md "Level badges"). Bevels
// are shaded facets rather than gradients, so a page can show many badges without ids that clash.

export type BadgePath = { d: string; fill: string; opacity?: number };
type Pt = readonly [number, number];
type Metal = { light: string; base: string; dark: string; face: string; ink: string };

const METALS: Record<BadgeMaterial, Metal> = {
  clay: { light: "#e3b79a", base: "#c08562", dark: "#8a5638", face: "#a96f4d", ink: "#fbeadf" },
  moss: { light: "#bfdc9a", base: "#83ad57", dark: "#4d7430", face: "#648f41", ink: "#f3fbe6" },
  copper: { light: "#f5bd96", base: "#d2804f", dark: "#8f4a26", face: "#b5653a", ink: "#fff0e4" },
  bronze: { light: "#f0c983", base: "#bf8638", dark: "#7a4f17", face: "#9a6a28", ink: "#fff4da" },
  steel: { light: "#cfd8e3", base: "#8696aa", dark: "#4c5a6d", face: "#66768b", ink: "#f4f8fc" },
  silver: { light: "#ffffff", base: "#c3ccd8", dark: "#7e8a9b", face: "#93a0b2", ink: "#ffffff" },
  jade: { light: "#9df0cd", base: "#2fb487", dark: "#0b6b4e", face: "#168f68", ink: "#eafff6" },
  sapphire: { light: "#a5cbff", base: "#3f7cf0", dark: "#16399a", face: "#2458c9", ink: "#edf4ff" },
  ruby: { light: "#ffb0b8", base: "#e2405a", dark: "#8a1230", face: "#b92544", ink: "#fff0f2" },
  amethyst: { light: "#dcbcff", base: "#9355ea", dark: "#4b1f96", face: "#7038c4", ink: "#f8f1ff" },
  gold: { light: "#fff0a8", base: "#f2b92d", dark: "#a86a08", face: "#d1910f", ink: "#fffbe6" },
  platinum: { light: "#ffffff", base: "#d5deea", dark: "#6f7f98", face: "#4a5b78", ink: "#ffffff" },
  diamond: { light: "#ffffff", base: "#9fe6ff", dark: "#3b9fd6", face: "#5cc4f0", ink: "#ffffff" },
};
/** What the ornaments (wings, laurels, crown, rays) are made of: gold from sapphire up, silver below. */
const TRIM: Record<"silver" | "gold", Metal> = { silver: METALS.silver, gold: METALS.gold };
const GILDED: BadgeMaterial[] = ["sapphire", "ruby", "amethyst", "gold", "platinum", "diamond"];

/** The number on a small badge: dark on the pale materials, so it stays easy to read. */
const NUMBER_INK: Partial<Record<BadgeMaterial, string>> = { silver: "#1f2a3c", diamond: "#08324f" };

const CX = 40;
const CY = 41;
const n2 = (n: number) => Number(n.toFixed(2));
const poly = (pts: readonly Pt[]) => `M${pts.map(([x, y]) => `${n2(x)} ${n2(y)}`).join("L")}Z`;
const polar = (r: number, deg: number, cx = CX, cy = CY): Pt => [cx + r * Math.cos((deg * Math.PI) / 180), cy + r * Math.sin((deg * Math.PI) / 180)];
const ring = (r: number, sides: number, turn: number) => Array.from({ length: sides }, (_, i) => polar(r, turn + (360 / sides) * i));
const scale = (pts: readonly Pt[], k: number): Pt[] => pts.map(([x, y]) => [CX + (x - CX) * k, CY + (y - CY) * k]);

function mix(a: string, b: string, t: number) {
  const at = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => Math.round(at(a, i) + (at(b, i) - at(a, i)) * t).toString(16).padStart(2, "0")).join("")}`;
}

const OUTLINES: Record<BadgeShape, Pt[]> = {
  disc: ring(23, 28, -90),
  hexagon: ring(25, 6, -90),
  octagon: ring(24.5, 8, -67.5),
  shield: [[40, 15], [50, 19], [62, 20], [61.5, 40], [57, 52], [49, 61], [40, 66], [31, 61], [23, 52], [18.5, 40], [18, 20], [30, 19]],
  star: Array.from({ length: 16 }, (_, i) => polar(i % 2 ? 21 : 27, -90 + 22.5 * i)),
  gem: [[27, 20], [40, 17], [53, 20], [64, 33], [58, 45], [40, 67], [22, 45], [16, 33]],
};

/** A bevelled rim and a faceted face, lit from the top left. */
function body(shape: BadgeShape, m: Metal): BadgePath[] {
  const outer = OUTLINES[shape];
  const inner = scale(outer, 0.8);
  const out: BadgePath[] = [{ d: poly(scale(outer, 1.07)), fill: m.dark }];
  const lit = (a: Pt, b: Pt) => {
    const mx = (a[0] + b[0]) / 2 - CX;
    const my = (a[1] + b[1]) / 2 - CY;
    const len = Math.hypot(mx, my) || 1;
    return (1 - (mx * -0.6 + my * -0.8) / len) / 2; // 0 facing the light, 1 away from it
  };
  outer.forEach((a, i) => {
    const b = outer[(i + 1) % outer.length]!;
    const t = lit(a, b);
    const fill = t < 0.5 ? mix(m.light, m.base, t * 2) : mix(m.base, m.dark, (t - 0.5) * 1.5);
    out.push({ d: poly([a, b, inner[(i + 1) % inner.length]!, inner[i]!]), fill });
  });
  inner.forEach((a, i) => {
    const b = inner[(i + 1) % inner.length]!;
    const t = lit(a, b);
    out.push({ d: poly([a, b, [CX, CY]]), fill: t < 0.5 ? mix(m.face, m.base, (0.5 - t) * 1.1) : mix(m.face, m.dark, (t - 0.5) * 0.8) });
  });
  return out;
}

/** The same shape in three pieces, for badges beside names: a page of comments shows dozens of them. */
function small(shape: BadgeShape, m: Metal): BadgePath[] {
  const o = OUTLINES[shape];
  return [
    { d: poly(scale(o, 1.08)), fill: m.dark },
    { d: poly(o), fill: mix(m.light, m.base, 0.35) },
    { d: poly(scale(o, 0.84)), fill: m.face },
  ];
}

/** The emblems, in a 24×24 box. */
const EMBLEMS: Record<BadgeEmblem, string> = {
  seed: "M12 3C16.5 7 18 11 18 14.2 18 18 15.4 21 12 21S6 18 6 14.2C6 11 7.5 7 12 3Z",
  sprout: "M11 21V13.500C6.5 13.5 3.5 10.8 3.5 6 8 6 11 8.2 12 11.2 13 7 16 4.5 20.5 4.5 20.5 9.8 17.5 12.5 13 12.500V21Z",
  leaf: "M20.5 3.500C21 13 17 19 9.5 19 8.3 19 7.2 18.7 6.3 18.300L4.8 21 3 20 5 16.500C3.5 9 9 4 20.5 3.500ZM7.3 15.600C9.5 12 12.5 9.5 16 8 11.5 8.8 8.2 11.2 7.3 15.600Z",
  spark: "M12 2L14.3 9.7 22 12 14.3 14.3 12 22 9.7 14.3 2 12 9.7 9.700Z",
  flame: "M12.5 2C13 6 18.5 8.5 18.5 14.5 18.5 18.7 15.6 22 12 22S5.5 18.7 5.5 14.700C5.5 11.7 7.2 9.7 8.5 8 8.9 9.7 9.7 10.6 10.7 11 10.2 7.7 10.7 4.5 12.5 2ZM12.2 13C10.7 14.5 9.5 15.6 9.5 17.4 9.5 18.9 10.6 20 12 20S14.5 18.9 14.5 17.400C14.5 15.8 13.2 14.8 12.2 13Z",
  bolt: "M14.5 2L5 13.500H11L9 22 19 9.800H12.700Z",
  compass: "M12 2A10 10 0 1 1 12 22 10 10 0 1 1 12 2ZM12 4.500A7.5 7.5 0 1 0 12 19.5 7.5 7.5 0 1 0 12 4.500ZM16.5 7.500L13.8 13.8 7.5 16.5 10.2 10.200Z",
  peak: "M1.5 20L9 6.5 12.2 12 14.5 8.5 22.5 20ZM9 10L7 13.7 9 13 10.8 13.500Z",
  wave: "M2 9C5 5 8 5 11 8S17 11 22 6.500V10.500C17.5 14.5 13.5 14 10.5 11S5 9.5 2 13ZM2 16C5 12 8 12.5 11 15S17 18 22 13.500V17.500C17.5 21.5 13.5 21 10.5 18S5 16.5 2 20Z",
  star: "M12 2L14.9 8.6 22 9.3 16.6 14 18.2 21 12 17.3 5.8 21 7.4 14 2 9.3 9.1 8.600Z",
  sun: "M12 7A5 5 0 1 1 12 17 5 5 0 1 1 12 7ZM11 1.500H13L12.7 5.200H11.300ZM11 22.500H13L12.7 18.800H11.300ZM1.5 11V13L5.2 12.700V11.300ZM22.5 11V13L18.8 12.700V11.300ZM4 5.400L5.4 4 7.8 6.8 6.8 7.800ZM20 5.400L18.6 4 16.2 6.8 17.2 7.800ZM4 18.600L5.4 20 7.8 17.2 6.8 16.200ZM20 18.600L18.6 20 16.2 17.2 17.2 16.200Z",
  feather: "M20.5 2.500C22 9 18.5 15.5 12 17H8.500L5 21.5 3.5 20.3 13.5 9.5 7 14.500C6.5 8.5 12 3 20.5 2.500Z",
  key: "M8 3A6 6 0 0 1 13.5 11.300L21.5 19.300V22H17.500V19.800H15.200V17.500H13L10.7 15.200A6 6 0 1 1 8 3ZM7 6A2 2 0 1 0 7 10 2 2 0 1 0 7 6Z",
  heart: "M12 21C5 16 2 12.5 2 8.5 2 5.4 4.3 3.5 7 3.5 9.2 3.5 11 4.7 12 6.5 13 4.7 14.8 3.5 17 3.5 19.7 3.5 22 5.4 22 8.5 22 12.5 19 16 12 21Z",
  trophy: "M7 3H17V5H21C21 9.5 19.2 12 16.2 12.4 15.5 13.9 14.4 14.9 13.2 15.300V18H16.500V21H7.500V18H10.800V15.300C9.6 14.9 8.5 13.9 7.8 12.4 4.8 12 3 9.5 3 5H7ZM7 7H5.100C5.3 8.7 6 9.8 7.1 10.200ZM17 7V10.200C18 9.8 18.7 8.7 18.9 7Z",
  crown: "M2.5 7L7.5 11 12 4 16.5 11 21.5 7 19.5 19H4.500Z",
  gem: "M7 3.500H17L22 9.5 12 21.5 2 9.500ZM8.5 9.500L12 17 15.5 9.500Z",
};

/** An emblem moved to the badge's middle at a size, as an SVG transform. */
export type BadgeEmblemArt = { d: string; fill: string; shade: string; transform: string; shadeTransform: string };

const mirror = (pts: readonly Pt[]): Pt[] => pts.map(([x, y]) => [CX * 2 - x, y]);

function wings(m: Metal): BadgePath[] {
  const feathers: Pt[][] = [
    [[26, 30], [12, 21], [1, 20], [6, 27], [15, 34], [25, 37]],
    [[25, 36], [12, 31], [3, 32], [8, 38], [17, 42], [25, 42]],
    [[26, 42], [14, 40], [7, 42], [12, 47], [20, 49], [27, 47]],
  ];
  return feathers.flatMap((f, i) => {
    const top: Pt[] = [f[0]!, f[1]!, f[2]!, [(f[0]![0] + f[5]![0]) / 2, (f[0]![1] + f[5]![1]) / 2]];
    const base = mix(m.base, m.dark, i * 0.18);
    return [f, mirror(f)].map((x): BadgePath => ({ d: poly(x), fill: base })).concat([top, mirror(top)].map((x): BadgePath => ({ d: poly(x), fill: mix(m.light, m.base, i * 0.25) })));
  });
}

function rays(m: Metal): BadgePath[] {
  return Array.from({ length: 16 }, (_, i) => {
    const a = -90 + 22.5 * i;
    return { d: poly([polar(20, a - 6), polar(i % 2 ? 33 : 38, a), polar(20, a + 6)]), fill: i % 2 ? m.base : m.light, opacity: 0.9 };
  });
}

function laurel(m: Metal): BadgePath[] {
  const out: BadgePath[] = [];
  for (let i = 0; i < 6; i++) {
    const a = 108 + i * 19; // up the left side from the bottom
    const [x, y] = polar(29.5, a);
    const tip = polar(35.5, a + 17);
    const side = polar(35, a + 3);
    const back = polar(28.5, a + 14);
    const leaf: Pt[] = [[x, y], side, tip, back];
    const half: Pt[] = [[x, y], side, tip];
    for (const f of [(p: readonly Pt[]) => [...p], mirror]) {
      out.push({ d: poly(f(leaf)), fill: m.dark }, { d: poly(f(half)), fill: i % 2 ? m.base : m.light });
    }
  }
  return out;
}

function crown(m: Metal): BadgePath[] {
  const y = 3;
  return [
    { d: poly([[28, y + 5], [34, y + 9], [40, y], [46, y + 9], [52, y + 5], [49.5, y + 16], [30.5, y + 16]]), fill: m.dark },
    { d: poly([[29.3, y + 7], [34.3, y + 10.6], [40, y + 2.4], [40, y + 15], [31.4, y + 15]]), fill: m.light },
    { d: poly([[50.7, y + 7], [45.7, y + 10.6], [40, y + 2.4], [40, y + 15], [48.6, y + 15]]), fill: m.base },
    { d: poly(ring(1.9, 8, 0).map(([px, py]): Pt => [px, py - CY + y + 11.2])), fill: "#e2405a" },
  ];
}

function studs(count: number, m: Metal): BadgePath[] {
  const at = count === 1 ? [0] : count === 2 ? [-5, 5] : [-8, 0, 8];
  return at.flatMap((dx) => {
    const dot = (r: number, fill: string): BadgePath => ({ d: poly(ring(r, 4, -90).map(([x, y]): Pt => [x + dx, y - CY + 70 - Math.abs(dx) * 0.25])), fill });
    return [dot(4.6, m.dark), dot(3.2, m.light)];
  });
}

/** Everything to draw for a design; `plain` leaves out the ornaments and the emblem (small badges with a number). */
export function levelBadgeArt(design: LevelBadgeDesign, plain = false): { paths: BadgePath[]; emblem: BadgeEmblemArt | null; ink: string; shade: string } {
  const m = METALS[design.material];
  if (plain) return { paths: small(design.shape, m), emblem: null, ink: NUMBER_INK[design.material] ?? m.ink, shade: m.dark };
  const trim = TRIM[GILDED.includes(design.material) ? "gold" : "silver"];
  const paths = [
    ...(design.rays ? rays(trim) : []),
    ...(design.wings ? wings(design.material === "diamond" ? METALS.platinum : trim) : []),
    ...(design.laurel ? laurel(trim) : []),
    ...body(design.shape, m),
    ...(design.crown ? crown(TRIM.gold) : []),
    ...(design.studs ? studs(design.studs, trim) : []),
  ];
  const k = 1.12;
  const lift = design.shape === "gem" || design.shape === "shield" ? 1 : 0;
  const place = (dy: number) => `translate(${n2(CX - 12 * k)} ${n2(CY - lift - 12 * k + dy)}) scale(${k})`;
  return { paths, emblem: { d: EMBLEMS[design.emblem], fill: m.ink, shade: m.dark, transform: place(0), shadeTransform: place(1.3) }, ink: m.ink, shade: m.dark };
}
