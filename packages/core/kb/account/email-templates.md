---
title: Email templates and the email designer
summary: Save email designs to reuse in broadcasts and automation emails. Build them with blocks (text, buttons, images, video, social links, countdown, product, coupon) or custom HTML, and draft the words with AI.
area: email_templates
position: 110
---

Email templates are saved email designs (a subject and a design) that broadcasts and automation emails can start from. The same **email designer** is used everywhere: in the template library, in designed broadcasts, and in an automation's "Send email" step.

Find the library under **Broadcasts → Email templates** (the button at the top of the Broadcasts page).

## Who can use it

- Anyone in the account with **Conversations** or **Automations** can see and use templates.
- Creating, editing and deleting templates needs **Send broadcasts** or **Edit automations**.
- If you have Automations but not Conversations, you won't see Broadcasts in the menu; use **Start from a template** and **Save as template** inside an automation's email instead.

## Templates are copies

Using a template copies its design and subject into the email. Changing or deleting a template later never changes broadcasts or automation emails already made from it.

## Create a template

1. Go to **Broadcasts → Email templates**.
2. Click **New template**, or click **Customise** on one of the **Starter designs**: **Welcome**, **Offer**, **Newsletter** or **Event invitation**.
3. Enter a **Name** (only your team sees it; up to 120 characters, unique in the account) and, optionally, a **Subject** (used when an email starts from this template).
4. Build the email in the designer (below).
5. Click **Create template** (or **Save template** when editing).

On a saved template you can also **Duplicate** it (the last saved version is copied) or **Delete template**. Emails already made from it stay as they are.

You can also save any email you're designing: click **Save as template**, give it a **Template name** and click **Save template**.

## Use a template

In a designed broadcast, or an automation's "Send email" step under "Design email…":

1. Click **Start from a template**.
2. Pick one of your saved templates or a starter design. A preview is shown.
3. Click **Use this template**. It replaces the design you have now. The template's subject is filled in only if the email has no subject yet.

## The email designer

The designer has two modes at the top: **Blocks** and **Custom HTML**. A live **Preview** shows on the right (or below on smaller screens), with a sample footer.

### Email settings

- **Button colour**: the brand colour for buttons (and some blocks).
- **Background**: the colour behind the email.
- **Preview text** (optional, up to 200 characters): shown next to the subject in the inbox.

### Blocks

Add blocks with the buttons under the list. Click a block to open its fields; use the arrows to move it up or down, and the bin to remove it. An email can have up to 60 blocks.

- **Heading**: large, medium or small; left, centre or right.
- **Text**: paragraphs with **bold** (`**bold**`), *italic* (`*italic*`) and links (`[link text](https://…)`).
- **Button**: a label and a link, with its own colour if you like.
- **Image**: an image address, **Upload** or **Library**, a description, an optional link, width and alignment.
- **Image + text**: a picture beside a heading, text and an optional button. **Picture on the** left or right. Side by side on computers; on phones the picture goes above the text.
- **Divider**: a thin line between sections.
- **Space**: empty space (4 to 96 px).
- **Video**: emails can't play videos, so the block shows the video's picture with a link (to start with, "▶ Watch the video"). A YouTube link uses the video's own picture unless you pick one.
- **Social links**: up to 8 links (Facebook, Instagram, YouTube, LinkedIn, X, WhatsApp, Telegram, Website) as coloured buttons. Links without an address aren't in the email.
- **Countdown**: counts down to a date and time in a time zone (India by default), in days, hours, minutes and seconds, with an **Ended message** (up to 40 characters, "This offer has ended" to start with). It's worked out each time the email is opened. Some inboxes (Gmail among them) keep the first picture they load, so a timer opened again later can show the time from its first opening.
- **Product**: a card with a picture, name, price, description and a **Buy now** button to the checkout. **Pick a product** fills in an active product's details from Payments. The card keeps those details, so pick the product again if its price changes.
- **Coupon**: a code in a dashed box with a heading ("A gift for you" to start with), a line of text and an optional button. Coupons themselves are set up per product under Payments.

