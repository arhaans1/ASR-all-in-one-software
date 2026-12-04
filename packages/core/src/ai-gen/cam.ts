import type { StudioBlock, StudioContent } from "@asr/db";
import { z } from "zod";

/**
 * CAM generator inputs and outputs (docs/AI-GENERATORS.md). Inputs come from the client account's
 * "CAM inputs" document (pre-filled from the funnel and custom values; the user can edit). Generators
 * never invent modules, bonuses, prices, testimonials, claims or a logo: a missing required field
 * stops the job with a checklist.
 */

/** Included with every CAM course; they get no product box and no LMS banner. */
export const STANDARD_INCLUSIONS = [
  "Community Access",
  "Weekly Calls With the Coach",
  "Mobile App Access",
  "Complimentary 1:1 Personalised Assessment Call (unlocks after Module 3, 3-day booking window, usual value ₹15,000)",
] as const;

const text = (max = 2000) => z.string().trim().max(max);
export const camInputsSchema = z.object({
  courseName: text(200).default(""),
  umName: text(200).default(""),
  price: text(40).default("₹699"),
  guarantee: text(2000).default(""),
  modules: z.array(text(200)).max(30).default([]),
  bonuses: z.array(z.object({ title: text(200), value: text(40).optional() })).max(20).default([]),
  buyerNotes: text(5000).default(""),
  originStory: text(5000).default(""),
  credentials: text(3000).default(""),
  coachName: text(120).default(""),
  testimonials: z.array(z.object({ name: text(120), quote: text(1500), result: text(300).optional() })).max(30).default([]),
  vslUrl: text(500).default(""),
  whatsappGroupLink: text(500).default(""),
  lmsLoginLink: text(500).default(""),
  nextProgramme: text(300).default(""),
  brandColors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(6).default([]),
  fonts: text(200).default(""),
  logoUrl: text(1000).default(""),
  coachPhotoUrls: z.array(text(1000)).max(10).default([]),
  conceptCount: z.number().int().min(1).max(10).default(5),
  /** Finishing this module unlocks the complimentary assessment call (nurture sequences). */
  unlockModule: z.number().int().min(1).max(30).default(3),
});
export type CamInputs = z.infer<typeof camInputsSchema>;
/** A partial update of the CAM inputs: the same fields, all optional and without defaults (so left-out fields stay as saved). */
export const camInputsPatch = z.object(
  Object.fromEntries(Object.entries(camInputsSchema.shape).map(([k, v]) => [k, (v instanceof z.ZodDefault ? v.unwrap() : v).optional()])) as unknown as {
    [K in keyof typeof camInputsSchema.shape]: z.ZodOptional<z.ZodType<CamInputs[K]>>;
  },
);

const IMAGE_REQUIRED: { key: keyof CamInputs; label: string }[] = [
  { key: "courseName", label: "Course name" },
  { key: "logoUrl", label: "Logo (a transparent PNG link)" },
];
const REQUIRED: Record<"sales_copy" | "ad_copy" | "page_build" | "mockups" | "lms_banners" | "image_ads" | "nurture", { key: keyof CamInputs; label: string }[]> = {
  sales_copy: [
    { key: "courseName", label: "Course name" },
    { key: "umName", label: "Unique mechanism (UM) name" },
    { key: "price", label: "Price" },
    { key: "modules", label: "Exact module titles, in order" },
    { key: "guarantee", label: "Refund / guarantee terms" },
    { key: "originStory", label: "Origin story" },
    { key: "credentials", label: "Credentials with hard numbers" },
  ],
  ad_copy: [
    { key: "courseName", label: "Course name" },
    { key: "umName", label: "Unique mechanism (UM) name" },
    { key: "price", label: "Price" },
  ],
  page_build: [],
  mockups: [...IMAGE_REQUIRED, { key: "modules", label: "Exact module titles, in order" }],
  lms_banners: [...IMAGE_REQUIRED, { key: "modules", label: "Exact module titles, in order" }],
  image_ads: [...IMAGE_REQUIRED, { key: "price", label: "Price" }],
  nurture: [
    { key: "courseName", label: "Course name" },
    { key: "coachName", label: "Coach name" },
    { key: "modules", label: "Exact module titles, in order" },
  ],
};

