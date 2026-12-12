import type OpenAI from "openai";
import { loadOpenAI, loadSharp } from "../lazy-modules";
import { z } from "zod";
import type { ImageKind, MediaFolder } from "../media-client";
import type { adCopySchema, CamInputs } from "./cam";

/**
 * Image generators, PR C (docs/AI-GENERATORS.md): product mockups, LMS banners and Meta image ads.
 * The inventory is built from the inputs (exact titles, never invented); a model writes one prompt
 * per image from the skill; each image is generated, fitted to its exact pixels (Lanczos, cover
 * then centre crop, never stretched), checked by a vision model and repaired up to twice.
 */

export { IMAGE_KINDS, isImageKind, MEDIA_FOLDER_LABELS, MEDIA_FOLDERS, type ImageKind, type MediaFolder } from "../media-client";
export const AD_RATIOS = {
  "1x1": { w: 1080, h: 1080, label: "1:1" },
  "4x5": { w: 1080, h: 1350, label: "4:5" },
  "9x16": { w: 1080, h: 1920, label: "9:16" },
} as const;
export type AdRatio = keyof typeof AD_RATIOS;

export const MAX_REPAIRS = 2;

/**
 * Meta Stories and Reels cover the top 14% (profile name) and the bottom 20% (caption, CTA button) of a 9:16 ad,
 * and the edges. Key text must stay inside; the background can run underneath.
 */
export const STORY_SAFE = { top: 0.14, bottom: 0.2, side: 0.06 } as const;
/** Extra tries for a 9:16 that puts text in those areas, before it is shrunk into the safe area instead. */
export const SAFE_ZONE_RETRIES = 2;
export const isStoryItem = (item: Pick<ImageItem, "key">) => item.key.endsWith(":9x16");
const SAFE_ZONE_FIX =
  "Safe zone: move every word, the price and the CTA button into the middle band; the top 15% and bottom 25% must be background only, and keep 13% clear at the left and right edges";

export type ImageItem = {
  /** Also the asset's role tag: module_box:1, bonus_box:2, mega_bundle, lms_banner:course, lms_banner:module:3, ad:2:4x5. */
  key: string;
  label: string;
  /** The exact title the image must show. */
  title: string;
  /** Other exact text (ads: on-image copy). */
  text: string[];
  folder: MediaFolder;
  w: number;
  h: number;
  /** Flat designs get the real logo placed on top afterwards; 3D boxes get it as a reference. */
  flat: boolean;
  /** Other items in this job, or: logo, coach, bundle, mockup_master, layout. */
  refs: string[];
  status: "pending" | "batched" | "raw" | "done" | "flagged";
  repairs: number;
  issues: string[];
  prompt?: string;
  note?: string;
  hq?: boolean;
  path?: string;
  rawPath?: string;
  quality?: "medium" | "high";
  assetId?: string;
  /** 9:16 only: tries used on the safe-zone check, and whether the design was shrunk into the safe area. */
  safeRetries?: number;
  safeFit?: boolean;
};

type AdConcept = z.infer<typeof adCopySchema>["concepts"][number];

/** What each image generator makes. The four standard inclusions get no box and no banner. */
export function buildInventory(kind: ImageKind, inputs: CamInputs, concepts: AdConcept[] = []): ImageItem[] {
  const base = { text: [] as string[], status: "pending" as const, repairs: 0, issues: [] as string[] };
  if (kind === "mockups") {
    const boxes: ImageItem[] = [
      ...inputs.modules.map((title, i) => ({ ...base, key: `module_box:${i + 1}`, label: `Module ${i + 1}`, title, folder: "product_boxes" as const, w: 1024, h: 1536, flat: false, refs: i === 0 ? ["logo"] : ["module_box:1", "logo"] })),
      ...inputs.bonuses.map((b, i) => ({ ...base, key: `bonus_box:${i + 1}`, label: `Bonus ${i + 1}`, title: b.title, folder: "product_boxes" as const, w: 1024, h: 1536, flat: false, refs: ["module_box:1", "logo"] })),
    ];
    const bundle: ImageItem = { ...base, key: "mega_bundle", label: "Mega bundle", title: inputs.courseName, folder: "product_boxes", w: 1536, h: 768, flat: false, refs: ["module_box:1", "logo", "layout"] };
    return [...boxes, bundle];
  }
  if (kind === "lms_banners") {
    const banner = (key: string, label: string, title: string, master: boolean): ImageItem => ({ ...base, key, label, title, folder: "lms_banners", w: 1280, h: 720, flat: true, refs: master ? ["mockup_master"] : ["lms_banner:course", "mockup_master"] });
    return [
      banner("lms_banner:course", "Course banner", inputs.courseName, true),
      ...inputs.modules.map((t, i) => banner(`lms_banner:module:${i + 1}`, `Module ${i + 1} banner`, t, false)),
      ...inputs.bonuses.map((b, i) => banner(`lms_banner:bonus:${i + 1}`, `Bonus ${i + 1} banner`, b.title, false)),
    ];
  }
  return concepts.flatMap((c, i) =>
    (Object.keys(AD_RATIOS) as AdRatio[]).map((r) => {
      const o = c.onImage;
      const text = [o.preheadline, o.sub, ...o.bullets, `${o.course} ${o.price}`.trim(), o.cta, o.noLine, o.evenIf].filter((x) => x && x.trim());
      return { ...base, key: `ad:${i + 1}:${r}`, label: `Ad ${i + 1} (${c.angle}) ${AD_RATIOS[r].label}`, title: o.headline, text, folder: "image_ads" as const, w: AD_RATIOS[r].w, h: AD_RATIOS[r].h, flat: true, refs: r === "1x1" ? ["coach", "bundle"] : [`ad:${i + 1}:1x1`, "coach", "bundle"] };
    }),
  );
}