Buttons, images, videos, coupons and countdowns without their link, code or date are left out of the email (and the preview) until you fill them in, so nobody gets a button that goes nowhere. The designer tells you under the field.

**Merge tags** work everywhere, including in links: `{{contact.first_name | there}}`, `{{location.name}}`, `{{custom_values.…}}` and `{{trigger_link.…}}` (a tracked link that can start automations).

### Images

On an **Image** block (and the picture in Image + text, Product and a Video's own picture):
- **Upload** saves a PNG, JPEG, WebP or GIF (up to 10 MB) to the account's Library, in the **Emails** folder, and puts its address in the block.
- **Library** picks an image already in the Library.
- A public image link from elsewhere also works.

The email is 600 px wide. Images about 1200 px wide and under 1 MB load fast in every inbox. Library images keep working after the email is sent, even if you archive them in the Library later.

### Write with AI

At the top of the block designer, **Write with AI** drafts the words for you using the account's own AI key (**Settings → AI**).

1. Describe the email, for example "Invite past students to the March batch, 20% off till Friday".
2. Click **Write with AI**. The AI writes a subject, preview text, a heading, a few short paragraphs (starting "Hi {{contact.first_name | there}},") and a button label.
3. If the email already has words, the button reads **Improve with AI**. Leave the box empty to tighten what's there, or say how to change it ("shorter", "more urgent"). You're asked before anything is replaced.

Pictures, videos, products, coupons, countdowns and other blocks stay where they were. Missing facts become placeholders like "[add the date]", and the button keeps its "add a link" placeholder unless you gave a full https:// link. Read it through and fill in the brackets. Nothing is saved or sent until you save.

Each use is one of the plan's monthly AI requests. It isn't offered in Custom HTML mode.

### Custom HTML

Switch to **Custom HTML** to paste a full HTML email (or a fragment), or click **Upload .html** (up to 100 KB, because Gmail cuts off longer emails).

- Switching from Blocks starts from your current design's HTML. Switching back asks first, because HTML can't be turned back into blocks; you get a simple starting design.
- **Preview text** is added as a hidden line at the top.
- Your unsubscribe footer is added at the bottom, as for block emails.
- A plain-text version is made automatically.
- For safety, scripts, forms, iframes, embeds and anything that could run code are removed when you save and again before sending. Tables, styles, links and images stay.

## How it connects

- [Broadcasts](/help/broadcasts): designed broadcasts start from templates.
- [Automations](/help/automations): "Send email" steps start from templates. An "Email event" trigger can count opens or clicks of emails started from a specific template.
- [Library](/help/library): uploaded email images live in the **Emails** folder.
- [Payments](/help/payments): products and coupons for the Product and Coupon blocks.

## Use it from AI apps (MCP)

- `list_email_templates`: saved templates (name, subject, blocks or HTML).
- `get_email_template`: one template with its full design.
- `create_email_template`: save a new template from HTML or blocks, with subject and preview text.
- `update_email_template`: change a template's name, subject or design.
- `duplicate_email_template`, `delete_email_template`: copy or delete a template (emails already made from it keep their copy).
- `create_workflow` / `create_email_sequence`: build an email sequence whose "Send email" steps can use a `template_id`.

## Troubleshooting

**"There's already a template called "…". Pick another name."** Template names are unique in the account.

**"Only people who send broadcasts or edit automations can save templates."** Ask an admin for one of those permissions.

**"That template isn't there any more, or you can't change it."** Someone deleted it, or you don't have permission.

**"That file is too big. Keep it under 100 KB (Gmail cuts off longer emails)."** Shrink the HTML (remove inline images or unused styles).

**"AI writing uses the account's AI key, which needs access to Funnels & Websites. Ask an admin."** Ask an admin to run it, or give you access to Pages, Funnels & Forms.

**"Add your AI key first (Settings → AI)."** An admin needs to add an AI key.

**A button or image is missing from the email.** It has no link or image address yet. Open the block and fill it in.

**The countdown shows the wrong time when I open the email again.** Some inboxes keep the first copy of the picture. It's right again when the inbox loads it afresh.
