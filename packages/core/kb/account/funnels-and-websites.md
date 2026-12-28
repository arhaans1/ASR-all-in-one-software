---
title: Funnels and websites
summary: Build landing pages and websites with AI or by hand, create ready-made funnels (webinar, call booking, CAM, lead magnet), organise them in folders, give a website its own menu and footer, publish on your own domain, run A/B tests, and set up SEO, redirects, Meta tracking and stats.
area: funnels
position: 130
---

**Pages, Funnels & Forms** is where you build what visitors see: single landing pages, full websites and complete sales funnels. In the left menu, under **Sites**, you'll find four items:

- **All pages**: every page in the account, grouped by the funnel or website it belongs to. From here you also reach **Domains**, **Tracking** and the **AI connection** (admins).
- **Funnels**: ready-made funnels that set up pages, forms, automations and a pipeline together, in folders.
- **Websites**: sets of pages with one menu, footer and look, optionally on their own domain.
- **Forms**: lead forms used on your pages. See [Forms](/help/forms).

There are two kinds of page:

- **Section pages**: built from sections (hero, features, pricing, FAQ, form, booking calendar and many more). AI can write the whole page, and you click any text to edit it.
- **Website (HTML) pages**: a whole HTML document you paste in, or that an AI app writes for you through the connector. They show an "HTML" label in the list.

## Who can use it

- The account's plan must include the **Pages, Funnels & Forms** module.
- You need access to Pages, Funnels & Forms ("Open pages, funnels and forms", "Edit pages, funnels and forms"). Editing websites, their menus and page folders needs the edit permission. Starting, changing and ending A/B tests also needs **Publish pages and funnels**.
- Creating and changing **funnels**, connecting **domains**, editing **Tracking** and the AI connection are for admins: the account's owner and admins, and your agency's team.
- Adding or changing custom code (head / body code on the site, a funnel or a page) needs the "Custom code on pages (head/body scripts)" permission. It's on by default; an admin can turn it off for a role or a person. Custom CSS (the page's, a part's own, and a booking calendar's look) never needs it.
- Writing with AI uses the account's AI connection: its own key, else its agency's (see [AI connection](/help/ai-connection)).

## Pages

### Create a page with AI

1. Open **All pages** and click **New page**.
2. Choose **Write it with AI**.
3. Under **Describe the page**, say who it's for, what you're offering and what visitors should do. For example: "Landing page for our teeth whitening offer at ₹4,999, for working professionals in Pune".
4. Optionally set a **Page name** and **Web address** (made from the name if you leave it empty).
5. Click **Create page**. It takes 20 to 60 seconds. Business details come from your [Custom values](/help/custom-values) and brand kit.

If neither the account nor its agency has an AI key yet, you'll see "Connect your AI." Add a key in **Settings → AI** (an admin can do this), or choose **Start blank**. Once one is set, All pages shows "Using your AI connection" and whose key it is.

### Start blank

Choose **Start blank**, give it a **Page name** (and optionally a **Web address**), then click **Create page**. You get a simple template to edit.

### Create a website (HTML) page

1. Click **New HTML page**.
2. Enter the **Page name**, an optional **Web address** and paste the whole page into **HTML**.
3. Click **Create page**.

The HTML editor shows the code next to a live preview, with **Save draft**, **Publish** / **Update live page**, and **More** (page details, unpublish, delete). Pages link to each other by address alone (for example `href="about"`), which works on the app's links and on your own domain.

Forms on HTML pages: use `<form method="post" action="{{form_action}}">` with fields named `name` (or `first_name` / `last_name`), `email` and `phone`. Other fields are saved as a note. Email or phone is required. Add a hidden `_redirect` field (a path like `/thank-you` or an https link) to send people somewhere after sending. Each lead becomes a contact tagged `website-lead`, gets a deal at **New Lead** in a **Website Leads** pipeline (created on the first lead), and starts "Website form submitted" automations. You can also use one of your account's forms inside an HTML page so its own fields, tags and automations apply.

### All pages

**All pages** lists every page of the account in groups: one per funnel (its steps), one per website, and **Not in a funnel or website**. A funnel's checkout and link steps aren't pages, so a funnel can show fewer pages than steps; its group says which steps those are (for example "4 pages of 5 steps (Checkout isn't a page)"). Search by page name, address, funnel or website name, and use **Show** to see only pages in funnels, in websites or in neither. Admins can tick pages (or a whole group with the box in its header) and click **Add to website…** (pick the website, and whether they go in its menu; pages in another website move), **Publish**, **Unpublish** (asks first; the pages go offline and their drafts are kept; a step of a live funnel stays live, so unpublish the whole funnel instead), or **Delete…** (asks first; the pages are deleted for good, and any page that is a funnel step is kept). Each page shows its **Status**: **Draft**, **Live** or **Live · unpublished edits**, when it was last edited, and an **Open** link for live pages.

