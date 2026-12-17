/**
 * Upgrade pages (docs/COMMUNITY.md "Upgrade pages"): what a member sees when they open a locked group. Made by AI through
 * MCP (set_upgrade_page) or the simple editor in Community → Groups, never the page builder. Browser-safe: no database.
 *
 * A page is structured content (hero, what's inside, a video, member stories and one call to action) and, optionally,
 * the team's own HTML and CSS, cleaned on save (upgrade-page-html.ts) and shown in a shadow root so it can't restyle
 * the portal.
 */
import { z } from "zod";
import { videoEmbed, type VideoEmbed } from "./course-video";

const text = (max: number, label: string) => z.string().trim().max(max, `${label} can be up to ${max} characters`);
const httpsImage = (label: string) =>
  z
    .string()
    .trim()
    .max(1000, `${label}: that address is too long`)
    .regex(/^https:\/\/[^\s"<>]+$/, `${label} must be an https:// image address`);
const optional = <T extends z.ZodTypeAny>(s: T) => z.preprocess((v) => (v === "" || v === null ? undefined : v), s.optional());
/** A Lucide icon name (kebab-case, as on lucide.dev). */
export const lucideName = z
  .string()
  .trim()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use a Lucide icon name in kebab-case, such as message-circle or graduation-cap")
  .max(40);

export const UPGRADE_CTA_TYPES = ["checkout", "booking", "whatsapp"] as const;
export type UpgradeCtaType = (typeof UPGRADE_CTA_TYPES)[number];

const ctaSchema = z
  .object({
    label: text(40, "The button text").min(1, "Give the button some text"),
    type: z.enum(UPGRADE_CTA_TYPES, { message: "The button's type is checkout, booking or whatsapp" }),
    product_id: optional(z.uuid("product_id must be a product's id")),
    calendar_id: optional(z.uuid("calendar_id must be a calendar's id")),
    whatsapp_number: optional(
      z
        .string()
        .trim()
        .transform((v) => v.replace(/[\s()+-]/g, ""))
        .pipe(z.string().regex(/^\d{8,15}$/, "whatsapp_number is the number with its country code, digits only, such as 919876543210")),
    ),
    whatsapp_message: optional(text(500, "The WhatsApp message")),
    /** A page in this portal ("/learning", "/groups/<id>") to send them to instead. */
    url: optional(z.string().trim().max(300).regex(/^\/[A-Za-z0-9/_?=&.%-]*$/, "url must be a page in this portal, starting with /")),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.url) return;
    if (c.type === "checkout" && !c.product_id) ctx.addIssue({ code: "custom", message: "A checkout button needs product_id" });
    if (c.type === "booking" && !c.calendar_id) ctx.addIssue({ code: "custom", message: "A booking button needs calendar_id" });
    if (c.type === "whatsapp" && !c.whatsapp_number) ctx.addIssue({ code: "custom", message: "A WhatsApp button needs whatsapp_number" });
  });

export const upgradeContentSchema = z
  .object({
    hero: z
      .object({
        eyebrow: optional(text(60, "The line above the headline")),
        title: text(140, "The headline").min(1, "Give the page a headline"),
        subtitle: optional(text(400, "The text under the headline")),
        image_url: optional(httpsImage("The hero image")),
      })
      .strict(),
    inside: z
      .array(
        z
          .object({
            icon: optional(lucideName),
            title: text(80, "A card's title").min(1, "Each card needs a title"),
            text: optional(text(300, "A card's text")),
          })
          .strict(),
      )
      .max(9, "Up to 9 cards")
      .default([]),
    inside_title: optional(text(80, "The cards' heading")),
    video: optional(
      z
        .object({
          url: z
            .string()
            .trim()
            .refine((u) => {
              const v = videoEmbed(u);
              return v?.kind === "iframe" && ["YouTube", "Vimeo", "Bunny"].includes(v.provider);
            }, "The video must be a YouTube, Vimeo or Bunny link"),
          title: optional(text(120, "The video's title")),
        })
        .strict(),
    ),
    stories: z
      .array(
        z
          .object({
            name: text(60, "A story's name").min(1, "Each story needs the member's name"),
            quote: text(600, "A story").min(1, "Each story needs what they said"),
            result: optional(text(80, "A story's result")),
            photo_url: optional(httpsImage("A story's photo")),
          })
          .strict(),
      )
      .max(6, "Up to 6 stories")
      .default([]),
    stories_title: optional(text(80, "The stories' heading")),
    cta: ctaSchema,
    /** A short line under the button ("Cancel anytime", "Instant access"). */
    note: optional(text(160, "The line under the button")),
  })
  .strict();

export type UpgradeContent = z.output<typeof upgradeContentSchema>;
export type UpgradeContentInput = z.input<typeof upgradeContentSchema>;
export type UpgradeCta = UpgradeContent["cta"];

/** Checks an upgrade page's content; problems as plain sentences, with where they are. */
export function parseUpgradeContent(input: unknown): { content: UpgradeContent; problems?: undefined } | { content?: undefined; problems: string[] } {
  const r = upgradeContentSchema.safeParse(input);
  if (r.success) return { content: r.data };
  return {
    problems: r.error.issues.map((i) => {
      const at = i.path.length ? `${i.path.join(".")}: ` : "";
      return i.code === "unrecognized_keys" ? `${at}unknown field${i.keys.length > 1 ? "s" : ""} ${i.keys.join(", ")}` : `${at}${i.message}`;
    }),
  };
}

/** The video's embed, if it's one we play (YouTube, Vimeo, Bunny). */
export function upgradeVideo(content: Pick<UpgradeContent, "video">): Extract<VideoEmbed, { kind: "iframe" }> | null {
  const v = content.video?.url ? videoEmbed(content.video.url) : null;
  return v?.kind === "iframe" ? v : null;
}

/**
 * Where the button goes: the portal's checkout for the product (back to the group afterwards), the calendar's public
 * booking page, or WhatsApp with the message filled in. `base` is the portal's address (portalBase), `bookingOrigin`
 * the app's own origin for /book/<calendar>.
 */
export function upgradeCtaHref(cta: UpgradeCta, ctx: { base: string; from: string; bookingOrigin?: string }): { href: string; external: boolean } {
  if (cta.url) return { href: `${ctx.base}${cta.url === "/" ? "" : cta.url}`, external: false };
  if (cta.type === "checkout") return { href: `${ctx.base}/buy/${cta.product_id}?from=${encodeURIComponent(ctx.from)}`, external: false };
  if (cta.type === "booking") return { href: `${ctx.bookingOrigin ?? ""}/book/${cta.calendar_id}`, external: true };
  const msg = cta.whatsapp_message ? `?text=${encodeURIComponent(cta.whatsapp_message)}` : "";
  return { href: `https://wa.me/${cta.whatsapp_number}${msg}`, external: true };
}

/** What a group looks like for the default page. */
export type UpgradeGroup = {
  name: string;
  description: string | null;
  cover_image_url?: string | null;
  members?: number;
  courses?: { title: string }[];
  /** Products on sale for it, cheapest first (the portal's AccessOffer). */
  offers: { product_id: string; name: string }[];
};

/**
 * The page a locked group shows when the team hasn't made one: its name and description, a card for each course it
 * comes with, and the cheapest product's checkout as the button. Null when nothing is on sale for it: the portal then
 * shows the plain "contact us" note.
 */
export function defaultUpgradeContent(group: UpgradeGroup, base?: Partial<UpgradeContent> | null): UpgradeContent | null {
  const offer = group.offers[0];
  const cta: UpgradeCta | undefined = base?.cta ?? (offer ? { label: "Unlock this group", type: "checkout", product_id: offer.product_id } : undefined);
  if (!cta) return null;
  const inside = base?.inside?.length
    ? base.inside
    : [
        { icon: "messages-square", title: "Members-only conversations", text: `Post, ask and get answers inside ${group.name}.` },
        ...(group.courses ?? []).slice(0, 4).map((c) => ({ icon: "graduation-cap", title: c.title, text: "Included with this group." })),
        ...(group.members && group.members > 1 ? [{ icon: "users", title: `${group.members.toLocaleString("en-IN")} members`, text: "Learn alongside people on the same path." }] : []),
      ];
  return {
    hero: {
      eyebrow: base?.hero?.eyebrow ?? "Members only",
      title: base?.hero?.title ?? group.name,
      subtitle: base?.hero?.subtitle ?? (group.description?.trim() || `Join ${group.name} to see its posts, channels and members.`),
      image_url: base?.hero?.image_url ?? group.cover_image_url ?? undefined,
    },
    inside,
    inside_title: base?.inside_title ?? "What's inside",
    video: base?.video,
    stories: base?.stories ?? [],
    stories_title: base?.stories_title,
    cta,
    note: base?.note,
  };
}