// ── Sizes ─────────────────────────────────────────────────────────────────────────────────
const XAI_RATIOS = ["1:1", "3:4", "4:3", "9:16", "16:9"];
const OPENAI_FIXED = ["1024x1024", "1536x1024", "1024x1536"];
const ratioOf = (s: string, sep: string) => {
  const [a, b] = s.split(sep).map(Number);
  return a! / b!;
};
const nearest = (options: string[], sep: string, target: number) => options.reduce((best, o) => (Math.abs(Math.log(ratioOf(o, sep) / target)) < Math.abs(Math.log(ratioOf(best, sep) / target)) ? o : best));
const up16 = (n: number) => Math.ceil(n / 16) * 16;

/**
 * What to ask the provider for, closest to the target: GPT Image 2 models take any WIDTHxHEIGHT
 * (multiples of 16, aspect 1:3 to 3:1), so 4:5 and 1280x720 are native; older OpenAI models get the
 * nearest standard size; xAI gets the nearest aspect ratio. fitExact does the rest.
 */
export function sizeFor(provider: string, model: string, w: number, h: number): { size?: string; aspectRatio?: string } {
  const target = w / h;
  if (provider === "openai") {
    if (/^gpt-image-2/.test(model)) {
      let gw = up16(w);
      let gh = up16(h);
      if (gw * gh < 655_360) {
        const k = Math.sqrt(655_360 / (gw * gh));
        gw = up16(gw * k);
        gh = up16(gh * k);
      }
      return { size: `${gw}x${gh}` };
    }
    return { size: nearest(OPENAI_FIXED, "x", target) };
  }
  return { aspectRatio: nearest(XAI_RATIOS, ":", target) };
}

/** Exactly w x h: Lanczos resize to cover, then centre crop. Never stretched. */
export async function fitExact(data: Buffer, w: number, h: number): Promise<Buffer> {
  const sharp = await loadSharp();
  return sharp(data).resize(w, h, { fit: "cover", position: "centre", kernel: "lanczos3" }).png().toBuffer();
}

/** Where the real logo goes on a flat design (9:16 keeps it below the top 14%). */
export function logoBox(w: number, h: number) {
  const tall = h / w > 1.6;
  return { left: Math.round(w * 0.05), top: Math.round(h * (tall ? 0.155 : 0.045)), maxW: Math.round(w * (tall ? 0.26 : 0.2)), maxH: Math.round(h * (tall ? 0.06 : 0.11)) };
}
export async function placeLogo(image: Buffer, logo: Buffer, w: number, h: number): Promise<Buffer> {
  const b = logoBox(w, h);
  const sharp = await loadSharp();
  const mark = await sharp(logo).resize(b.maxW, b.maxH, { fit: "inside", kernel: "lanczos3" }).png().toBuffer();
  return sharp(image).composite([{ input: mark, left: b.left, top: b.top }]).png().toBuffer();
}
/**
 * Last resort for a 9:16 that keeps putting text where Stories and Reels cover it: the whole design (logo included)
 * is scaled down into the safe area, over a blurred, darker copy of itself that fills the covered bands.
 */
export async function fitSafeZone(image: Buffer, w: number, h: number): Promise<Buffer> {
  const top = Math.ceil(h * STORY_SAFE.top);
  const band = h - top - Math.ceil(h * STORY_SAFE.bottom);
  const scale = Math.min(band / h, (w - 2 * Math.ceil(w * STORY_SAFE.side)) / w);
  const iw = Math.floor(w * scale);
  const ih = Math.floor(h * scale);
  const sharp = await loadSharp();
  const bg = await sharp(image).resize(w, h, { fit: "cover" }).blur(40).modulate({ brightness: 0.75 }).png().toBuffer();
  const fg = await sharp(image).resize(iw, ih, { fit: "fill", kernel: "lanczos3" }).png().toBuffer();
  return sharp(bg).composite([{ input: fg, left: Math.round((w - iw) / 2), top: top + Math.floor((band - ih) / 2) }]).png().toBuffer();
}

/**
 * Product boxes and the mega bundle are drawn on a plain background; this makes it transparent so they sit on any
 * page or pop-up without a white box. Flood fill from the edges (only colour joined to the edge goes, so white on
 * the box itself stays), with a soft, de-fringed edge. Leaves the image alone when the edges aren't one plain colour
 * or the fill would take nearly everything. With trim, the empty margin is cut down to a small even border.
 */