## Edit a section page

Open a page from the list. The editor saves as you go ("Saving…", "Saved").

- **Click any text** on the page to change it.
- **Toolbar**: **Brand colour**, font (**Modern font** or **Classic font**), page style (**Light** or **Dark**), **Undo** and **Redo** (Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y; up to 100 steps per visit), **Preview** (opens the draft in a new tab) and **Phone preview** (the draft at phone width, 390 px).
- **Publish** puts the page live. After more edits the button reads **Update live page**. Nothing changes on the live page until you publish.

### Sections

Hover a section for its controls: **Move up**, **Move down** (sections are reordered with these; funnel steps can also be dragged), **Duplicate**, **Copy to another page**, **Make global** (or **Detach from the global section**), **Rewrite with AI**, **Links, images & items** (the section's settings) and **Delete section**.

**Add section** offers three ways:

- **Describe it for AI** (with an optional section type), then **Write section**.
- Pick one of your **Global sections**.
- **Or add a blank one** from the section list: Hero, Features, Numbers, Testimonials, Pricing, FAQ, Text, Image, Image and text, Call to action, Form, Booking calendar, Video, Countdown, Gallery, Image slider, Tabs, Reviews, Logos, Steps, Team, Social links, Map, Header menu, Footer, Announcement bar, Progress bar, Audio, Divider / space and Custom code.

A page can have up to 40 sections. Some useful details:

- **Form** and **Booking calendar** sections show one of your forms or calendars.
- **Booking calendar look**: in the builder, select the calendar and open **Style** to change its colours and font, the card, the days, the time buttons, the time list's scrollbar and the steps, per device. By default the scrollbar is thin and rounded in your calendar's colour. What you see in the builder is what the live page and previews show.
- **Custom CSS**: the Theme panel's Custom CSS styles the whole page, and **Advanced → Custom CSS** on any part styles just that part (and what's inside it). Both show the same in the builder, previews and the live page.
- **Countdown** and the **Announcement bar** countdown can count to a date, or run for a set time (1 minute to 30 days) from each visitor's first visit (an evergreen timer).
- **Header menu**: logo, up to 8 links and a button; **Stay at the top while scrolling** is on by default.
- **Reviews** shows reviews you chose to show in [Reputation](/help/reputation) (1 to 24).
- **Map** uses Google Maps with no API key. **Audio** plays an https link to an .mp3, .m4a, .ogg or .wav file.
- **Video border and glow**: a video (the Video element, the Video section or the Locked video section) can have a **Border** and a **Glow**, both off until you turn them on in the video's settings. They use the page's brand colour (and change with it) unless you pick another colour; the border is 2 px unless you set a thickness from 1 to 12. Both follow the player's rounded corners on every screen size. Claude can turn them on for you through the MCP connector too.
- **Custom code**: your own HTML, CSS and JavaScript in a sandboxed frame. It's always as wide as the page and exactly as tall as what's in it, on every screen size: when the screen changes (a phone, turning it, the builder's phone preview) or images and fonts load, it fits again by itself, with no scrollbar of its own and no gap underneath. Heights in `vh` (like `min-height:100vh`) don't make it taller: it fits what's inside.
- Buttons linking to `#popup` open the page's popup form; `#popup:<form id>` opens another form.
- Each button can **Track click as Meta event** in the section settings.

Every section's settings also have **Background** (the page's, a light brand tint, the brand colour, dark or white) and **Show on** (phones and computers, phones only or computers only; the split is 768 pixels). The editor marks sections shown on one kind of screen only.

### Rewrite with AI

**Rewrite with AI** on a section: say what to change, or pick a quick option such as **Make it shorter**, **More persuasive**, **Friendlier tone**, **More professional** or **Translate to Hindi**. Your AI key is used.

### Global sections

Make a section (such as a header, footer or testimonials block) **global** to reuse it on many pages. Changing it on any page changes it everywhere: drafts at once, live pages when they are published. **Detach** makes one page's copy its own again. **More → Global sections** lists them with how many pages use each, to rename or delete. Deleting one keeps every page's copy.

### Copy a section to another page

Click **Copy to another page**, pick the page and **At the end** or **At the top**. The copy goes into that page's draft. HTML pages can't take sections.

### Popup form

**More → Popup form**: choose the **Form** shown in a pop-up when visitors click buttons linking to `#popup` (or **No popup**). Optionally set the pop-up header (**Heading**, image, **Line above the offer**, **Price**, **Offer line**). Choose **Open by itself**:

- **No, only from buttons**;
- **After some seconds** (1 to 300);
- **After scrolling down** (10% to 100%);
- **When they're about to leave (computers)**.

**How often**: **Once per visit**, **Once a week** or **Every time the page opens**. It doesn't open by itself again for someone who has sent the form.

### Page details and SEO

