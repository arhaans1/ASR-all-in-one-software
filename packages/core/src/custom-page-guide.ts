/**
 * "How to build a custom page for ASR": the short, complete guide an outside AI (MCP get_custom_page_guide) and Build
 * with AI follow when writing pages as whole HTML documents. The long version with background is docs/CUSTOM-PAGES.md;
 * keep the two in step.
 */

export const CUSTOM_PAGE_TOPICS = ["basics", "forms", "scoring", "popups", "booking", "personalise", "checkout", "funnels", "tracking", "publishing"] as const;
export type CustomPageTopic = (typeof CUSTOM_PAGE_TOPICS)[number];

const SECTIONS: Record<CustomPageTopic, string> = {
  basics: `## The page
- One complete HTML document (<!doctype html> … </html>), inline <style> and <script>, mobile first. Images: https links
  (upload_media / pick_library_media give you some). No build step, no frameworks that need one.
- Save it with save_custom_page (or create_website_page / update_website_page). It's a draft until published.
- To change part of an existing page, use edit_page_html with small exact find / replace edits (get_page_html with
  search finds the exact current text) instead of sending the whole page again.
- Scripts never see the app's sign-in or cookies. Don't rely on localStorage, cookies or window.top; on the account's
  own domain the page is served as written.
- Videos play right on the page: embed the player, never a picture or button linking to youtube.com or vimeo.com.
  <div style="position:relative;aspect-ratio:16/9"><iframe src="https://player.vimeo.com/video/VIDEO_ID" title="…"
  style="position:absolute;inset:0;width:100%;height:100%;border:0" allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
  allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>. An unlisted Vimeo video keeps its
  ?h=… code. YouTube: https://www.youtube-nocookie.com/embed/VIDEO_ID?playsinline=1&rel=0. Don't put a sandbox
  attribute on the frame (the player stays blank). A Library video: <video controls playsinline src="https…">.
- Don't add the Meta Pixel or other tracking base code: the account's tracking settings add it (set_tracking).
- Links to the app (checkout, booking) are full addresses on APP, so they work on the account's own domain too.`,

  forms: `## Forms (your own design, answers on the contact)
Write the form in HTML and let ASR make the matching form in Forms:

<form data-asr-form="auto" data-asr-form-name="Free masterclass registration">
  <input name="name" placeholder="Your name" required>
  <input name="email" type="email" required>
  <input name="phone" type="tel" required> <input type="hidden" name="phone_country" value="IN">
  <select name="goal" aria-label="Your goal"><option value="">Choose…</option><option>More leads</option><option>More sales</option></select>
  <div data-asr-error=""></div>
  <button type="submit">Save my seat</button>
  <div data-asr-success hidden>You're in!</div>
</form>

- On save, data-asr-form="auto" creates the form and the page is saved with its id in place of "auto" (the reply's
  forms[] has the id, each input's field and any warnings). Later saves add new inputs as fields; inputs you remove
  stop being required. To use an existing form write its id (list_forms / get_form give ids and input names).
- Input names: email, phone (mobile, whatsapp), name or first_name + last_name, company fill the contact. Every
  other name is a question: its answers are saved on the contact in a custom field with that key (made when missing),
  shown on the contact card and usable in automations ("Form submitted" filters, conditions), smart lists and tags.
- Labels come from data-label, aria-label, a wrapping <label>, <label for>, the placeholder, or a <fieldset>'s
  <legend> for radio and checkbox groups. Radios sharing a name are one question; checkboxes sharing a name are a
  multiple-answer question; one checkbox alone is a yes/no (consent).
- Hidden inputs are captured from the link (?source=… fills name="source"). Names starting with "_" and tracking
  names (utm_*, fbclid, gclid…) are not fields: the script sends tracking by itself.
- A form needs an email or phone input. Don't set action, method or submit handlers: the forms script (added for you)
  submits, validates (errors by input name in <div data-asr-error="NAME">), fires the Pixel Lead and follows the
  form's redirect (update_form settings.redirect_url) or shows [data-asr-success].
- Steps: wrap each step in <div data-asr-step> with <button type="button" data-asr-next> / data-asr-back, and
  <p data-asr-progress></p> (or the CSS variable --asr-progress). Each Next checks that step's required inputs.
- Form settings (tags, redirect, Meta event, confirmation email…) are set with update_form after the first save.`,

  scoring: `## Assessments (scores and outcomes)
- Points per answer: data-asr-score="3" on each radio or checkbox input and on <option>s (whole numbers, -1000 to 1000).
- Outcomes on the <form>: data-asr-outcomes='[{"label":"Cold","max":4,"redirect_url":"https://…/cold"},
  {"label":"Hot","min":5,"redirect_url":"https://…/book","tags":["hot lead"]}]' (first range that holds the total wins;
  leave out min or max for an open range; redirect_url must be a full https link: list_funnel_steps / get_page give
  live addresses; tags (default: the label) are added to the contact and start "Tag added" automations; message
  replaces the thank-you text, {{score}} and {{outcome}} filled in). The total is saved on the contact's Score field.
- In a redirect, {{score}} and {{outcome}} are filled in, e.g. https://…/book?tier={{outcome}}.
- Saving the page sets the form's scoring from the HTML. update_form settings.scoring (score_field_key: a Number
  contact field to keep the total) and settings.disqualify work too.`,

  popups: `## Pop-ups and embeds
- <button data-asr-popup="FORM_ID">Register free</button> (or <a href="#popup:FORM_ID">) opens the form in a pop-up.
  Put it on every call to action. Header: data-asr-popup-title, data-asr-popup-image (https), data-asr-popup-price="1999".
- data-asr-popup="#my-form" opens your own element (e.g. a hidden <div id="my-form"> holding a data-asr-form form).
- <div data-asr-embed="FORM_ID"></div>: the built-in form inline, sized to its content.
- Booking calendar inline: <iframe src="APP/book/CALENDAR_ID?embed=1" style="width:100%;height:680px;border:0"></iframe>
  (create_calendar, set_calendar_booking_questions).`,

  booking: `## Booking from your own design
- create_calendar (30-minute call, hours, time zone), set_calendar_booking_questions for its questionnaire, then
  get_booking_form_snippet: a starting <form data-asr-booking="CALENDAR_ID"> to style. get_calendar_slots shows the
  open times and each question's input name.
- Inside the form: <div data-asr-slots></div> (filled with .asr-day and .asr-time buttons, aria-pressed on the chosen
  one; a <select data-asr-slots> gets <option>s instead), inputs name (or first_name + last_name), email, phone, notes,
  and one input per booking question named by its label in snake_case (or its id). Answers are saved on the
  appointment and in a note on the contact.
- After booking: data-asr-redirect="https://…/thank-you" (a page of this account), else on a funnel step the
  funnel's next step (automatic: leave data-asr-redirect out there), else the calendar's page after booking; paid calendars go to their checkout first. Without either, [data-asr-success] shows, with
  <a data-asr-manage> (change or cancel) and <a data-asr-meeting> filled in. Errors show in <div data-asr-error="">.
- Qualify, then book: a data-asr-form form whose redirect (update_form settings.redirect_url, or an outcome's) is the
  booking page. That page knows the person: wrap the contact inputs in <div data-asr-hide-if-known> and they're hidden
  and not asked again. Send people who don't qualify elsewhere with the form's disqualify rules or a low-score
  outcome's redirect_url.
- From your own code: asrBooking.slots(id, {timeZone}), asrBooking.book(id, {startsAt, name, email, phone, answers}).
- The booking.js script is added for you on ASR pages; elsewhere add <script src="APP/booking.js" defer></script>.`,

  personalise: `## The visitor's name on the next page
- After a data-asr-form form (or any form with contact_link on in create_form / update_form), the page it sends people
  to (its redirect or an outcome's, on this account's pages) gets ?asr_c=… in its address: a signed link to the
  contact, never their details.
- <span data-asr-contact="first_name">there</span> shows their first name (last_name and name work too); the text inside
  stays when the name isn't known. Example: <h1>Thanks, <span data-asr-contact="first_name">friend</span>!</h1>
- <a data-asr-carry href="book-call">…</a> passes the link on to the next page (e.g. thank-you → booking).`,

  checkout: `## Selling
- create_product (price in rupees) → its checkout is APP/pay/PRODUCT_ID: link "Buy now" buttons there.
- A funnel's checkout step sells the funnel's product (update_funnel settings.offerProductId). Upsells and downsells
  after payment are set on the product (update_product); an upsell page's button can link to its own APP/pay/PRODUCT_ID.`,

  funnels: `## Funnels and websites
- A funnel: create_funnel_from_template (type blank) → save_custom_page with funnel_id for each step in order (or
  add_funnel_step with page_id). Forms on a funnel page (data-asr-form included) send people to the step after it,
  with the person's contact link, unless the form's redirect was set to another page.
- A website: save_custom_page for each page (slug = web address); link pages by address, e.g. href="about".
- Page title and description for search: the page's own <title> and <meta name="description">, or set_page_seo.`,

  tracking: `## Tracking
- Pixel / GA / GTM ids and extra head or body code: set_tracking (the account's, a funnel's or one page's).
- Every form submission carries the visit's UTMs, fbclid, gclid, fbc/fbp, landing page and referrer to the contact
  (no hidden inputs needed), and the Pixel and Conversions API count one Lead with the same event id.`,

  publishing: `## Checking and publishing
- get_preview_link gives a signed link to the draft. Test one submission with ?utm_source=test.
- Publish only when the person asks: publish_page (one page), publish_funnel (all steps) or save_custom_page with
  publish: true. Live addresses: /p/ACCOUNT/SLUG, and the account's connected domains (list_funnel_steps).
- Every save keeps a version (list_page_versions, restore_page_version).`,
};

/** The guide (or one topic of it). `origin` fills in the app's address. */
export function customPageGuide(origin: string, topic?: CustomPageTopic): string {
  const parts = topic ? [SECTIONS[topic]] : CUSTOM_PAGE_TOPICS.map((t) => SECTIONS[t]);
  const head = topic ? "" : `# Building a custom page for ASR\nTopics: ${CUSTOM_PAGE_TOPICS.join(", ")} (pass topic to read one).\n\n`;
  return (head + parts.join("\n\n")).replace(/\bAPP\//g, `${origin}/`).replace(/\bon APP,/g, `on ${origin},`);
}