export async function cutoutBackground(data: Buffer, opts: { trim?: boolean } = {}): Promise<{ data: Buffer; width: number; height: number; cut: boolean }> {
  const sharp = await loadSharp();
  const { data: px, info } = await sharp(data).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const n = w * h;
  const edge: number[] = [];
  for (let x = 0; x < w; x++) edge.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) edge.push(y * w, y * w + w - 1);
  const already = edge.filter((i) => px[i * 4 + 3]! < 16).length / edge.length > 0.5;
  let cut = already;
  if (!already) {
    const med = (c: number) => {
      const v = edge.map((i) => px[i * 4 + c]!).sort((a, b) => a - b);
      return v[v.length >> 1]!;
    };
    const bg = [med(0), med(1), med(2)];
    const TOL = 26;
    const diff = (i: number) => Math.max(Math.abs(px[i * 4]! - bg[0]!), Math.abs(px[i * 4 + 1]! - bg[1]!), Math.abs(px[i * 4 + 2]! - bg[2]!));
    if (edge.filter((i) => diff(i) <= TOL).length / edge.length >= 0.6) {
      const seen = new Uint8Array(n);
      const stack = new Int32Array(n);
      let top = 0;
      for (const i of edge) if (!seen[i] && diff(i) <= TOL) (seen[i] = 1), (stack[top++] = i);
      let filled = top;
      while (top) {
        const i = stack[--top]!;
        const x = i % w;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
          if (j < 0 || j >= n || seen[j] || diff(j) > TOL) continue;
          seen[j] = 1;
          stack[top++] = j;
          filled++;
        }
      }
      if (filled / n < 0.97) {
        cut = true;
        for (let i = 0; i < n; i++) {
          if (seen[i]) {
            px[i * 4 + 3] = 0;
            continue;
          }
          const x = i % w;
          const touches = (x > 0 && seen[i - 1]) || (x < w - 1 && seen[i + 1]) || (i >= w && seen[i - w]) || (i + w < n && seen[i + w]);
          const d = diff(i);
          if (!touches || d >= 2 * TOL) continue;
          // Edge pixel: part background. Keep the rest and take the background's colour back out of it.
          const a = Math.max(0.25, (d - TOL) / TOL);
          for (let c = 0; c < 3; c++) px[i * 4 + c] = Math.max(0, Math.min(255, Math.round((px[i * 4 + c]! - bg[c]! * (1 - a)) / a)));
          px[i * 4 + 3] = Math.round(px[i * 4 + 3]! * a);
        }
      }
    }
  }
  let img = sharp(px, { raw: { width: w, height: h, channels: 4 } });
  let out = { width: w, height: h };
  if (opts.trim && cut) {
    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (px[(y * w + x) * 4 + 3]! > 8) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
    if (x1 >= x0) {
      const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.02);
      const left = Math.max(0, x0 - pad);
      const topY = Math.max(0, y0 - pad);
      out = { width: Math.min(w, x1 + pad + 1) - left, height: Math.min(h, y1 + pad + 1) - topY };
      img = sharp(await img.png().toBuffer()).extract({ left, top: topY, ...out });
    }
  }
  return { data: await img.png().toBuffer(), ...out, cut };
}

/** A small JPEG for the vision check (cheaper tokens); see-through parts show as white. */
export const thumb = async (data: Buffer, max = 768) => (await (await loadSharp())(data).flatten({ background: "#ffffff" }).resize(max, max, { fit: "inside" }).jpeg({ quality: 80 }).toBuffer()).toString("base64");
export async function dimensions(data: Buffer) {
  const m = await (await loadSharp())(data).metadata();
  return { width: m.width ?? 0, height: m.height ?? 0 };
}

// ── Prompts ───────────────────────────────────────────────────────────────────────────────
const RULES: Record<ImageKind, string> = {
  mockups: [
    "PRODUCT BOXES: one 3D digital product box per image, portrait, the whole box visible, isolated on a plain solid pure white (#FFFFFF) background: no floor, no ground shadow, no reflection, no scenery (the background is removed afterwards so the box sits on any page).",
    "The box face shows the exact title and its label (Module N or Bonus), the real logo from the reference image, and a cover graphic specific to that item.",
    "Every box after the first matches the first (master) box: same box shape, angle, lighting, typography and colour system; only the title, label and cover graphic change.",
    "MEGA BUNDLE: wide image, one foreground row of upright boxes standing on a shared baseline, devices (laptop, tablet, phone) behind them showing the course, composition taken from the skill's layout reference only, isolated on the same plain solid pure white (#FFFFFF) background with no floor, ground shadow, reflection or scenery (it is cut out afterwards).",
    "Never add prices, badges, people or extra words.",
  ].join("\n"),
  lms_banners: [
    "LMS BANNERS: flat 16:9 course-platform banners (1280x720). One for the course, one per module, one per bonus.",
    "Show the exact title large and readable, with a visual tied to the topic, in the style and colours of the accepted product box (reference).",
    "No prices, no buttons, no calls to action. Leave the top-left corner empty (about 20% wide, 12% tall): the real logo is placed there afterwards. Draw no logo.",
    "Every banner after the first matches the course banner's layout and type system.",
  ].join("\n"),
  image_ads: [
    "META IMAGE ADS: each concept is designed three times, recomposed for 1:1 (1080x1080), 4:5 (1080x1350) and 9:16 (1080x1920). Never a crop of the square: rearrange the layout for each shape.",
    "Show the exact on-image copy: the headline, then the other lines given, the course name and price, and one CTA. Spell every word exactly as given.",
    "On 9:16 (Meta Stories and Reels) the top 15% and the bottom 25% are background only: no words, price, button, logo or face there, and keep 13% clear at the left and right edges. Stack the headline, the other lines, the price and the CTA inside the middle band; the background may run into the top and bottom.",
    "If a coach photo is given, keep the person's likeness exactly (face, age, skin tone); never invent a face. With no coach photo, show no person.",
    "Use the accepted mockups or bundle (reference) for the product. Leave the top-left area empty for the real logo (placed afterwards); draw no logo.",
  ].join("\n"),
};

