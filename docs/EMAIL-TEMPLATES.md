# Email templates

A library of saved email designs (subject, and blocks or custom HTML) in each client account. Broadcasts and automation emails can
start from one. Find it under **Broadcasts → Email templates** (`/s/<account>/broadcasts/templates`).

## Using templates

- **Start from a template:** every email designer (a designed broadcast, and an automation's "Send email" step under
  "Design email…") has a **Start from a template** button.
  - It lists the account's saved templates and four starter designs (Welcome, Offer, Newsletter, Event invitation),
    with a preview.
  - **Use this template** replaces the current design. The template's subject is filled in only when the email has
    no subject yet.
- **Save as template:** saves the email you're designing (its design and subject) under a name.
- **The library page** lists saved templates. You can create one (blank, or by customising a starter), edit its name,
  subject and design, or delete it.
- **Placeholder links:** the starter designs' buttons (and a new button or image block) start with a bare `https://`.
  Until a real link is added, the designer says so under the field and the button or image is left out of the email
  (and its preview), so nobody gets a button that goes nowhere.
- **Templates are copied, not linked.** Changing or deleting a template never changes broadcasts or automation emails
  already made from it.

## Write with AI

Every block email designer (broadcasts, automation emails and the template library) has a **Write with AI** box at the
top. It uses the account's own AI key (Settings → AI: Claude, ChatGPT, Grok or OpenRouter, billed to the client).

- **A new email**: describe it ("Invite past students to the March batch, 20% off till Friday") and click **Write with
  AI**. The AI writes a subject, preview text, a heading, a few short paragraphs (starting "Hi {{contact.first_name |
  there}},") and a button label.
- **An email with words already**: the button reads **Improve with AI**. Leave the box empty to tighten what's there,
  or say how to change it ("shorter", "more urgent"). It asks before replacing anything.
- The draft replaces the subject, preview text and the email's heading, text and button blocks (where the first of them
  was). Pictures, videos, products, coupons, countdowns and other blocks stay where they were.
- It uses only the brand kit's custom values and what you typed: missing facts become placeholders like "[add the
  date]", and the button keeps the "add a link" placeholder unless you gave a full https:// link. Nothing is saved or
  sent until you do.
- Not offered for Custom HTML emails. Each use is one of the plan's monthly AI requests (feature `email_writer`); the
  AI key needs access to Funnels & Websites, so a teammate without it is told to ask an admin.
- Code: `writeEmail` (`packages/core/src/email-ai.ts`), `applyEmailDraft` (`packages/core/src/email-design.ts`),
  `writeEmailAction` (`apps/web/src/app/email-template-actions.ts`).

## Images

- An **Image** block in any email designer has **Upload** and **Library** next to the image address.
  - **Upload** saves a PNG, JPEG, WebP or GIF (up to 10 MB) to the account's media library, folder **Emails**, and puts
    its address in the block.
  - **Library** picks any image already in the media library (generated product boxes and banners included).
  - A public image link from elsewhere still works.
- Library images live in the public `media` bucket, so every inbox can load them, and the address keeps working after
  the email is sent. Archiving an image in the library hides it there; emails already sent still show it.
- Uploads are written with the person's own session (Storage RLS). People with Conversations or Automations in the
  account can upload, alongside Project Studio and Pages & websites (`app.media_can`, migration
  `0205_media_email_senders`; the Emails folder is `0204_media_emails_folder`). The media library is the
  sidebar's Library (Workspace group).
- Keep images about 1200 px wide and under 1 MB; the email is 600 px wide.

## Video and social links

- **Video**: emails can't play videos, so the block shows the video's picture with a link under it ("▶ Watch the
  video" to start with), both opening the video. A YouTube link uses the video's own picture
  (`img.youtube.com/vi/<id>/hqdefault.jpg`) unless you pick one; other sites (Vimeo, a course lesson, any page) show
  your picture, or only the link without one. Plain text: "Watch the video: <link>".
- **Social links**: up to 8 links (Facebook, Instagram, YouTube, LinkedIn, X, WhatsApp, Telegram, Website) shown as
  rounded buttons in each network's colour (Website in the email's brand colour). They're text, not pictures, so
  inboxes that block images still show them. Links without an address are left out; merge tags and custom values work
  (`https://instagram.com/{{custom_values.instagram}}`).