**More → Page details & SEO**: **Page name**, **Web address**, **Search title**, **Search description**, **Share image** (shown when the link is shared on WhatsApp, Facebook or LinkedIn; 1200 × 630 works best) and **Hide from search engines (left out of the sitemap too)**. Search details go live when you publish.

When you change a page's web address, the old address keeps working: visitors are sent on to the new one (a permanent 308 redirect, keeping UTMs).

### Other page actions (More menu)

**Tracking code** (code for this page only), **A/B test**, **Duplicate** (a draft copy), **Unpublish** (goes offline immediately) and **Delete page** (can't be undone).

## Funnels

A funnel is a ready-made set of pages, a popup form, automations, a pipeline, tags, custom values and (for webinars) a linked webinar. Everything starts as a **draft** with a setup checklist: nothing sends until you publish.

There are three ways to create one: ask your AI app (ChatGPT, Claude, Grok or any app that supports MCP) to build it straight into **Funnels**, click **Create funnel** and pick a funnel type, or build the pages yourself in the page builder. See [Create a new funnel (three ways)](/help/create-a-funnel).

### Funnel types

| Type | What you get |
|---|---|
| **Free webinar** | Registration page, thank-you page with the WhatsApp group, webinar room and replay, offer. Reminders before, follow-ups after. |
| **Paid webinar** | Sales page with a low ticket price (₹19 by default), order bump and VIP upgrade, then the same reminders and follow-ups. |
| **Long-form call booking** | Long sales page, application form with qualifying questions, booking page and call reminders. |
| **VSL call booking** | Short page with a video sales letter, a button that appears after the video, application and booking. |
| **CAM** | Course sales page (₹699 by default), checkout, welcome page, buyer onboarding and an assessment call after module 3. |
| **Lead magnet** | Opt-in page for a free guide or video, delivery page and a 7-day nurture. |
| **Paid VSL call booking** | Page with a pop-up form and a small payment (₹99 by default), a locked video that can't be skipped, then a "Book your call" button after the minutes you set. |
| **Lead generation** | Opt-in page with a name, email and phone form, a download page for your lead magnet, a pipeline stage and an optional delivery email. |
| **Start from scratch** | A blank funnel with no fixed steps. Add your own pages (opt-in, sales, order, upsell, thank-you, booking, webinar…), name and reorder them. |

Copy in the pages and messages is placeholder text: pages use [square brackets] and messages start with [EDIT].

**Videos for paid VSLs and evergreen webinars**: pick a video from your Library (click **Add from Library** next to the video link; MP4 or MOV, up to 20 GB), or paste a YouTube (unlisted) or Vimeo link. Longer videos go on YouTube or Vimeo. Google Drive links can't be added: Google limits how often a Drive file can be played, so viewers get stuck. A Drive video saved earlier still plays, but the funnel shows a warning to replace it.

### Create a funnel (admins)

1. Open **Funnels** and click **Create funnel**.
2. Under **Funnel type**, pick the type, then type a **Funnel name**.
3. For webinars, set the **Webinar date and time**, **Time zone**, **Webinar room** (our own room, Zoom or Google Meet) and **Reminders on WhatsApp**. You can change all of this later.
4. Click **Create funnel**.

Your plan limits how many funnels each client account can have.

Every page of a new funnel starts in your brand kit's main colour and font, and its forms, pop-ups and booking calendar follow the page, so every step matches from the opt-in to the thank-you page. A step you add later starts in the funnel's own look. To change the whole funnel at once, use **Funnel look** on the Settings tab. This works the same when an AI app builds the funnel for you.

### Funnels list and folders

The **Funnels** list shows each funnel with its first page, steps, domain, status, and its visitors, opt-ins and sales for the dates picked above the list (the last 30 days at first). Search by funnel name, a step's name or address, or the domain; filter by status and type; sort by last updated, name, visitors or sales; and switch between the list and a grid of thumbnails.

**Folders** keep funnels tidy (for example one per client offer or launch):

- Click **+** next to **Folders** (or **Add folder**) and type a name.
- Drag a funnel row onto a folder, or use **Move to folder** (**Out of the folder** takes it out). Tick several funnels, in the list or on the grid's cards (or every funnel shown, with the box at the top of the list or **Select all** above the grid), to move them together or **Delete…** them (asks first; their pages go too unless you tick **Keep the pages**; forms and automations stay); a new folder made while funnels are ticked takes them in.
- **All funnels**, **Live**, **Drafts** and **Not in a folder** are always there.
- A folder's menu renames or deletes it. Deleting a folder keeps its funnels (they go to **Not in a folder**).

Only admins can move funnels; everyone with access can see the folders.

### Funnel tabs

A funnel has seven tabs: **Steps · Stats · Sales · Tracking · Settings · A/B tests · Publishing**.

- **Steps**: the funnel's steps on the left and the selected step's details on the right (see "The Steps tab" below).
- **Settings**: **What this funnel created** (pages, forms, automations, pipeline, tags, webinar), the **Funnel look**, the funnel's **Domain** (admins: **Automatic**, or one of your live domains for the funnel's page and checkout links; a member portal's domain can't be used, and if the domain is removed the funnel goes back to Automatic), **Delete funnel**, and event title, date and time, length, time zone, webinar room and its **Zoom link** or **Google Meet link**, **Replay link**, **WhatsApp group link**, **Host name**, **Offer link** and **Price shown**, the **Booking calendar** and the **Product**. These fill `{{funnel.*}}` merge fields in pages and messages and are saved to the custom values `whatsapp_group_link`, `join_link`, `replay_link`, `offer_link` and `host_name`. Changing the booking calendar, product or WhatsApp channel only changes where the funnel's automations point (their triggers and "before the call" waits, or the channel on their WhatsApp steps); your messages, waits, deal names, tags and extra steps stay as they are, and you're asked first if a step would be added or removed (for example when WhatsApp moves from QR to the API or is turned off). To change the webinar room, unpublish first. **Reset automations to template** (under the funnel's automations) builds them again from the template, replacing your edits; it only runs when you click it and type RESET. For the WhatsApp API channel, the tab lists the **WhatsApp templates to submit** for Meta's approval.
- **Stats**: per step, for the dates you pick (see "Stats" below).
- **Sales**: **The funnel's product**, the **Checkout and offer steps**, each step's sales and revenue for the dates you pick, and the funnel's **Orders** (see "Sales" below).
- **Tracking**: the funnel's own Meta dataset (or **Use the site's dataset**), head / body code and automatic events.
- **A/B tests**: each page step's split test, with its results. See "A/B tests" below.
- **Publishing**: **Publish funnel** or **Unpublish**, every page's address and state, and the **Setup checklist**.