export const planSchema = z.object({
  style: z.string().min(10).max(5000),
  prompts: z.array(z.object({ key: z.string(), prompt: z.string().min(10).max(6000) })).min(1),
});

/** One planning call (with the cached skill): a shared style plus one prompt per image. */
export function planPrompt(kind: ImageKind, items: ImageItem[], inputs: CamInputs, has: { coach: boolean; bundle: boolean; layout: boolean }) {
  const list = items.map((i) => `- ${i.key}: ${i.label}. Exact title: "${i.title}"${i.text.length ? `. Other exact text: ${i.text.map((t) => `"${t}"`).join(", ")}` : ""}. ${i.w}x${i.h}.`).join("\n");
  return [
    `Plan the images for "${inputs.courseName}"${inputs.umName ? ` (method: ${inputs.umName})` : ""}, following the skill.`,
    `Brand colours: ${inputs.brandColors.join(", ") || "choose from the logo"}. Fonts: ${inputs.fonts || "clean, bold sans-serif"}.`,
    `Coach photo available: ${has.coach ? "yes" : "no"}. Accepted mega bundle available: ${has.bundle ? "yes" : "no"}. Layout reference: ${has.layout ? "yes" : "no"}.`,
    RULES[kind],
    "Write one shared visual style (palette, type, lighting, background) and one detailed image prompt per item. Put each item's exact text in its prompt in double quotes.",
    `ITEMS:\n${list}`,
    'Reply with JSON only: {"style": "...", "prompts": [{"key": "<item key>", "prompt": "..."}]}',
  ].join("\n\n");
}

export function imagePrompt(item: ImageItem, kind: ImageKind, style: string) {
  const exact = [`Exact title, spelled exactly: "${item.title}"`, ...item.text.map((t) => `Exact text: "${t}"`)].join("\n");
  const fixes = item.issues.length ? `\nFix these problems from the last attempt: ${item.issues.join("; ")}` : "";
  const note = item.note ? `\nThe client asked: ${item.note}` : "";
  const story = isStoryItem(item)
    ? "\n\nTHIS IMAGE IS 9:16 FOR META STORIES AND REELS. Their interface covers the top and bottom of the screen, so: the top 15% and the bottom 25% of the image hold only background (colour, texture or the scene continuing), with no words, no price, no button, no logo and no face. Every line of text, the price and the CTA button sit in the middle band, at least 13% in from the left and right edges, with the CTA as the last element of that band. Leave a clear spot at the top-left of the middle band for the logo."
    : "";
  return `${style}\n\n${item.prompt ?? item.label}\n\n${exact}\n\n${RULES[kind]}${story}${fixes}${note}`;
}

export const qaSchema = z.object({
  pass: z.boolean(),
  issues: z.array(z.string()).max(10).default([]),
  /** 9:16 only: false when text, the price, the CTA, the logo or a face sits where Stories/Reels cover it. */
  safe_zone: z.boolean().optional(),
});

export function qaPrompt(item: ImageItem, kind: ImageKind, has: { logo: boolean; master: boolean }) {
  return [
    `Check image 1 (${item.label}, ${item.w}x${item.h}) before it goes to the client. Fail it if any of these is true:`,
    `- The title is not exactly "${item.title}" (misspelt, missing, cut off, extra garbled text).`,
    item.text.length ? `- Any of this text is wrong or missing: ${item.text.map((t) => `"${t}"`).join(", ")}.` : "",
    has.logo ? (item.flat ? "- Something overlaps or hides the logo in the top-left (image 2 is the real logo), or a second, made-up logo appears." : "- The logo on the box is missing or doesn't match image 2.") : "",
    has.master ? `- It doesn't match the style, colours and type of image ${has.logo ? 3 : 2} (the accepted master).` : "",
    "- Visible artifacts: warped faces or hands, melted letters, duplicated or cut-off products.",
    kind === "lms_banners" ? "- It shows a price, a button or a call to action." : "",
    isStoryItem(item)
      ? `- Safe zone (Meta Stories and Reels): any word, the price, the CTA button, the logo or a face sits in the top 14% (above y=${Math.round(item.h * STORY_SAFE.top)}px), the bottom 20% (below y=${Math.round(item.h * (1 - STORY_SAFE.bottom))}px) or within 6% of the left or right edge. Background, scenery and the coach's body may run into those areas.`
      : "",
    isStoryItem(item)
      ? 'Reply with JSON only: {"pass": true|false, "safe_zone": true|false, "issues": ["short, specific fix", ...]}. "safe_zone" is false only for the safe-zone problem above; say where the text is in the issue.'
      : 'Reply with JSON only: {"pass": true|false, "issues": ["short, specific fix", ...]}',
  ]
    .filter(Boolean)
    .join("\n");
}

