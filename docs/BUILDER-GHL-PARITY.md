# Page builder: parity with GoHighLevel's funnel and website builder

An audit of GoHighLevel's (GHL) funnel and website builder against ours (docs/FUNNELS.md "Page builder"), checked
against GHL's help centre and changelog in December 2026. Each gap is built as its own small PR; the status column says
where it is. "Block" means one of our ready-made sections, which can also go inside a column.

## Elements

| GHL element | Ours | Status |
| --- | --- | --- |
| Headline, sub-headline, paragraph, bullet list | heading, paragraph, list (native) | Same |
| Text editor: colour and highlight single words | Text colour and Highlight (brand colours first) in paragraphs and headlines (`heading.html`) | Built |
| Edit text on the canvas with a floating toolbar | Click a selected paragraph or headline (or double click): the rich text box in place, cursor where clicked, toolbar below it | Built |
| Button (with sub-text) | button (native, `sublabel`) | Same; actions and hover effects below |
| Image (link, or open full screen on click) | picture (native; `href`, or `zoom`) | Built (click to enlarge) |
| Video (YouTube, Vimeo, MP4) | video_embed (native) | Same |
| Video options: autoplay (muted), loop, hide controls, cover image, sticky player while scrolling | `autoplay`, `loop`, `controls`, `cover`, `sticky` on video_embed | Built |
| Image slider (arrows, dots, autoplay, link per slide) | Slider block | Same as a block |
| Divider, spacer | Divider block, spacer (native) | Same |
| Social icons | Social block | Same |
| Icon (Font Awesome's library, searchable) | icon (native), list markers and button icons: about 230 Lucide icons, searchable | Built (smaller set, the common ones) |
| Countdown (date, evergreen, minute timer) | Countdown block | Same |
| Progress bar | Progress block | Same |
| Navigation menu (dropdowns, wrap) | Header block, and the website's menu (W3) | Same |
| FAQ | FAQ block, and the native Accordion (items hold any element) | Better |
| Tabs | native Tabs (panels hold any element) | Better: GHL has none |
| Form, survey, calendar, order form (2-step), order confirmation | Form, Calendar, Order form, Order confirmation blocks | Same (forms and surveys are W4's) |
| Custom HTML / JS | Custom code block | Same |
| Map, audio, testimonials, reviews, gallery, logos | blocks of the same name | Same |
| Blog posts, store product lists | none | Out of scope: we have no blog or store |

## Settings on every element

| GHL setting | Ours | Status |
| --- | --- | --- |
| Element name (Layers) | `name` | Same |
| Typography, colours, opacity, margin, padding, border, radius, shadow, per-device values | `style`, `responsive` | Same |
| Visibility per device | `hidden` | Same |
| Custom class, CSS selector / anchor | `className`, `anchor`, `attrs` | Same |
| Page custom CSS (page settings) | `customCss` (Theme panel → Custom CSS; loads no files) | Built |
| Text shadow, rotate | `style.textShadow` (soft, strong, glow), `style.rotate` (degrees, per device) | Built |
| Skew | `style.skewX`, `style.skewY` (degrees, per device; animations keep it) | Built |
| Background image: fixed (parallax), size, position | `style.backgroundFixed`, `backgroundSize`, `backgroundPosition` (phones scroll it) | Built |
| Entrance animations on any element, section, row or column (fade, slide, bounce, flip, rotate, zoom, light speed; duration, delay, easing, scale) | `animation.entrance` | Built (this audit's first PR) |
| Loop animations (glow, rocking, bounce) | `animation.loop` | Built (this audit's first PR) |
| Button hover animations (grow, shrink, pulse, float, buzz, sweep, outline, shadow, glow…; duration, colour) | `hover` on buttons | Built |
| Background video on section, row, column (MP4, WebM) | `backgroundVideo` | Built |
| Sticky section | `sticky` on sections | Same |
| Full-width or boxed section, columns per row, column widths, reorder | same | Same |

## Button actions ("Link to")

| GHL action | Ours | Status |
| --- | --- | --- |
| Website URL, next funnel step, open pop-up | `href` (URL, "/path", `#popup`, `#popup:<form>`) | Same |
| Scroll to element | `#anchor` links | Same |
| Call, email | `tel:…`, `mailto:…` | Same |
| Hide / show elements on click | `toggle` on buttons | Built |
| Download a file | a Library link with `newTab` | Same in effect |

## Builder

| GHL | Ours | Status |
| --- | --- | --- |
| Drag anywhere, auto-wrap in section > row > column | same | Same |
| Breadcrumb of the selected element | same | Same |
| Global sections, saved sections | Make global, templates | Same |
| Undo / redo, zoom, device preview | same | Same |
| Right-click menu on the canvas; copy and paste an element's style; move up / down | Right-click menu on the canvas and in Layers (edit text, copy, paste, duplicate, copy style, paste style, move up, move down, parent, AI, delete); Ctrl+Alt+C / V (MCP `copy_node_style`); Alt+↑ / ↓, also for several selected parts | Built |
| Keyboard: move between elements | ↑ / ↓ select the element before or after, ← the one around it, → the first inside; Shift+↑ / ↓ select more | Built |
| Select several elements | Shift / Ctrl / Cmd + click on the canvas or in Layers; Style changes, drag to move, delete, duplicate, paste style and hide act on all (MCP `node_ids`) | Built |