People who book on the funnel's booking page go straight to the funnel's next step (usually the thank-you page) instead of a "You're booked!" message. See [Calendars](/help/calendars).

The product and booking calendar drive the pipeline: paying for the product moves the person's deal (for example to "L1 purchased" or "Won") and booking on the calendar moves it to "Call booked". These only move deals already in the funnel's pipeline.

### The Steps tab

On the left are the funnel's steps, numbered in order, each with its address, a status dot and its key number for the last 30 days (the opt-in rate on opt-in, registration and booking pages, sales on sales, order and upsell pages, else views).

- **Click a step** to open its details on the right. The page doesn't reload, and the address remembers the step, so you can share or bookmark it.
- **Drag a step** (the grip) to reorder. Each form sends people to the next step after the page it's on, so the forms follow the new order.
- **+ Add step**: a **Blank page** on the funnel's address, a copy of a page, or an **Outside link**, with **Place it after**. In a live funnel a new page stays a draft until you click its **Publish**.

The right side shows the step's name, status (**Draft**, **Published** or **Unpublished changes**), page type, full live address (your connected domain's when there is one, with a QR code), **Preview**, **Edit with AI**, **Edit page** and, for a draft page in a live funnel, **Publish**. Under it are five tabs:

- **Overview**: a thumbnail, the last 30 days' numbers, the address, the next step, the forms on the page, and its tracking and A/B test.
- **Page settings**: name, web address, search title and description, share image, hide from search engines, and where the page's forms send people.
- **Stats**, **Tracking** (the funnel's Meta dataset, which automatic events this page sends, and the page's own code) and **A/B test**.

### Quick actions on a step

Every step card and the step's header have the same quick actions:

- **Pencil**: change the web address right there (lowercase letters, numbers and dashes; Enter saves, Escape cancels). The old address keeps working: visitors are sent on to the new one, and the funnel's forms are updated.
- **Gear** (**Quick settings**): name, web address, search title and description, share image, hide from search engines, the page's head and body code, and where its forms send people, in one save.
- **Open the live page** in a new tab. It's greyed out until the page is published; use **Preview** to see the draft.
- **Edit in a new tab**, **Preview the draft in a new tab** and **Copy the address**.
- **More** (⋯): **Duplicate step** (the copy is a draft page), **Copy to another funnel** (a copy with a new draft page becomes the other funnel's last step; this one stays), **Move to another funnel** (the step, its page, address and stats go to the end of the other funnel, and both funnels' forms are re-pointed), **Move up**, **Move down**, and **Remove or delete…**: remove the step but keep the page under All pages, or tick **Delete the page too** (its address stops working). The dialog shows what still points at the page first. A funnel needs at least one step.

For link or checkout steps, **Set a link**: a full https:// link or a funnel field such as `{{funnel.offer_link}}`.

### Publish a funnel

On the **Publishing** tab, click **Publish funnel**. This publishes every page, turns on the forms and automations, and opens the webinar. Before publishing:

- webinar funnels need a date and time in the future (a Zoom or Meet link can be added later in **Settings**, before the webinar starts; until then people who open the join link are asked to wait);
- if a page or message still has placeholder text ([EDIT] or the template's [square brackets]), you'll see "Finish the placeholder text first" with each page and automation listed. Edit them, or click **Publish anyway**. Messages that still have placeholder text are skipped, never sent to contacts, until you edit them.

Placeholder text never leaves the app: a message or broadcast that still has it can't be sent, and an automation can't be turned on while one of its steps has it.

**Unpublish** takes pages offline and pauses automations. People already registered keep their room link.

On the **Funnels** list, a live funnel with a problem shows **Live, needs attention** (amber) instead of **Live**, with the first problem underneath and all of them when you point at it: a page that isn't published, placeholder text on a live page (for example after **Publish anyway**), a checkout whose product is archived, or (for admins) a checkout whose payment gateway isn't connected, so it can't take payments. Fix it and the badge goes back to **Live**.

### Rename, duplicate or delete a funnel

**Rename** is in the funnel's menu (⋯) on the Funnels list and at the top of the funnel's page. Each funnel in a client account needs its own name. Its pages, forms and automations keep their names; a webinar funnel's webinar takes the new name unless you set an event title.

**Duplicate** makes a draft copy "<name> (copy)" with its own pages, forms (paused), automations (drafts), pipeline and webinar, all re-linked to each other. Contacts, submissions and stats stay with the original.

**Delete funnel** deletes the funnel and its pages, live ones included, so their addresses stop working. The confirmation says how many pages go. Tick **Keep the pages** to delete only the funnel; its pages then stay under **All pages**. A page that is also a step of another funnel is always kept. The funnel's forms, automations, pipeline and webinar stay, so delete those separately if you want. Deleting several funnels from the Funnels list works the same way.

## Websites

A website is a set of pages that share one **menu** (header), **footer** and **look**, optionally on its own domain. Open **Websites** in the left menu.

### Websites list

Each website shows its status (**Draft**, **Live** or **Unpublished changes**), domain, number of pages and views for the dates picked above the list (the last 30 days at first). Search by name, a page's name or address, or domain, and **Sort** by recently updated, name, most pages or most views. Folders work as on the Funnels list: **+** next to **Folders** to add one, drag a website row onto a folder (or tick websites, or every website shown with the box at the top, to **Move to folder**, **Publish** or **Delete…** them together; Delete keeps their pages unless you tick **Also delete their pages**), and **All websites**, **Live websites**, **Drafts** and **Not in a folder** are always there. Deleting a folder keeps its websites.

**New website** asks for a name. A website's menu (⋯) has **Rename**, **Open live site** (the home page, or another live page if the home page isn't live yet; greyed out with a hint until something is live), **Publish** (the menu, footer and look go live on every page, with any pages that have unpublished changes) and **Duplicate**, which makes a draft copy with a copy of every page, its page folders, menu, footer and look; the copy has no domain and nothing in it is live until you publish. **Copy to another client account…** (if you're an admin of another client account of the same agency) makes the same draft there, with copies of the forms its pages show. Booking calendars and products belong to this account, so they're cleared on the copied pages; menu links to pages outside the website are left out; and page tracking code comes along only if you may add custom code there. The message after copying lists what to set again. Your existing pages that weren't in a funnel were already put into a draft "<Business> website" for you, so start there if you have one.

### A website's tabs

- **Pages**: the page tree on the left (**All pages**, the site's page folders, and pages at the top level) and the site's pages on the right with their address, an **In the menu** switch, status, views and when they were last edited.
  - **Add page**: a **New page** (blank, in your brand colours) or **Add pages** that are in no website and no funnel yet.
  - **Add a page folder** to group pages (for example "Programs"). Drag a page row onto a folder to move it. Deleting a folder keeps its pages.
  - Each page row has the same quick actions as a funnel step: the **pencil** to change the address (the old one keeps working), the **gear** for **Quick settings**, **Open the live page**, **Edit in a new tab**, **Preview the draft in a new tab**, **Copy the address**, and a menu with **Publish page** (**Publish changes** when the live page is behind, **Publish again** otherwise), **Unpublish page** (live pages; asks first, then the page goes offline and its draft is kept), **Set as home page**, **Duplicate page**, **Move to folder**, **Remove from website** (the page is kept, at once) and **Delete page…** (asks first). Tick pages (or the box at the top for every page shown) to **Publish**, **Unpublish**, **Move to folder**, **Move to website** (another of your websites; add them to its menu there), **Remove from website** or **Delete…** several at once. Delete asks first, deletes the pages for good and keeps any page that is a funnel step (remove it from the funnel first).
- **Navigation**: the menu editor. Add pages of the site or a **Custom link…**, drag items to reorder, and indent an item to put it under the one above (one level of sub-items). Add an optional **Button** (for example "Get started") and the **Footer**'s text and links (for example "Privacy policy"). A preview shows the header and footer as you edit. **Save draft** keeps your changes as a draft; **Save and publish** puts the menu and footer on every page of the site. It doesn't publish edits you made to the pages themselves: if a page still has unpublished changes, the message and the badge at the top say so; publish it from the Pages tab (⋯ → **Publish changes**) or with **Publish changes** at the top.
- **Stats**: views and visitors per day and per page, in the account's time zone.
- **Tracking**: the site-wide Meta dataset and code that every page uses, and which pages have their own **Page code**.
- **Settings**: the **Website name**, **Home page** (opens at the root of the site's domain), the header and footer's **Logo**, **Main colour**, **Light** or **Dark** and **Font**, and **Delete website** (its pages are kept, in no website; tick **Also delete its pages** to delete them for good too, except pages that are a funnel step).
- **Domain**: **Connect a domain**, **Switch to another domain**, or **Disconnect**. Connect the domain itself first under **All pages → Domains** (see "Domains" below). Once connected, the domain's root opens the site's home page, and you can pick the domain's **404 page** (shown at addresses with nothing on them) and its **Favicon** right there. Redirects and robots.txt stay on the domain's own page.

### Publish a website

**Publish website** (or **Publish changes**) puts the menu, footer and look live on every page of the site and publishes its pages that have unpublished changes. Until then, visitors see the pages as they were. A page in no website, or in a website that was never published, has no site menu or footer.

## Stats

A funnel's **Stats** tab shows each step for the dates you pick, in the account's time zone:

| Column | Counts |
|---|---|
| Views | Times the step's page was opened |
| Unique | Visitors who opened it, each once |
| Opt-ins | Form submissions, webinar sign-ups and bookings made on the page |
| Opt-in rate | Opt-ins divided by unique visitors |
| Sales | The page's visitors who paid afterwards |
| Revenue | Those orders' amounts after refunds |

Robots, the app's previews and draft pages aren't counted. Checkout steps count paid orders of the step's product. Steps that aren't pages show "Not a page: no views". Views are kept for 100 days.

## Sales

The **Orders** card on a funnel's **Sales** tab lists the funnel's payments for the dates you pick, newest first:

- orders for the funnel's products (its checkout steps' products, else the funnel's product),
- orders by people who opened one of the funnel's pages before paying,
- and the upsells and downsells taken after those.

Each row shows when it was paid, the buyer (opens the contact), the product and the step it counts for, the amount after refunds, and **Came from**: the campaign and ad in the buyer's link. Click the date to open the order. The totals above count every order in the range, and **Export CSV** (next to the 7 / 30 / 90 days switch) downloads them all, up to 1000. It is there even before the first order, when the file has only the column names. You need access to **Payments** to see orders.

## A/B tests

Split the visitors of a live page between this page (A) and another version (B), at A's own address.

1. Publish the page first ("Publish this page first: tests split the visitors of a live page.").
2. Open **More → A/B test**.
3. Under **Start a test**, choose **Version B**: **A copy of this page (edit it, then publish it)** or another page of the same kind.
4. Set **Share of visitors who see B (%)** (1 to 99, default 50) and the **Goal**: opt-ins, bookings or sales.
5. Click **Start test**. Until B is published, everyone sees A.

Each visitor keeps the version they first saw. Results show visitors, opt-ins, bookings, buyers and sales per version. A winner is called once each version has at least 100 visitors and the result is 95% certain. **Change** adjusts the split or goal (visitors already split keep their version). **End test** lets you pick the **Winner** (or **No winner**); tick **If B wins, copy B's design into this page** to make B's design page A's (its address, funnel step and tracking stay). **Past tests** keeps finished results. One running test per page.

## Domains (admins)

Show your published pages on your own domain, such as offers.yourclinic.com.

1. Open **All pages → Domains** and click **Add domain**.
2. Type the **Domain** and click **Add domain**.
3. Add the DNS records shown (Type, Name / Host, Value / Points to) where you manage DNS for that domain. A subdomain usually gets a CNAME, a root domain an A record, sometimes with a TXT record to prove ownership.
4. Click **Check now**, or wait: it's checked automatically. DNS changes usually take a few minutes, sometimes up to an hour. HTTPS is set up automatically: the domain shows **Issuing SSL certificate** for 1–5 minutes, then **Connected**.
5. Choose the **Home page** shown at the domain's root. Each page is listed with its address, published pages first; pages that are **not published** or **unused** (in no funnel or published website) say so. If the chosen page isn't published, the root shows "Not Found" until you publish it or pick another. If the domain belongs to a website, pick it on the website's **Domain** tab instead: the root then opens the website's home page. Other published pages open at `https://<domain>/<page-address>`.

For a root domain like yourclinic.com, www.yourclinic.com is handled for you: it opens yourclinic.com. If your registrar has no www record yet, add a CNAME named www with the value cname.vercel-dns.com.

Statuses: **Waiting for DNS**, **Issuing SSL certificate** (DNS is verified; wait a few minutes, it's tried again automatically), **Connected** or **Problem** (the message says what to fix, then click **Try again now**). **Remove** disconnects a domain (pages on it stop opening there).

Once a domain is **Connected**, the links your contacts get also open on it: unsubscribe, booking and reschedule, webinar, checkout, invoice, document and review links. Until then, or if it shows **Problem**, they use the app's own address. Links you already sent there keep working. If you **Remove** a domain, links already sent on it stop working.

A domain marked **Member portal** opens your courses and community instead of pages. It's set up under **Courses & Community → Domain** (see [Courses](/help/courses)).

### Redirects and SEO

Click **Redirects & SEO** on a domain:

- **Redirects**: send an old address (for example `/old-page`) to a path on the domain or another website. **Permanent (301)** by default, or tick **Temporary (302): search engines keep the old address**. Up to 1,000 per domain. A published page at the same address always shows instead ("A page is live here"). The domain's root can't be redirected (choose its home page instead). A new or changed redirect can take up to 5 minutes to show.
- **On a community's domain** (marked **Member portal**), click **Redirects**. They work the same way, so links in older emails keep working after you move your community here: for example, send `/communities/groups/my-group/home` to `/`, your community's home. Your community's own pages always show instead.
- **Sitemap**: `https://<domain>/sitemap.xml` lists your published pages (except ones hidden from search engines) and updates by itself.
- **robots.txt**: your own text, or leave it empty to allow everything. A sitemap line is added if you leave it out.
- **Site settings**: a **404 page** (one of your pages, shown at addresses with nothing on them; visitors still get a 404 status) and a **Favicon** (a square PNG or ICO image link, at least 48 × 48).

## Tracking (Meta Pixel, Conversions API and code)

Admins manage tracking under **All pages → Tracking** (the whole site), on a funnel's **Tracking** tab, and per page (**More → Tracking code**).

- **Meta datasets**: click **Add dataset** and enter a **Name**, the **Dataset ID** (from Events Manager), an optional **Conversions API token** (stored encrypted and never shown again) and an optional **Test event code**. **Send test event** checks it. A dataset with a test code shows **Test mode**.
- **Which dataset a page uses**: its funnel's, or the site's default. Pick the default under **Every page → Default Meta dataset (all published pages)**, or click **Make default** on a dataset; it then shows **Default for all pages**.
- **Tracking health**: a checklist at the top (default dataset, published funnels without a dataset, test event code still on, the Conversions API token, the last event Meta accepted) and a red alert when Meta rejected a token or several events in a row failed. **Check token** asks Meta whether a dataset's token still works, without sending an event.
- **Automatic Meta events**: switches for Lead (form submit), Schedule (booking by a visitor), Purchase (paid order), Subscribe, StartTrial and CompleteRegistration (webinar sign-up), and **ViewContent on every page**. They are on until you switch them off, and each (except Lead, which uses the form's own Meta event) can be sent under another name. The server and the browser send the same event id, so Meta counts each once. PageView (always) and ViewContent go from the browser and the server too, with the same id, and a webinar's registration page loads the Pixel and fires CompleteRegistration there as well.
- **Tracking code**: head and body code (for example Microsoft Clarity or a Google tag) at three levels: site, funnel and page, in that order, up to 20,000 characters each.
- **Recent events**: every Conversions API event sent, skipped or failed, and why, with anything Meta said about it (kept 90 days).

The Meta Pixel loads on every published page with a dataset, on your own domain and on the app's own page links. Head and body code runs on your own domain only: on the app's own page links it's left out of section pages. Point ads at your own domain. Also verify the domain in Meta Business Settings → Brand safety → Domains. Every public page still saves visitor tracking (UTMs, ad click ids, landing page) for forms, bookings and checkouts, with no setup.

## AI connection (admins)

Page writing uses the account's AI connection in **Settings → AI** (the **AI connection** button on All pages): the account's own Claude (Anthropic), ChatGPT (OpenAI), Grok (xAI) or OpenRouter key, else the key its agency added for all its client accounts. Keys are encrypted and never shown again. See [AI connection](/help/ai-connection).

## How it connects

- **Forms** on pages and in pop-ups. See [Forms](/help/forms).
- **Calendars** through the Booking calendar section and funnel booking steps. See [Calendars](/help/calendars).
- **Automations**: "Visited a page" (a known contact opens a published page), "Website form submitted", and the funnel's own automations. See [Automations](/help/automations).
- **Payments**: checkout steps, products, order bumps and upsells. See [Payments](/help/payments).
- **Webinars**: webinar funnels create a linked webinar. See [Webinars](/help/webinars).
- **Opportunities**: each funnel has its own pipeline. See [Opportunities](/help/opportunities).
- **Custom values**: `{{custom_values.*}}` fill in on live pages. See [Custom values](/help/custom-values).
- **Library**: pick images from the media library. See [Library](/help/library).

## Use it from AI apps (MCP)

Pages:
- `list_pages`, `get_page`: list pages and read one (sections or HTML).
- `list_section_types`: the section types and their fields.
- `create_page`, `update_page`, `update_section`: build a section page or change its draft.
- `copy_section`: copy a section to another page.
- `list_global_sections`: the account's global sections.
- `create_website_page`, `update_website_page`: build an HTML page.
- `publish_page`, `unpublish_page`: put a page live or take it offline.
- `update_page_details`, `set_page_seo`, `set_page_popup`, `set_page_code`: name and address, SEO, the pop-up and page code.
- `duplicate_page`, `delete_page`.
- `get_brand_kit`, `update_brand_kit`: the account's brand colours, fonts and voice.

Funnels:
- `list_funnel_types`, `create_funnel_from_template`, `list_funnels`, `get_funnel`.
- `list_funnel_steps`, `add_funnel_step`, `update_funnel_step`.
- `update_funnel` (name, domain, settings and checklist; only what's passed changes), `publish_funnel` (on or off), `duplicate_funnel`, `delete_funnel`.
- `get_funnel_stats`: the Stats tab's numbers.
- `get_funnel_step`, `update_funnel_step_settings`, `move_funnel_step_to_funnel`, `duplicate_funnel_step`, `remove_funnel_step`, `delete_funnel_step`: a step's details and quick actions.

Folders: `list_folders`, `create_folder`, `rename_folder`, `delete_folder`, `move_to_folder` (funnels, websites, or a website's pages).

Websites:
- `list_websites`, `get_website`, `create_website`, `update_website` (name, domain, home page, menu, footer, look), `duplicate_website`, `delete_website`.
- `add_page_to_website`, `remove_page_from_website`, `create_page_in_website`, `set_page_in_menu`, `set_page_folder`.
- `update_page_settings`: a page's quick settings (the gear).
- `publish_website`: put the menu, footer and look live. `get_website_stats`: views and visitors.

A/B tests: `list_ab_tests`, `start_ab_test`, `update_ab_test`, `end_ab_test`.

Domains: `add_domain`, `verify_domain`, `list_domains`, `attach_domain`, `remove_domain`, `list_redirects`, `add_redirect`, `remove_redirect`, `set_robots_txt`, `set_site_settings`.

Tracking: `list_meta_datasets`, `save_meta_dataset`, `send_meta_test_event`, `get_tracking`, `set_tracking`, `get_tracking_health`, `check_meta_token`, `set_default_meta_dataset`.

## Troubleshooting

- **"Only admins can create and change funnels (they create automations and custom values)."** Ask an admin or your agency.
- **"Your plan allows N funnels per client account. Ask your platform admin to upgrade."** Delete unused funnels or ask your agency about a bigger plan.
- **"A funnel with that name already exists."** Pick another name.
- **"Set a webinar date and time in the future first (funnel settings)."** Update the date on the Settings tab, then publish.
- **"Unpublish the funnel first to change the webinar room or the WhatsApp channel (its automations are rebuilt)."**
- **"Another page already uses that web address."** / **"That web address is already used by another page in this account."** Each address must be unique in the account.
- **"A funnel needs at least one step."** You can't remove the only step.
- **"That's a website (HTML) page: sections can only be copied to section pages."**
- **Domains: "Use your own domain."**, **"Use a domain name, not an IP address."**, **"That domain is already connected to an account."** Check the domain you typed; a domain can only be connected to one account.
- **Redirects: "The domain's home address can't be redirected; choose its home page instead."**, **"A redirect can't point to itself."**, **"That address already redirects somewhere on this domain."**
- **My Pixel isn't firing on the page.** Check that the page's funnel, or **Every page**, has a dataset that's switched on, and that the page is published (look at **Tracking health**). Your head and body code runs only on your own connected domain, not on the app's page links.
- **"Adding or changing code needs the "Custom code on pages (head/body scripts)" permission."** It's on by default, so it was turned off for your role or for you. Ask an admin of the account or your agency to turn it back on.
- **Changes don't show on the live page.** Click **Update live page** (or publish the funnel). Global section changes reach live pages when those pages are published.
- **A drafted page shows a 404.** Drafts aren't public. Publish the page first.
- **The website's menu or footer doesn't show on the live pages.** Click **Save and publish** on the Navigation tab, or **Publish website**. **Save draft** doesn't change the live site.
- **A page is missing from the website's menu.** Turn on its **In the menu** switch on the Pages tab, or add it on the Navigation tab. Menu links only show pages that are published.
- **"That page isn't in this website."** Add the page to the website first (Pages → **Add page** → **Add pages**).
- **The open-live-page button is greyed out.** The page isn't published yet. Use **Preview** to see the draft, or publish it.