// ── Storage (server; background jobs without a user) ────────────────────────────────────
export type MediaStorage = {
  put(path: string, data: Buffer, mime: string): Promise<void>;
  /** A media path, or an https URL (logo, coach photo). */
  get(pathOrUrl: string): Promise<Buffer>;
  publicUrl(path: string): string;
  skillAssets(prefix: string): Promise<string[]>;
  skillAsset(path: string): Promise<Buffer>;
  signSkillAsset(path: string): Promise<string>;
};
export const MEDIA_BUCKET = "media";
export const mediaPublicUrl = (path: string, base = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "") =>
  `${base.replace(/\/+$/, "")}/storage/v1/object/public/${MEDIA_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`;

const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|\d+\.\d+\.\d+\.\d+|\[.*\])$/i;
/** Only public https images, up to 15 MB. */
export async function fetchPublicImage(url: string, f: typeof fetch = fetch): Promise<Buffer> {
  const u = new URL(url);
  if (u.protocol !== "https:" || PRIVATE_HOST.test(u.hostname)) throw new Error("Use a public https image link.");
  const res = await f(u, { signal: AbortSignal.timeout(30_000), redirect: "follow" });
  if (!res.ok || !/^image\//.test(res.headers.get("content-type") ?? "")) throw new Error(`Couldn't load the image at ${u.hostname}.`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) throw new Error("That image is over 15 MB.");
  return buf;
}

/** Storage with the server key (SUPABASE_SECRET_KEY), used only by the job runner. */
export function serverMediaStorage(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): MediaStorage {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = env.SUPABASE_SECRET_KEY ?? "";
  const need = () => {
    if (!base || !key) throw new Error("SUPABASE_SECRET_KEY is not set");
  };
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  const auth = () => ({ apikey: key, authorization: `Bearer ${key}` });
  /** Skill paths are stored as ai-skills/{slug}/v{n}/…; inside the ai-skills bucket the key has no bucket name. */
  const skillKey = (p: string) => p.replace(/^\/*ai-skills\//, "");
  return {
    async put(path, data, mime) {
      need();
      const res = await f(`${base}/storage/v1/object/${MEDIA_BUCKET}/${enc(path)}`, { method: "POST", headers: { ...auth(), "content-type": mime, "x-upsert": "true" }, body: new Uint8Array(data), signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`Storage upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    },
    async get(p) {
      if (/^https:\/\//.test(p)) return fetchPublicImage(p, f);
      const res = await f(mediaPublicUrl(p, base), { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`Couldn't read ${p} (${res.status})`);
      return Buffer.from(await res.arrayBuffer());
    },
    publicUrl: (p) => mediaPublicUrl(p, base),
    async skillAssets(prefix) {
      need();
      const res = await f(`${base}/storage/v1/object/list/ai-skills`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ prefix: skillKey(prefix), limit: 200 }) });
      if (!res.ok) return [];
      const rows = (await res.json()) as { name: string; id: string | null }[];
      const files = rows.filter((r) => r.id).map((r) => `${prefix.replace(/\/$/, "")}/${r.name}`);
      const dirs = rows.filter((r) => !r.id).map((r) => `${prefix.replace(/\/$/, "")}/${r.name}/`);
      for (const d of dirs.slice(0, 10)) files.push(...(await this.skillAssets(d)));
      return files;
    },
    async skillAsset(p) {
      need();
      const res = await f(`${base}/storage/v1/object/ai-skills/${enc(skillKey(p))}`, { headers: auth() });
      if (!res.ok) throw new Error(`Couldn't read skill file ${p}`);
      return Buffer.from(await res.arrayBuffer());
    },
    async signSkillAsset(p) {
      need();
      const res = await f(`${base}/storage/v1/object/sign/ai-skills/${enc(skillKey(p))}`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ expiresIn: 60 * 60 * 48 }) });
      if (!res.ok) throw new Error(`Couldn't sign skill file ${p}`);
      return `${base}/storage/v1${((await res.json()) as { signedURL: string }).signedURL}`;
    },
  };
}

// ── OpenAI Batch (half price, results within 24 hours) ──────────────────────────────────
export type ImageBatchEndpoint = "/v1/images/generations" | "/v1/images/edits";
export type BatchClient = {
  submit(endpoint: ImageBatchEndpoint, lines: { custom_id: string; body: Record<string, unknown> }[]): Promise<string>;
  status(id: string): Promise<{ status: string; outputFileId: string | null; errorFileId: string | null }>;
  file(id: string): Promise<string>;
};
/** OpenAI Batch with this client, or with a client made on first use (the SDK loads only then). */
export function openAiBatchClient(clientOrMake: OpenAI | (() => Promise<OpenAI>)): BatchClient {
  let made: Promise<OpenAI> | null = null;
  const get = () => (typeof clientOrMake === "function" ? (made ??= clientOrMake()) : Promise.resolve(clientOrMake));
  return {
    async submit(endpoint, lines) {
      const client = await get();
      const { toFile } = await loadOpenAI();
      const jsonl = lines.map((l) => JSON.stringify({ custom_id: l.custom_id, method: "POST", url: endpoint, body: l.body })).join("\n");
      const file = await client.files.create({ file: await toFile(Buffer.from(jsonl), "images.jsonl", { type: "application/jsonl" }), purpose: "batch" });
      const batch = await client.batches.create({ input_file_id: file.id, endpoint, completion_window: "24h" });
      return batch.id;
    },
    async status(id) {
      const b = await (await get()).batches.retrieve(id);
      return { status: b.status, outputFileId: b.output_file_id ?? null, errorFileId: b.error_file_id ?? null };
    },
    async file(id) {
      return (await (await get()).files.content(id)).text();
    },
  };
}

/** Results from a batch output file: custom_id → base64 image (or null when that request failed). */
export function parseBatchOutput(jsonl: string): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as { custom_id: string; response?: { status_code?: number; body?: { data?: { b64_json?: string }[] } } };
      out.set(r.custom_id, r.response?.status_code === 200 ? (r.response.body?.data?.[0]?.b64_json ?? null) : null);
    } catch {
      /* skip a malformed line */
    }
  }
  return out;
}