/** What's missing for this generator (empty: good to go). */
export function missingInputs(kind: keyof typeof REQUIRED, inputs: CamInputs): string[] {
  return REQUIRED[kind].filter(({ key }) => {
    const v = inputs[key];
    return Array.isArray(v) ? v.length === 0 : !String(v ?? "").trim();
  }).map((r) => r.label);
}

// ── Outputs ─────────────────────────────────────────────────────────────────────────────
export const salesCopySchema = z.object({
  headline: z.string().min(1),
  subhead: z.string().default(""),
  checkpoints: z.array(z.string()).max(5).default([]),
  noLine: z.string().default(""),
  sections: z.array(z.object({ key: z.string(), title: z.string(), body: z.string() })).min(1).max(40),
  modules: z.array(z.object({ title: z.string(), outcome: z.string().default("") })).default([]),
  bonuses: z.array(z.object({ title: z.string(), value: z.string().default("") })).default([]),
  valueStack: z.array(z.object({ item: z.string(), value: z.string() })).default([]),
  faq: z.array(z.object({ q: z.string(), a: z.string() })).default([]),
  pricing: z.object({ price: z.string(), anchor: z.string().default(""), whySoCheap: z.string().default("") }),
  guarantee: z.string().default(""),
  ctaLabel: z.string().default("Get the course"),
});
export type SalesCopy = z.infer<typeof salesCopySchema>;

export const adCopySchema = z.object({
  concepts: z
    .array(
      z.object({
        angle: z.string(),
        onImage: z.object({
          preheadline: z.string().default(""),
          headline: z.string(),
          sub: z.string().default(""),
          bullets: z.array(z.string()).max(5).default([]),
          course: z.string(),
          price: z.string(),
          cta: z.string(),
          noLine: z.string().default(""),
          evenIf: z.string().default(""),
        }),
        primaryText: z.string(),
        headlines: z.array(z.string()).min(2).max(3),
      }),
    )
    .min(1)
    .max(10),
});
export type AdCopy = z.infer<typeof adCopySchema>;

export const rubricSchema = z.object({ score: z.number().min(0).max(100), weakSections: z.array(z.string()).default([]), notes: z.string().default("") });
export type Rubric = z.infer<typeof rubricSchema>;
export const ACCEPT_SCORE = 90;
export const MAX_REWRITES = 2;

// ── Readable views (the document's rich text; data keeps the structure) ─────────────────
const t = (s: string): StudioBlock => ({ type: "text", text: s });
export function salesCopyToContent(c: SalesCopy): StudioContent {
  const blocks: StudioBlock[] = [t(c.headline)];
  if (c.subhead) blocks.push(t(c.subhead));
  if (c.checkpoints.length) blocks.push(t(c.checkpoints.map((x) => `✓ ${x}`).join("\n")));
  if (c.noLine) blocks.push(t(c.noLine));
  for (const s of c.sections) blocks.push(t(`${s.title}\n\n${s.body}`));
  if (c.valueStack.length) blocks.push(t(`Everything you get\n\n${c.valueStack.map((v) => `${v.item}: ${v.value}`).join("\n")}`));
  if (c.faq.length) blocks.push(t(`FAQ\n\n${c.faq.map((f) => `${f.q}\n${f.a}`).join("\n\n")}`));
  return { blocks: blocks.slice(0, 500) };
}
export function adCopyToContent(c: AdCopy): StudioContent {
  return {
    blocks: c.concepts.map((k, i) =>
      t(
        [
          `Concept ${i + 1}: ${k.angle}`,
          k.onImage.preheadline,
          k.onImage.headline,
          k.onImage.sub,
          ...k.onImage.bullets.map((b) => `• ${b}`),
          `${k.onImage.course} · ${k.onImage.price}`,
          k.onImage.noLine || k.onImage.evenIf,
          `[${k.onImage.cta}]`,
          "",
          k.primaryText,
          "",
          `Headlines: ${k.headlines.join(" | ")}`,
        ]
          .filter((x) => x !== undefined)
          .join("\n"),
      ),
    ),
  };
}

