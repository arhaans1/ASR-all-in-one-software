// Props of the page builder's own nodes (layout and native elements; docs/FUNNELS.md "Page builder"). Every prop is
// optional: the renderer has a default for each, so stored pages stay small and an AI or MCP call can send only what
// it changes. Unknown keys are dropped. Blocks (v1 section types) keep their own schemas in page-schema.ts.

import { z } from "zod";
import { cleanButtonEvents } from "../page-links";
import { EASINGS, ENTRANCES, LOOPS } from "./animation";
import { HOVER_EFFECTS } from "./hover";
import { ELEMENT_ICONS } from "./icon-mask";
import { cleanInlineRichText, cleanRichText, hasInlineFormatting, INLINE_RICH_TEXT_MAX, richTextToPlain, RICH_TEXT_MAX } from "./rich-text";
import type { ElementType, LayoutType } from "./types";

/** #rrggbb, #rrggbbaa, "transparent" or "brand" (the page's brand colour). */
export const colorValue = z.string().trim().regex(/^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|transparent|brand)$/, "Use a colour like #1f2937");
const px = (min: number, max: number) => z.number().finite().min(min).max(max);
const box = (min: number, max: number) => z.tuple([px(min, max), px(min, max), px(min, max), px(min, max)]).describe("px: top, right, bottom, left");
const httpsUrl = z.string().trim().max(2000).regex(/^(https:\/\/[^\s"'<>`]+)?$/, "Use an https:// link");
const cssSize = z.string().trim().regex(/^(auto|\d{1,4}(\.\d+)?(px|%|vw|vh|rem|em))$/, 'Use a size like "100%", "320px" or "auto"');
/** A background video: an https link to an .mp4 or .webm file (docs/FUNNELS.md "Background video"). */
const videoUrl = z
  .string()
  .trim()
  .max(2000)
  .regex(/^(https:\/\/[^\s"'<>`]+\.(mp4|webm)(\?[^\s"'<>`]*)?)?$/i, "Use an https:// link to an .mp4 or .webm file")
  .describe("Background video: https link to an .mp4 or .webm file (muted, looped); the background image shows while it loads");
export const hrefValue = z.string().trim().max(2000).describe('Link: https://…, "#anchor", "#popup", "/path", "tel:…", "mailto:…" or ""');

export const nodeStyleSchema = z
  .object({
    color: colorValue,
    background: colorValue,
    backgroundImage: httpsUrl,
    backgroundSize: z.enum(["cover", "contain", "auto"]),
    backgroundPosition: z.enum(["center", "top", "bottom", "left", "right"]),
    backgroundFixed: z.boolean().describe("The background image stays still while the page scrolls (parallax); phones scroll it normally"),
    gradient: z.object({ from: colorValue, to: colorValue, angle: px(0, 360) }),
    overlay: colorValue,
    fontFamily: z.string().trim().max(40).regex(/^[A-Za-z0-9 ]*$/),
    fontSize: px(6, 200),
    fontWeight: z.number().int().min(100).max(900),
    lineHeight: px(0.6, 4),
    letterSpacing: px(-10, 40),
    textAlign: z.enum(["left", "center", "right", "justify"]),
    textTransform: z.enum(["none", "uppercase", "lowercase", "capitalize"]),
    fontStyle: z.enum(["normal", "italic"]),
    textShadow: z.enum(["none", "soft", "strong", "glow"]),
    padding: box(0, 600),
    margin: box(-600, 600),
    borderWidth: px(0, 40),
    borderColor: colorValue,
    borderStyle: z.enum(["solid", "dashed", "dotted", "none"]),
    radius: px(0, 999),
    shadow: z.enum(["none", "sm", "md", "lg", "xl"]),
    width: cssSize,
    maxWidth: px(0, 4000),
    minHeight: px(0, 3000),
    gap: px(0, 400),
    opacity: px(0, 1),
    rotate: px(-180, 180).describe("Degrees, clockwise"),
    skewX: px(-45, 45).describe("Slant sideways, degrees"),
    skewY: px(-45, 45).describe("Slant up or down, degrees"),
  })
  .partial()
  .describe("Look: colours, type, spacing, border, background. Each can differ per device (responsive)");

/** The Advanced tab: anchor id, CSS classes and data-* / aria-* attributes. */
const advanced = {
  anchor: z.string().trim().max(60).regex(/^([A-Za-z][A-Za-z0-9_-]*)?$/, "Letters, numbers, - and _ (start with a letter)").describe('Its id on the page, for "#anchor" links'),
  className: z.string().trim().max(200).regex(/^[A-Za-z0-9_\- ]*$/).describe("Extra CSS classes"),
  attrs: z
    .record(z.string().regex(/^(data|aria)-[a-z0-9-]{1,40}$/), z.string().max(500))
    .refine((v) => Object.keys(v).length <= 20, "At most 20 attributes")
    .describe("Custom attributes: data-* and aria-* only"),
};

export const animationSchema = z
  .object({
    entrance: z.enum(ENTRANCES),
    duration: px(0.1, 3).describe("Seconds, default 0.8"),
    delay: px(0, 5).describe("Seconds before it starts, default 0"),
    easing: z.enum(EASINGS),
    scale: px(0.5, 2).describe("For zoom-in: the size it starts at, default 0.6"),
    loop: z.enum(LOOPS),
  })
  .partial()
  .describe("Entrance animation (once, when scrolled into view) and loop animation (docs/FUNNELS.md \"Animations\")");

const common = { style: nodeStyleSchema, ...advanced, animation: animationSchema };

export const sectionProps = z
  .object({
    ...common,
    backgroundVideo: videoUrl,
    /** "boxed": content up to contentWidth in the middle; "full": edge to edge. */
    layout: z.enum(["boxed", "full"]),
    contentWidth: px(320, 2400).describe("Width of the content when boxed (px), default 1152"),
    tone: z.enum(["soft", "brand", "dark", "light"]).describe("Background preset: a tint of the brand colour, the brand colour, dark or light"),
    sticky: z.boolean().describe("Stays at the top while scrolling"),
  })
  .partial();

export const rowProps = z
  .object({
    ...common,
    backgroundVideo: videoUrl,
    /** Where the columns go under each other: on phones (default), on tablets and phones, or never. */
    stackOn: z.enum(["mobile", "tablet", "never"]),
    verticalAlign: z.enum(["top", "center", "bottom", "stretch"]),
    reverseOnStack: z.boolean().describe("When stacked, the last column comes first"),
  })
  .partial();

export const columnProps = z
  .object({
    ...common,
    backgroundVideo: videoUrl,
    width: px(5, 100).describe("Share of the row (%); unset columns share what's left equally"),
    verticalAlign: z.enum(["top", "center", "bottom"]),
  })
  .partial();

export const tabGroupProps = z
  .object({
    ...common,
    /** "underline": a line under the active tab; "pills": the active tab is a filled pill in the brand colour. */
    variant: z.enum(["underline", "pills"]),
    /** Where the tab names sit; "stretch" shares the width between them. */
    align: z.enum(["left", "center", "right", "stretch"]),
  })
  .partial();

export const tabProps = z
  .object({
    ...common,
    label: z.string().trim().max(60).describe("The tab's name"),
  })
  .partial();

export const accordionProps = z
  .object({
    ...common,
    /** "boxed": each item in its own card; "lines": items between thin lines. */
    variant: z.enum(["boxed", "lines"]),
    exclusive: z.boolean().describe("Opening one item closes the others"),
  })
  .partial();

export const accordionItemProps = z
  .object({
    ...common,
    title: z.string().trim().max(160).describe("The item's title (a question, a step…), always shown"),
    open: z.boolean().describe("Open when the page loads"),
  })
  .partial();

export const headingProps = z
  .object({
    ...common,
    text: z.string().max(1000),
    html: z
      .string()
      .max(INLINE_RICH_TEXT_MAX)
      .transform(cleanInlineRichText)
      .describe('Optional formatted headline (wins over text): <strong>, <em>, <u>, <s>, <br>, <span style="color:#hex"> and <mark style="background-color:#hex">; text is kept as its plain words'),
    level: z.number().int().min(1).max(6).describe("1 = the page's main heading (h1)"),
    href: hrefValue,
  })
  .partial()
  // A formatted headline keeps `text` as its plain words (SEO, layers, search, AI); one without formatting is just text.
  .transform(({ html, ...p }) => {
    if (!html) return p;
    if (!hasInlineFormatting(html)) return { ...p, text: richTextToPlain(html).slice(0, 1000) };
    return { ...p, html, text: richTextToPlain(html).slice(0, 1000) };
  });

export const paragraphProps = z
  .object({
    ...common,
    html: z.string().max(RICH_TEXT_MAX).transform(cleanRichText).describe("Rich text: <p>, <strong>, <em>, <u>, <a href>, <ul>/<ol>/<li>, <br>"),
  })
  .partial();

export const buttonProps = z
  .object({
    ...common,
    label: z.string().max(200),
    sublabel: z.string().max(200).describe("A smaller second line"),
    href: hrefValue,
    newTab: z.boolean(),
    variant: z.enum(["primary", "outline", "ghost", "link"]),
    size: z.enum(["sm", "md", "lg", "xl"]),
    fullWidth: z.boolean(),
    icon: z.enum([...new Set([...ELEMENT_ICONS, "arrow-right", "none"])] as [string, ...string[]]),
    hover: z
      .object({ effect: z.enum(HOVER_EFFECTS), duration: px(0.1, 3).describe("Seconds, default 0.3"), color: colorValue.describe("For fade, sweep, ring and glow; default the brand colour") })
      .partial()
      .describe('Hover effect on computers (docs/FUNNELS.md "Animations"); "none" turns off the default lift'),
    toggle: z
      .object({
        show: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(30).describe("Ids of parts to show (hide them first under Show on)"),
        hide: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(30).describe("Ids of parts to hide"),
      })
      .partial()
      .describe('On click, hide and show these parts instead of following the link (docs/FUNNELS.md "Show and hide on click")'),
    /** "Track click as Meta event": the event name, or { name, value, currency }. */
    metaEvent: z.unknown().transform((v) => cleanButtonEvents({ click: v })?.click),
  })
  .partial();

export const pictureProps = z
  .object({
    ...common,
    src: httpsUrl.describe("https:// image link"),
    alt: z.string().max(300),
    href: hrefValue,
    aspect: z.enum(["auto", "1/1", "4/3", "3/2", "16/9", "3/4", "9/16"]),
    fit: z.enum(["cover", "contain"]),
    caption: z.string().max(300),
    zoom: z.boolean().describe("A click opens the image full screen (not when it has a link)"),
  })
  .partial();

export const videoEmbedProps = z
  .object({
    ...common,
    url: z.string().trim().max(2000).describe("YouTube, Vimeo, Loom or .mp4 link"),
    aspect: z.enum(["16/9", "9/16", "4/3", "1/1"]),
    autoplay: z.boolean().describe("Starts on its own, muted (browsers only allow that)"),
    loop: z.boolean().describe("Starts again at the end"),
    controls: z.boolean().describe("false hides the player's controls"),
    cover: httpsUrl.describe("An image shown until the visitor clicks play (the player loads only then)"),
    sticky: z.boolean().describe("Keeps playing in a corner once the visitor scrolls past it"),
    border: z.boolean().describe("A border around the player, following its corner radius (off unless set)"),
    borderColor: colorValue.describe('The border and glow colour: "brand" (the default) follows the page\'s brand colour; or a colour like #f97316'),
    borderWidth: px(1, 12).describe("Border thickness in px (default 2)"),
    glow: z.boolean().describe("A soft glow around the player in the border colour (works with or without the border)"),
  })
  .partial();

export const listProps = z
  .object({
    ...common,
    items: z.array(z.string().max(500)).max(40),
    marker: z.enum([...ELEMENT_ICONS, "dot", "number", "none"]),
    markerColor: colorValue,
  })
  .partial();

export const iconProps = z
  .object({
    ...common,
    icon: z.enum(ELEMENT_ICONS),
    size: px(8, 400),
    href: hrefValue,
  })
  .partial();

export const spacerProps = z.object({ ...common, height: px(0, 1000) }).partial();

export const NATIVE_PROPS: Record<LayoutType | ElementType, z.ZodType<Record<string, unknown>>> = {
  section: sectionProps,
  row: rowProps,
  column: columnProps,
  tab_group: tabGroupProps,
  tab: tabProps,
  accordion: accordionProps,
  accordion_item: accordionItemProps,
  heading: headingProps,
  paragraph: paragraphProps,
  button: buttonProps,
  picture: pictureProps,
  video_embed: videoEmbedProps,
  list: listProps,
  icon: iconProps,
  spacer: spacerProps,
};