// ── The image job (one image per step; progress saved after each) ───────────────────────
export type FunnelAsset = { id: string; role: string | null; path: string; storage?: string; folder: string; name: string; width: number | null; height: number | null };
export type ImageRunner = {
  jobId: string;
  kind: ImageKind;
  subAccountId: string;
  inputs: CamInputs;
  state: Record<string, unknown>;
  feedback: string | null;
  deadline: number;
  batchRequested: boolean;
  imageRoute: { provider: string; model: string };
  skillPrefix: string | null;
  storage: MediaStorage;
  save(): Promise<void>;
  blocked(): boolean;
  /** A JSON answer from the copy (planning) or vision_qa model, usage recorded. */
  json<T>(jobType: "copy" | "vision_qa", schema: z.ZodType<T>, prompt: string, images?: { b64: string; mime: string }[]): Promise<T>;
  /** One image from the routed provider, usage recorded. */
  image(req: { prompt: string; w: number; h: number; quality: "medium" | "high"; references: { data: Buffer; mime: string }[] }): Promise<Buffer>;
  assets(): Promise<FunnelAsset[]>;
  approvedAdConcepts(): Promise<AdConcept[] | null>;
  saveAsset(item: ImageItem, path: string, size: number, hq: boolean, dims?: { width: number; height: number }): Promise<string>;
  finish(status: "needs_review" | "completed", output: Record<string, unknown>): Promise<void>;
  wait(seconds: number): Promise<void>;
  batch: BatchClient | null;
  recordBatchImages(count: number): Promise<void>;
};

export class ImageJobStop extends Error {}
const STEP_SECONDS = 100;
const mimeOf = (buf: Buffer) => (buf[0] === 0xff ? "image/jpeg" : buf[0] === 0x52 ? "image/webp" : "image/png");