/** Removes em dashes (house style) from generated copy, recursively. */
export function noEmDashes<T>(v: T): T {
  if (typeof v === "string") return v.replace(/\s*—\s*/g, ", ").replace(/–/g, "-") as T;
  if (Array.isArray(v)) return v.map(noEmDashes) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, noEmDashes(x)])) as T;
  return v;
}

// ── Prompts ─────────────────────────────────────────────────────────────────────────────
export const VOICE = "Write direct-response copy in fourth-grade English. Never use em dashes. Never invent modules, bonuses, prices, testimonials, claims, results or a logo: use only the facts given. If a fact is missing, leave it out.";

export function factsBlock(i: CamInputs): string {
  const lines = [
    `Course: ${i.courseName}`,
    `Unique mechanism (UM): ${i.umName}`,
    `Price: ${i.price} (INR)`,
    `Guarantee / refund: ${i.guarantee}`,
    `Modules in order:\n${i.modules.map((m, n) => `${n + 1}. ${m}`).join("\n")}`,
    i.bonuses.length ? `Bonuses:\n${i.bonuses.map((b) => `- ${b.title}${b.value ? ` (value ${b.value})` : ""}`).join("\n")}` : "Bonuses: none",
    `Standard inclusions (always included; list the assessment call separately in the value stack):\n${STANDARD_INCLUSIONS.map((x) => `- ${x}`).join("\n")}`,
    i.coachName && `Coach: ${i.coachName}`,
    i.originStory && `Origin story: ${i.originStory}`,
    i.credentials && `Credentials: ${i.credentials}`,
    i.buyerNotes && `Buyer notes: ${i.buyerNotes}`,
    i.nextProgramme && `Next programme on the offer ladder (for "why so cheap"): ${i.nextProgramme}`,
    i.testimonials.length ? `Testimonials (use only these, word for word):\n${i.testimonials.map((x) => `- ${x.name}: "${x.quote}"${x.result ? ` (${x.result})` : ""}`).join("\n")}` : "Testimonials: none (do not invent any)",
    i.vslUrl && `VSL: ${i.vslUrl}`,
  ];
  return lines.filter(Boolean).join("\n\n");
}

export function jsonInstruction(shape: string) {
  return `Reply with one JSON object only (no prose, no code fence) matching this shape:\n${shape}`;
}
export const SALES_SHAPE = `{"headline": string, "subhead": string, "checkpoints": [3 strings], "noLine": string, "sections": [{"key": string, "title": string, "body": string}], "modules": [{"title": string, "outcome": string}], "bonuses": [{"title": string, "value": string}], "valueStack": [{"item": string, "value": string}], "faq": [{"q": string, "a": string}], "pricing": {"price": string, "anchor": string, "whySoCheap": string}, "guarantee": string, "ctaLabel": string}`;
export const AD_SHAPE = `{"concepts": [{"angle": string, "onImage": {"preheadline": string, "headline": string, "sub": string, "bullets": [string], "course": string, "price": string, "cta": string, "noLine": string, "evenIf": string}, "primaryText": string, "headlines": [2-3 strings of at most 5 words]}]}`;
export const RUBRIC_SHAPE = `{"score": number 0-100, "weakSections": [section keys or concept numbers], "notes": string}`;

export const salesInvariants = `Hard rules: the hero has the outcome, a days/weeks timeline and the UM, 3 checkpoint ticks and a NO line. Every value-stack row has a price, and the assessment call is its own row. "Why so cheap" points to the next offer-ladder programme. Use the same CTA label and price after each major section (7 to 10 buttons). Long-form letter of roughly 4,000 to 7,000 words following the skill's section map.`;
export const adInvariants = `Hard rules: each concept is a distinct buying angle. Headline picks the reader and names the outcome. Include course and price and one CTA, and at least one number or name. At least half the concepts have a NO line or a single "Even if" line. Primary text is a 200 to 300 word mini-letter. 2 or 3 Meta headlines of at most 5 words.`;