- MCP: `video { url, thumbnail?, caption, align }` and `social { links: [{ network, url }], align }` in block designs.

## Image + text

- An **Image + text** block puts a picture beside a heading, text (**bold**, *italic*, links) and an optional button,
  with the picture on the left or the right. In the 600 px email they sit side by side (each column 280 px); on phones
  they stack with the picture on top, without media queries (inline-block columns), and Outlook on Windows gets a
  two-cell table. Without a picture only the words show, without words only the picture; the button needs a label and a
  link. Plain text: heading, text, then "Label: link".
- MCP: `imagetext { src, alt, imageSide left|right, heading, text, buttonLabel, buttonUrl }`.

## Countdown timer

- A **Countdown** block counts down to a date and time (picked in a time zone, India by default): days, hours,
  minutes and seconds in boxes of the email's brand colour (or its own), and its own message once the time has passed
  ("This offer has ended" to start with; up to 40 letters, numbers and simple punctuation, shown in capitals).
- It's a picture, `GET /api/email/countdown?to=<Unix seconds>&c=<colour>&x=<message>` on the app's address
  (`APP_URL`), drawn each time the email is opened (`packages/core/src/email-countdown.ts`): an animated GIF of the
  next 60 seconds that plays once and stops. The link holds everything it needs; it reads no account data, so it's
  open to everyone (email apps aren't signed in) and never cached. Its description (`alt`) and the plain-text
  version say "Ends 20 Dec 2026, 7:00 pm".
- Some inboxes (Gmail among them) keep the first copy they load, so a timer opened again later can show the time
  from its first opening; it's right again whenever the inbox loads it afresh.
- In **Custom HTML**, the same picture works with your own end time:
  `<img src="https://<app address>/api/email/countdown?to=1800018000&c=4f46e5&x=Doors+closed" width="480" height="100" alt="Ends 15 Jan 2027, 6:30 pm">`.
- MCP: `countdown { endsAt 'YYYY-MM-DDTHH:mm', timeZone, color?, endedText }` in a block design.

## Product and coupon

- A **Product** block is a card: a picture (optional), the name, the price, a line or two about it and a **Buy now**
  button to its checkout. "Pick a product" lists the account's active products (read as the person, so people without
  Payments see none and type the details) and fills the name, price as shown at checkout (`₹499.00 / month` for a
  subscription), description and checkout link (`/pay/<product>` on the app's address). The card keeps those details:
  change the price text for an offer, and pick the product again if its price changes. Without a name or a link it
  isn't in the email; without a link it has no button.
- A **Coupon** block shows a code in a dashed box (the brand colour, or its own) with a heading ("A gift for you" to
  start with), a line of text and an optional button. Without a code it isn't in the email. The plain-text version
  says "Code: DIWALI20". Coupons themselves are set up per product under Payments (docs/PAYMENTS.md).
- Code: `listProductsForEmail` (`packages/core/src/payments.ts`), `emailProductsAction`
  (`apps/web/src/app/email-actions.ts`), `ProductFields` (`apps/web/src/components/email-product-fields.tsx`).
- MCP: `product { productId?, src?, name, price, description, buttonLabel, url }` and
  `coupon { heading, code, text, buttonLabel?, url?, color? }` in a block design.

## Custom HTML

Every email designer (templates, designed broadcasts and an automation's "Send email" step) has two modes: **Blocks**
(the drag-and-drop designer) and **Custom HTML**.

- **Paste or upload** a full HTML email (a `.html` file up to 100 KB) or a fragment. A fragment is wrapped in a plain
  page when it's sent. Switching from Blocks to Custom HTML starts from the current design's HTML; switching back
  asks first, because the HTML can't be turned back into blocks.
- **Live preview:** a sandboxed iframe (`sandbox=""`, so nothing in it can run), with a sample footer.
- **Merge tags** such as `{{contact.first_name | there}}`, `{{location.name}}` and `{{trigger_link.slug}}` work
  anywhere, including in link addresses. Filled values are HTML-escaped, so a contact's name can't add markup.
- **Preheader:** the preview text next to the subject in the inbox, added as a hidden line at the top of the body.
- **Unsubscribe footer:** the account's address and unsubscribe link are added before `</body>`, as for block emails.
- **Plain-text version:** made automatically (links become "label (address)", list items get a dash, the head and
  styles are dropped). Automation steps keep it in `body`.
- **Cleaning** (`sanitizeEmailHtml` in `@asr/core/email-html`, using `sanitize-html`), when the design is saved
  (templates, broadcasts, automation steps) and again right before sending:
  - kept: the document (`html`, `head`, `meta`, `title`, `style`), tables and layout tags, links, images, inline styles
    and presentational attributes (`bgcolor`, `cellpadding`, `align`, `width`…);
  - removed: scripts, event handlers (`on…`), forms and inputs, iframes, embeds, SVG, links other than http(s),
    `mailto:` and `tel:`, images other than http(s), and CSS that can run code or load files (`expression()`,
    `javascript:` URLs, `@import`, `behavior`, `-moz-binding`), in both `style` attributes and `<style>` sheets.
- No database change: the design JSON (`design` columns) is either a block design or
  `{ "version": 1, "kind": "html", "html": "…", "preheader": "…" }`.

## AI tools (MCP)

The MCP connector (`/api/mcp`) lets Claude or any AI tool design emails and build sequences end to end:

| Tool | What it does |
|---|---|
| `list_email_templates`, `get_email_template` | Read the library (kind, subject, the full blocks or HTML). |
| `create_email_template`, `update_email_template` | Save `html` (custom HTML) or `blocks` (a block design), with `subject` and `preheader`. |
| `create_workflow` (also `create_email_sequence`) | One call: name, trigger, steps. A `send_email` step takes `template_id` (copies its design and subject), `html`, `blocks` or `text`, each with an optional `preheader`; a `wait` step takes `amount` and `unit` (minutes, hours, days). Every other step type is documented in docs/AUTOMATIONS-MCP.md and checked before saving. Saved as a **draft**. |
| `update_workflow` (also `update_email_sequence`) | Change a workflow's name, trigger, steps (replaces them all) or exit goals. |
| `update_workflow_step` | Change one step, e.g. one email's subject, preview text or content, and leave the others as they are. |

- Turn a sequence on with `set_workflow_status` after the person agrees.
- Everything runs as the signed-in person (RLS applies). Sequences need an admin level with the Automations module;
  templates follow the table's policies above.
- How-to for AI agents: `skill-pack/asr-email-sequence-builder/SKILL.md`.

## Who can do what

| | Read and use | Create, edit, delete |
|---|---|---|
| People with Conversations or Automations in the account | ✓ | |
| …who can send broadcasts (`conversations.broadcast`) or edit automations (`automations.edit`) | ✓ | ✓ |

Other people in the account, other agencies and visitors see nothing.

## Database

- **Table `email_templates`** (tenant table):
  - `name` (unique per account), `subject`, `design` (the email-design JSON) and `created_by`;
  - the composite FK to `sub_accounts`;
  - RLS: select with the Conversations or Automations module; insert, update and delete with
    `app.can(…, 'conversations.broadcast')` or `app.can(…, 'automations.edit')`;
  - `audit` and `set_updated_at` triggers;
  - only `name`, `subject` and `design` can be updated.
- **Starter designs** live in code (`STARTER_EMAIL_TEMPLATES` in `@asr/core/email-design`), so they never need a
  migration.