export async function runImageJob(r: ImageRunner): Promise<"finished" | "paused" | "waiting"> {
  const s = r.state;
  if (!s.items) {
    const concepts = r.kind === "image_ads" ? await r.approvedAdConcepts() : [];
    if (r.kind === "image_ads" && !concepts?.length) throw new ImageJobStop("Approve the image ad copy for this funnel first.");
    s.items = buildInventory(r.kind, r.inputs, concepts ?? []);
    if (!(s.items as ImageItem[]).length) throw new ImageJobStop("Add the module titles in CAM inputs first.");
    s.step = "plan";
  }
  const items = s.items as ImageItem[];
  const byKey = new Map(items.map((i) => [i.key, i]));
  if (s.mode === "revise" && !s.revising) {
    for (const k of (s.redo as string[] | undefined) ?? []) {
      const it = byKey.get(k);
      if (it) Object.assign(it, { status: "pending", repairs: 0, issues: [], note: r.feedback ?? undefined, hq: false, safeRetries: 0, safeFit: false });
    }
    for (const k of (s.hq as string[] | undefined) ?? []) {
      const it = byKey.get(k);
      if (it && (it.status === "done" || it.status === "flagged") && it.quality !== "high") Object.assign(it, { hq: true, repairs: 0, issues: [], safeRetries: 0, safeFit: false });
    }
    Object.assign(s, { redo: [], hq: [], revising: true });
  }

  const assets = await r.assets();
  const asset = (role: string) => assets.find((a) => a.role === role && a.path);
  let layoutPath: string | null | undefined;
  const layout = async () => {
    if (layoutPath === undefined) layoutPath = r.skillPrefix ? ((await r.storage.skillAssets(r.skillPrefix).catch(() => [])).find((p) => /layout/i.test(p) && /\.(png|jpe?g|webp)$/i.test(p)) ?? null) : null;
    return layoutPath;
  };
  const has = { coach: r.inputs.coachPhotoUrls.length > 0, bundle: !!asset("mega_bundle"), layout: false };
  let logo: Buffer | null = null;
  const getLogo = async () => (logo ??= await r.storage.get(r.inputs.logoUrl));
  const refReady = (i: ImageItem) => i.refs.every((k) => !byKey.has(k) || !!byKey.get(k)!.path);
  const isMaster = (i: ImageItem) => items.some((o) => o !== i && o.refs.includes(i.key));
  /** Reference sources for an item: media paths or https URLs (logo/coach), or skill:<path>. */
  const refSources = async (i: ImageItem): Promise<string[]> => {
    const out: string[] = [];
    for (const k of i.refs) {
      if (k === "logo") {
        if (!i.flat) out.push(r.inputs.logoUrl);
      } else if (k === "coach") out.push(...r.inputs.coachPhotoUrls.slice(0, 2));
      else if (k === "bundle") {
        const a = asset("mega_bundle");
        if (a) out.push(a.path);
      } else if (k === "mockup_master") {
        const a = asset("module_box:1");
        if (a) out.push(a.path);
      } else if (k === "layout") {
        const p = await layout();
        if (p) out.push(`skill:${p}`);
      } else if (byKey.get(k)?.path) out.push(byKey.get(k)!.path!);
    }
    return out;
  };
  const load = (src: string) => (src.startsWith("skill:") ? r.storage.skillAsset(src.slice(6)) : r.storage.get(src));
  const urlOf = (src: string) => (src.startsWith("skill:") ? r.storage.signSkillAsset(src.slice(6)) : Promise.resolve(/^https:\/\//.test(src) ? src : r.storage.publicUrl(src)));

  while (Date.now() < r.deadline) {
    if (r.blocked()) throw new ImageJobStop("This account reached its monthly AI budget. Ask the agency owner to raise the cap, then redo the remaining images.");
    if (s.step === "plan") {
      if (r.deadline - Date.now() < STEP_SECONDS * 1000) break;
      has.layout = !!(await layout());
      const plan = await r.json("copy", planSchema, planPrompt(r.kind, items, r.inputs, has));
      s.style = plan.style;
      for (const p of plan.prompts) if (byKey.has(p.key)) byKey.get(p.key)!.prompt = p.prompt;
      s.step = "images";
      await r.save();
      continue;
    }

    // Waiting on a batch: check it (at most every few minutes).
    const batches = (s.batches as { id: string; keys: string[]; at: number }[] | undefined) ?? [];
    if (batches.length && r.batch) {
      const still: typeof batches = [];
      for (const b of batches) {
        const st = await r.batch.status(b.id);
        if (st.status === "completed" && st.outputFileId) {
          const results = parseBatchOutput(await r.batch.file(st.outputFileId));
          let ok = 0;
          for (const k of b.keys) {
            const it = byKey.get(k);
            if (!it || it.status !== "batched") continue;
            const b64 = results.get(k);
            if (b64) {
              it.rawPath = `${r.subAccountId}/_raw/${r.jobId}/${k.replace(/:/g, "-")}.png`;
              await r.storage.put(it.rawPath, Buffer.from(b64, "base64"), "image/png");
              it.status = "raw";
              ok++;
            } else it.status = "pending";
          }
          if (ok) await r.recordBatchImages(ok);
        } else if (["failed", "expired", "cancelled", "cancelling"].includes(st.status) || Date.now() - b.at > 26 * 3600_000) {
          for (const k of b.keys) if (byKey.get(k)?.status === "batched") byKey.get(k)!.status = "pending";
          s.batchNote = "The batch didn't finish, so the remaining images were made straight away.";
        } else still.push(b);
      }
      s.batches = still;
      await r.save();
      if (still.length && !items.some((i) => i.status === "raw" || (i.status === "pending" && refReady(i)) || i.hq)) {
        await r.wait(300);
        return "waiting";
      }
    }

    // Batch path: masters run now; the rest go to OpenAI Batch together, at half price.
    if (r.batchRequested && r.batch && !s.batchSubmitted && r.imageRoute.provider === "openai") {
      const masterPending = items.some((i) => i.status === "pending" && isMaster(i));
      const ready = items.filter((i) => i.status === "pending" && !isMaster(i) && refReady(i) && i.repairs === 0 && !i.note);
      if (!masterPending && ready.length) {
        const size = (i: ImageItem) => sizeFor("openai", r.imageRoute.model, i.w, i.h).size;
        const groups: Record<ImageBatchEndpoint, { custom_id: string; body: Record<string, unknown> }[]> = { "/v1/images/generations": [], "/v1/images/edits": [] };
        for (const i of ready) {
          const urls = await Promise.all((await refSources(i)).map(urlOf));
          const body = { model: r.imageRoute.model, prompt: imagePrompt(i, r.kind, String(s.style ?? "")), n: 1, quality: "medium", size: size(i), ...(urls.length ? { images: urls.map((u) => ({ image_url: u })), input_fidelity: "high" } : {}) };
          groups[urls.length ? "/v1/images/edits" : "/v1/images/generations"].push({ custom_id: i.key, body });
        }
        const submitted: { id: string; keys: string[]; at: number }[] = [];
        for (const [endpoint, lines] of Object.entries(groups) as [ImageBatchEndpoint, typeof groups["/v1/images/edits"]][]) {
          if (!lines.length) continue;
          try {
            submitted.push({ id: await r.batch.submit(endpoint, lines), keys: lines.map((l) => l.custom_id), at: Date.now() });
            for (const l of lines) byKey.get(l.custom_id)!.status = "batched";
          } catch (error) {
            console.error("image batch submit failed", error);
            s.batchNote = "The provider didn't accept the batch, so these images were made straight away.";
          }
        }
        s.batchSubmitted = true;
        s.batches = [...batches.filter((b) => !submitted.some((x) => x.id === b.id)), ...submitted];
        await r.save();
        if (submitted.length && !items.some((i) => i.status === "raw" || (i.status === "pending" && refReady(i)) || i.hq)) {
          await r.wait(600);
          return "waiting";
        }
        continue;
      }
    }

    const item = items.find((i) => i.status === "raw") ?? items.find((i) => i.status === "pending" && refReady(i)) ?? items.find((i) => i.hq);
    if (!item) {
      if (items.some((i) => i.status === "batched")) {
        await r.wait(300);
        return "waiting";
      }
      const high = items.every((i) => i.quality === "high" && i.status === "done");
      const output = { done: items.filter((i) => i.status === "done").length, flagged: items.filter((i) => i.status === "flagged").map((i) => i.key), high: items.filter((i) => i.quality === "high").length, batchNote: s.batchNote ?? null };
      Object.assign(s, { revising: false, mode: "done" });
      await r.save();
      await r.finish(high ? "completed" : "needs_review", output);
      return "finished";
    }
    if (r.deadline - Date.now() < STEP_SECONDS * 1000) break;

    const hq = !!item.hq;
    const sources = await refSources(item);
    let raw: Buffer;
    if (item.status === "raw" && item.rawPath) raw = await r.storage.get(item.rawPath);
    else {
      const references = await Promise.all(sources.map(async (src) => {
        const data = await load(src);
        return { data, mime: mimeOf(data) };
      }));
      raw = await r.image({ prompt: imagePrompt(item, r.kind, String(s.style ?? "")), w: item.w, h: item.h, quality: hq ? "high" : "medium", references });
    }
    let final = await fitExact(raw, item.w, item.h);
    let size = { width: item.w, height: item.h };
    if (item.flat) final = await placeLogo(final, await getLogo(), item.w, item.h);
    else {
      // Boxes and the bundle: a transparent PNG (the bundle trimmed to its contents, for pop-up headers and pages).
      const c = await cutoutBackground(final, { trim: item.key === "mega_bundle" });
      final = c.data;
      size = { width: c.width, height: c.height };
    }

    const masterSrc = sources.find((src) => !src.startsWith("skill:") && src !== r.inputs.logoUrl && !r.inputs.coachPhotoUrls.includes(src));
    const qaImages = [{ b64: await thumb(final), mime: "image/jpeg" }, { b64: await thumb(await getLogo(), 256), mime: "image/jpeg" }];
    if (masterSrc) qaImages.push({ b64: await thumb(await load(masterSrc), 512), mime: "image/jpeg" });
    let qa = await r.json("vision_qa", qaSchema, qaPrompt(item, r.kind, { logo: true, master: !!masterSrc }), qaImages);
    // 9:16 text under Meta's Stories/Reels interface: its own retries, then the design is shrunk into the safe area.
    if (isStoryItem(item) && qa.safe_zone === false) {
      if ((item.safeRetries ?? 0) < SAFE_ZONE_RETRIES) {
        Object.assign(item, { safeRetries: (item.safeRetries ?? 0) + 1, issues: [SAFE_ZONE_FIX, ...qa.issues.filter((i) => i !== SAFE_ZONE_FIX)], status: item.status === "raw" ? "pending" : item.status, rawPath: item.status === "raw" ? undefined : item.rawPath });
        await r.save();
        continue;
      }
      final = await fitSafeZone(final, item.w, item.h);
      item.safeFit = true;
      qaImages[0] = { b64: await thumb(final), mime: "image/jpeg" };
      qa = await r.json("vision_qa", qaSchema, qaPrompt(item, r.kind, { logo: true, master: !!masterSrc }), qaImages);
    }
    if (!qa.pass && item.repairs < MAX_REPAIRS && !item.safeFit) {
      Object.assign(item, { repairs: item.repairs + 1, issues: qa.issues, status: item.status === "raw" ? "pending" : item.status, rawPath: item.status === "raw" ? undefined : item.rawPath });
      await r.save();
      continue;
    }
    const path = `${r.subAccountId}/${item.folder}/${r.jobId}/${item.key.replace(/:/g, "-")}-${hq ? "hq" : "draft"}-${Date.now().toString(36)}.png`;
    await r.storage.put(path, final, "image/png");
    item.assetId = await r.saveAsset(item, path, final.length, hq, size);
    Object.assign(item, { path, quality: hq ? "high" : "medium", status: qa.pass ? "done" : "flagged", issues: qa.pass ? [] : qa.issues, repairs: 0, safeRetries: 0, hq: false, note: undefined, rawPath: undefined });
    await r.save();
  }
  await r.save();
  return "paused";
}
