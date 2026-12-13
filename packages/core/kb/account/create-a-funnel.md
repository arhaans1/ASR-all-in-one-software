---
title: Create a new funnel (three ways)
summary: Three ways to create a funnel or landing page: ask your AI app (ChatGPT, Claude, Grok or any app that supports MCP) to build it straight into Funnels, use Funnels › Create funnel and pick a funnel type for ready-made steps, or build and edit any page yourself in the page builder.
area: funnels
position: 129
---

There are three ways to create a new funnel (a sales funnel, webinar funnel, landing page or opt-in page). You can mix
them: for example, let an AI app build the funnel, then fine-tune its pages yourself in the page builder.

Creating funnels is for the account's owner and admins and your agency's team (a funnel also creates automations and
custom values). The account's plan must include **Pages & websites**, and it limits how many funnels each client
account can have.

## 1. Ask your AI app to build it (MCP)

Connect the ASR MCP to any AI tool that supports MCP (ChatGPT, Claude, Grok and others), describe the funnel you
want, and the AI pushes it straight into **Funnels** in your account: pages, forms, automations and pipeline included.

1. Click your name at the bottom of the sidebar, choose **My profile**, then **Connected AI apps**.
2. Under **Connect an AI app**, copy the **Connector URL (MCP)** (it ends in `/api/mcp`).
3. Add it to your AI app as a custom connector or remote MCP server (for example ChatGPT: Settings → Apps &
   Connectors → Advanced → Developer mode → Create; Claude: Settings → Connectors → Add custom connector; Grok and other
   apps: add a remote MCP server). Full steps for each app are in [Connect AI apps (MCP)](/help/mcp-connector).
4. When the **Connect an AI app** page opens here, sign in if asked and click **Allow**.
5. In your AI app, describe the funnel. For example: "Create a free webinar funnel in my client account Smile Dental
   for our teeth whitening masterclass on 20 January at 7 pm, in our brand colours, with WhatsApp reminders."
6. The AI creates the funnel as a **draft** under **Funnels** (it uses tools such as `list_funnel_types`,
   `create_funnel_from_template`, `add_funnel_step`, `create_page` and `update_section`). Open **Funnels** to review
   it, then publish from the funnel's **Publishing** tab, or ask the AI to publish it (`publish_funnel`).

The AI can only do what your own role allows, and every change appears in the account's activity log with your name.
AI usage is billed by your AI provider (your ChatGPT, Claude or Grok plan).

## 2. Funnels › Create funnel (ready-made steps)

1. In the left menu, under **Sites**, open **Funnels**.
2. Click **Create funnel**.
3. Under **Funnel type**, pick the type that fits. Each comes with ready-made steps:
   - **Free webinar**: registration page, thank-you page with the WhatsApp group, webinar room and replay, offer.
   - **Paid webinar**: low-ticket sales page with an order bump and VIP upgrade, then reminders and follow-ups.
   - **Long-form call booking**: long sales page, application form, booking page and call reminders.
   - **VSL call booking**: video sales letter page, application and booking.
   - **Paid VSL call booking**: pop-up form and a small payment, a locked video, then a "Book your call" button.
   - **CAM**: course sales page, checkout, welcome page and buyer onboarding.
   - **Lead magnet**: opt-in page for a free guide or video, delivery page and a 7-day nurture.
   - **Lead generation**: opt-in page with a name, email and phone form, a download page and a pipeline stage.
   - **Start from scratch**: a blank funnel; add your own pages (opt-in, sales, order, upsell, thank-you, booking…).
4. Type a **Funnel name**.
5. Fill in the type's basics if asked (for webinars the date and time, **Time zone**, **Webinar room** and **Reminders
   on WhatsApp**; for a paid VSL the **Price to watch** and **Video link**). You can change all of these later on the
   funnel's **Settings** tab.
6. Click **Create funnel**. You land on the new funnel's **Steps** tab with its steps (the setup checklist is on the **Publishing** tab).
   Everything is a draft: nothing sends until you publish.
7. Edit the copy on each page (see way 3), work through the checklist, then on the **Publishing** tab click **Publish
   funnel**.

On the **Steps** tab you can click a step to see its details, rename it, change a page's web address with the pencil,
open its quick settings with the gear, drag steps to reorder them, and click **+ Add step** to add a **Blank page** or
an **Outside link**. More detail is in
[Funnels and websites](/help/funnels-and-websites).

## 3. Build or edit any page yourself (page builder)

Every page, in a funnel or on its own, opens in the visual page builder:

1. Open the page: from a funnel's **Steps** tab click **Edit page** on a step, or open **All pages** and click
   the page. To start a new page there, click **New page** and choose **Write it with AI** (describe it) or **Start
   blank**.
2. **Click any text** on the page to change it. The builder saves as you go ("Saving…", "Saved").
3. Click **Add section** to add a section: **Describe it for AI**, pick one of your **Global sections**, or **Or add a
   blank one** (Hero, Features, Testimonials, Pricing, FAQ, Form, Booking calendar, Video, Countdown and more).
4. Hover a section for its controls: **Move up** / **Move down** to change the order, **Duplicate**, **Rewrite with
   AI**, **Links, images & items** (its settings, images and buttons) and **Delete section**.
5. Use the toolbar for the **Brand colour**, font, **Light** or **Dark** style, **Undo** / **Redo**, **Preview** and
   **Phone preview**.
6. Click **Publish** (or **Update live page**) to put your changes live.

Prefer your own HTML? On **Pages & websites** click **New HTML page** and paste the whole page.

## Which way should I use?

- Want a complete funnel fast, written for your offer? Ask your AI app (way 1).
- Want a proven structure with automations and reminders already wired? Use **Create funnel** (way 2).
- Want to change wording, images, sections or the look of any page? Use the page builder (way 3).
