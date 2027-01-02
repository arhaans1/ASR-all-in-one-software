# Custom-designed pages and forms

Design pages any way you like (by hand, or with Claude Code or another AI) and keep everything the app does with a
form: the contact is created or matched, tags are added, "Form submitted" automations run, lead validation and the
email typo hint apply, the visit's ad tracking (UTMs, fbclid, gclid, Meta cookies, landing page, referrer) is saved,
and the Meta Pixel and Conversions API count one Lead with one event id.

There are four ways to put a form on a custom page. All of them use one script:

```html
<script src="https://crm.asrmediapro.com/forms.js" defer></script>
```

On our own pages (HTML website pages and section pages) the script is added for you when the page uses it. On a
client's own domain you can write `src="/forms.js"` so every request stays on that domain.

| You want | Write |
| --- | --- |
| Your own form design | `<form data-asr-form="FORM_ID">` with inputs named `email`, `phone`, `first_name`… |
| A button that opens a form in a pop-up | `<button data-asr-popup="FORM_ID">Apply now</button>` (or a link to `#popup:FORM_ID`) |
| The built-in form inline, sized to its content | `<div data-asr-embed="FORM_ID"></div>` |
| Your own HTML inside a section page | Add a **Custom code** section |

`FORM_ID` is the form's id: open the form under **Forms**; it's in the address and in the **Share** box, which also
has the pop-up and embed code ready to copy.

## 1. Your own form design (headless forms)

```html
<form data-asr-form="FORM_ID">
  <input name="name" placeholder="Your name" required>
  <input name="email" type="email" required>
  <input name="phone" type="tel">
  <input type="hidden" name="phone_country" value="IN">
  <select name="budget" required><option value="">Budget</option><option>Under 1L</option><option>1L+</option></select>
  <label><input type="checkbox" name="consent" required> I agree to be contacted</label>
  <div data-asr-error=""></div>
  <button type="submit">Send</button>
  <div data-asr-success hidden>Thanks! Check your WhatsApp.</div>
</form>
```

How input names are matched to the form's fields (`packages/core/src/headless-forms.ts`):

- **Contact details**: `email`, `phone` (also `mobile`, `whatsapp`, `phone_number`, `tel`), `first_name`, `last_name`,
  `name` / `full_name` (split into first and last name), `company`, `consent` (also `agree`, `terms`).
- **Phone country**: `<phone input name>_country`, `country_code` or `phone_country`, two letters (`IN`). Without one the
  form's usual country rules apply.
- **Questions**: the question's label in snake_case ("What's your budget?" → `whats_your_budget`), or the field's id
  (shown in the form builder).
- **Contact custom fields** on the form: their field key (e.g. `city`).
- **Hidden fields** on the form: their link parameter (e.g. a hidden field filled from `?coupon=` is `coupon`).
- **Checkboxes** (several answers): repeat the same name, or send one value separated by commas.
- **Consent**: any checked value counts as yes.
- **Tracking** (`utm_*`, `fbclid`, `gclid`, `fbc`, `fbp`…): read as tracking, never as answers. The script sends the
  visit's tracking with every submission; you don't need hidden inputs for it.
- Names starting with `_` are controls (`_hp` is the spam trap the script adds). Anything else that doesn't match a field
  is kept with the submission (up to 10 values) and shown on it.

Validation is the form's own: required fields, email and phone checks (emails and phones are also checked as people
leave the field when the form has lead validation on), show-if rules and disqualifying answers. Errors come back by
**your input names**:

- `<div data-asr-error="email"></div>` shows the error for the `email` input (the script adds one under the input when
  there isn't one). Inputs with an error get `aria-invalid="true"` for styling.
- `<div data-asr-error=""></div>` shows general errors.

After a submission the Pixel event fires with the server event's id, then the visitor goes to the form's redirect, or
`[data-asr-success]` is shown (the inputs are hidden), or the form is replaced by its thank-you message. The form gets
`data-asr-loading` while sending and fires `asr:submitted` / `asr:error` events (with `event.detail`) if your page
wants to react.

### AI answer check

With the form's **AI answer check** on (docs/FORMS.md) your own form needs no changes: while the answers are read the
script shows "Your application is being reviewed…" (or your own `<div data-asr-reviewing hidden>`), sets
`data-asr-loading` and fires `asr:review`; reasons come back by input name in `[data-asr-error="name"]`; the visitor edits
and sends the same form again; after the last try the form is replaced by the final message. The Lead pixel event fires
only on a pass. Posting to the endpoint yourself: send the 422 answer's `review.token` back as `review` with the next try.

### Steps

```html
<form data-asr-form="FORM_ID">
  <div data-asr-step>
    <input name="name" required><input name="email" type="email" required>
    <button type="button" data-asr-next>Next</button>
  </div>
  <div data-asr-step>
    <label><input type="radio" name="budget" value="Under 1L" required> Under 1L</label>
    <label><input type="radio" name="budget" value="1L+"> 1L+</label>
    <button type="button" data-asr-back>Back</button>
    <button type="submit">Apply</button>
  </div>
  <p data-asr-progress></p>   <!-- "Step 1 of 2"; data-asr-progress="bar" sets the element's width instead -->
</form>
```

Each Next checks the step's required inputs and the email/phone checks. The form gets `data-asr-current="2"` and the CSS
variable `--asr-progress: 50%` for your own progress bar. Server errors jump back to the step with the problem.

### Without JavaScript

A plain `<form method="post" action="https://crm.asrmediapro.com/api/forms/FORM_ID/headless">` works too: the visitor
goes to the form's redirect or sees a short thank-you page. Add your own hidden tracking inputs (`utm_source`…) in that
case; the script isn't there to send them.

### Building it through MCP (AI apps)

An AI app can build the whole flow (landing page, its own form design, funnel, live on the client's domain):

1. `list_custom_fields` / `create_custom_field` (label, type, choices; returns the **key**; a name already
   used returns that field's key).
2. `create_form`: fields by kind (`first_name`, `last_name`, `email`, `phone`, `company`, `custom` with
   `custom_field_key`, questions `text`, `textarea`, `select`, `radio`, `checkboxes` (with `options`),
   `date`, `number`, `consent`, `signature`, `hidden` with `param`, `heading`, `page_break` for steps),
   `required`, `show_if`, and settings (`tags`, `redirect_url`, `meta_event`, `layout`, `submit_label`,
   `success_message`, `answers_group`, `save_first_step`, `validate_leads`, `ai_check`, `phone_country` (docs/FORMS.md
   "Phone country"), assessment `scoring` and
   `disqualify`, docs/FORMS.md "Scored surveys"), and `funnel_id` to add it to a template funnel: the funnel's
   form automations (e.g. W1, which creates the deal) then also start on this form (`add_form_to_funnel`
   does the same for an existing form; `wire_automations: false` only lists it). The reply has the form id,
   each field's **`input_name`** (the name the `<form data-asr-form>` input must use, checked to fill that
   field; `also_accepted` lists the other names), and `headless_html`, a starting form with one input per
   field. `get_form` returns the same; `update_form` renames, replaces the field list (pass the ids from
   `get_form` to keep fields and their saved answers) and/or changes some settings.
3. `create_website_page` with `<form data-asr-form="<id>">` using those input names.
4. `add_funnel_step` (admins) with `page_id` (and `position`, `publish: true`), or `publish_page`.
   `list_funnel_steps` shows the steps with their live links, including the account's connected domains
   (`https://<domain>/<slug>`, the domain's home page at `/`).

The core is `packages/core/src/form-spec.ts` (`createFormFromSpec`, `updateFormFromSpec`,
`formInputNames`, `headlessFormSnippet`); the checks are the form builder's (`saveFormInput`).

### Forms from your HTML

You don't have to make the form first. Write `data-asr-form="auto"` and saving the page (the editor's Save draft,
`save_custom_page`, `create_website_page` / `update_website_page`, Build with AI) makes the form in **Forms** from the
HTML's own inputs and saves the page with the new form's id in its place:

```html
<form data-asr-form="auto" data-asr-form-name="Business assessment">
  <label>Your name <input name="name" required></label>
  <input name="email" type="email" required>
  <fieldset><legend>Monthly revenue?</legend>
    <label><input type="radio" name="revenue" value="Under 1L" required> Under 1L</label>
    <label><input type="radio" name="revenue" value="1L+"> 1L+</label>
  </fieldset>
  <button type="submit">See my score</button>
</form>
```

- **Field keys are the input names.** `email`, `phone` (and the usual spellings), `name`, `first_name`, `last_name`,
  `company` fill the contact. Every other input is a question whose answers are saved **on the contact** in a custom
  field with that key (made when missing), so they show on the contact card and work in "Form submitted" filters,
  automation conditions, smart lists and tags. Hidden inputs take their value from the link (`?source=` fills `source`).
- **Kinds** come from the input: `type="email"`, `type="tel"`, `number`, `date`, `<textarea>`, `<select>`, radios
  (one question per name), checkboxes sharing a name (several answers), one checkbox alone (yes / no, consent).
- **Labels** come from `data-label`, `aria-label`, a wrapping `<label>`, `<label for>`, the placeholder, or a
  `<fieldset>`'s `<legend>` for radio and checkbox groups. Choices come from `<option>`s (a first option with an
  empty value is a prompt, not a choice), radio and checkbox values.
- Left out: names starting with `_`, tracking names (`utm_*`, `fbclid`…), `*_country`, buttons, file and password inputs.
- With a form's id instead of `auto`, inputs the form doesn't have are added as fields; fields whose input was removed
  stop being required (never deleted: their answers stay). Saving a page's first HTML again (still `auto`) updates the
  form the page already has (the one with the same `data-asr-form-name`, else the one in the same place) instead of
  making another.
- On a funnel step's page, the form goes on to the funnel's next step (with the visitor's `asr_c` link) unless its
  redirect was set to another page.
- The form needs an email or phone input. Nothing here stops the page saving: problems come back as warnings. The
  editor shows **Fields detected** (each input → its field, "New form" / "Updated", warnings) after Save draft; MCP
  replies have the same list as `forms`.
- Form settings (tags, redirect, Meta event, confirmation email) are set in Forms or with `update_form`.

### Scores and outcomes

An assessment can carry its scoring in the HTML: `data-asr-score="3"` on radio and checkbox inputs and on `<option>`s
(whole numbers, -1000 to 1000), and the outcomes on the form:

```html
<form data-asr-form="auto" data-asr-form-name="Quiz"
  data-asr-outcomes='[{"label":"Cold","min":0,"max":4,"redirect_url":"https://…/cold"},
                      {"label":"Hot","min":5,"max":100,"redirect_url":"https://…/book","tags":["hot lead"]}]'>
```

Saving turns scoring on and replaces those questions' points (and all outcomes, when given). Each outcome: `label`,
`min` and / or `max` (leave one out for an open range: `{"label":"Qualified","min":5}`, `{"label":"Not yet","max":4}`),
optional `tags` (default: the outcome's label), `message` and `redirect_url` (a full https link; `{{score}}` and
`{{outcome}}` are filled in). The visitor goes to the matching outcome's page (docs/FORMS.md "Scored surveys"); the
contact gets the outcome's tags and their total in the **Score** number field (made when missing; another field can be
chosen in the form's Scoring settings). Code: `packages/core/src/html-form-sync.ts`.

### Building through MCP in one call

`get_custom_page_guide` gives an outside AI the rules (all of this file, short); `save_custom_page` saves a whole page
(new, or `page_id`), syncs its forms, can add it to a funnel (`funnel_id`, `position`) and publish it, and returns the
forms, a preview link and the live address (docs/MCP-TOOLS.md "Custom pages"). To change part of a page later,
`get_page_html` (with `search`) and `edit_page_html` (exact find / replace) change only that part.

### Editing in the preview

The HTML page editor shows the code and the preview side by side (or either alone):

- **Edit text**: click text in the preview and type over it (Enter or clicking away keeps it, Esc cancels; Shift+Enter
  adds a line break). Only that element's part of the code changes. Bold, links and other inline formatting inside it
  stay. Click an image to give it a new https address (its `srcset` is removed so the new picture shows).
- **Find in code**: click anything in the preview and its code is selected on the left.
- **Ask AI**: a chat with the account's own AI key that changes the page (docs/AI-BUILDER.md "In the page editor").
  With Find in code on, the element clicked in the preview goes with the next message, so the AI changes only that part.
  Unsaved code is saved first; each change can be undone from the chat.
- **Undo preview edit** steps back through these changes; the draft is saved as usual (Save draft, Ctrl+S) and every
  save is in Version history.
- How: the preview (only the editor's, never a published page) is a copy of the page where each element carries
  `data-asr-src` (its place in the code, `mapHtmlSource` in `packages/core/src/html-source-map.ts`) and, when its content
  is text, `data-asr-text`. A small script (`apps/web/src/lib/html-edit-bridge.ts`) reports clicks and typed text to the
  editor with postMessage; the editor writes the change into the code. Text in `<head>`, scripts, styles, SVG and
  elements without a closing tag (for example a `<p>` left open) can be found in the code but not typed over.

### The visitor's name on the next page

After a form made from a page's HTML (`data-asr-form`; other forms when their `contactLink` setting is on, MCP
`contact_link`), the page it sends people to (the form's redirect, or an assessment outcome's) gets `?asr_c=…` in its
address when it's one of this account's pages (the app's own addresses and the account's connected domains; never
outside sites). It's a signed link naming the account and the contact for 30 days, never their details
(`packages/core/src/contact-links.ts`).

- `<span data-asr-contact="first_name">there</span>` shows their first name (`last_name` and `name` work too); the
  text inside stays when the name isn't known. `GET /api/forms/contact-link?t=<asr_c>` returns only `firstName` and
  `lastName`, read on the server (`app.contact_link_contact`, `app_service` only) after the link is checked.
- `<a data-asr-carry href="book-call">` passes the link on to the next page.
- A booking form on a page with the link books that contact without asking again (below).

### Booking from your own design

`<form data-asr-booking="CALENDAR_ID">` books on a calendar from your own design (`/booking.js`, added for you on ASR
pages that use it; elsewhere `<script src="https://crm.asrmediapro.com/booking.js" defer></script>`):

```html
<form data-asr-booking="CALENDAR_ID" data-asr-redirect="https://…/thank-you">
  <div data-asr-slots></div>              <!-- day buttons .asr-day and time buttons .asr-time (aria-pressed) -->
  <div data-asr-hide-if-known>             <!-- hidden when the page has a contact link -->
    <input name="name" required> <input name="email" type="email" required> <input name="phone" type="tel">
  </div>
  <select name="whats_your_budget" required><option value="">Budget</option><option>Under 1L</option><option>1L+</option></select>
  <div data-asr-error=""></div>
  <button type="submit">Book my call</button>
  <div data-asr-success hidden>Booked! <a data-asr-manage href="#">Change or cancel</a></div>
</form>
```

- Times: `GET /api/book/<calendar>/slots?tz=<visitor's time zone>&days=<n>` (also MCP `get_calendar_slots`): the
  same open times and questions as the booking page, grouped by date (each question with the `inputName` to use). A `<select data-asr-slots>` gets `<option>`s.
- Lengths to choose from (docs/CALENDARS.md): when the calendar offers other lengths (`calendar.lengths` in the times),
  a `duration_minutes` select or radio group in the form reloads the times for the length picked (`&duration=<minutes>`)
  and books that length. `get_booking_form_snippet` adds the select for you.
- Questions: the calendar's booking questions (`set_calendar_booking_questions`), each input named by its label in
  snake_case or its id. Answers are saved on the appointment and in the contact's booking note.
- Booking: `POST /api/book/<calendar>` (CORS) with the page's input names; `contact_token` (the page's `asr_c`) fills
  in the contact's name, email and phone on the server when the page didn't ask.
- After booking: paid calendars go to their checkout; otherwise `data-asr-redirect` (this account's pages only, the
  contact link passed on), else on a funnel step the funnel's next step (the published page carries it in
  `<meta name="asr-next-step">`), else the calendar's page after booking, else `[data-asr-success]` with `[data-asr-manage]`
  and `[data-asr-meeting]` links. The Meta Pixel's Schedule event fires with the server's event id. The form fires
  `asr:booked` / `asr:error`.
- **Qualify, then book**: a `data-asr-form` form whose redirect (or a high-score outcome's) is the booking page; people
  who don't qualify go elsewhere through the form's disqualify rules or a low-score outcome.
- From your own code: `asrBooking.slots(id, {timeZone, days, duration})`, `asrBooking.book(id, {startsAt, name, email, phone, answers, duration_minutes})`.
- MCP `get_booking_form_snippet` writes a starting form for a calendar. Code: `packages/core/src/headless-booking.ts`,
  `booking-script.ts`, `apps/web/src/app/api/book/[calendarId]/`.

## 2. Pop-up forms

Any button or link with `data-asr-popup="FORM_ID"`, or a link to `#popup:FORM_ID`, opens the form in a pop-up. This
works on HTML pages, on section pages (set a button's link to `#popup:FORM_ID`) and on outside sites with the script.
An address ending in `#popup:FORM_ID` opens it when the page loads.
The phone's Back closes only the pop-up and the visitor stays on the page (docs/FUNNELS.md "Back closes the pop-up"). A page
script that uses `history.state` keeps its own keys.

- A header above the form, in the GHL sales page order (title, image, kicker line, offer line, then the form):
  `data-asr-popup-title="Hair Growth Blueprint"` (`data-asr-popup-heading` still works),
  `data-asr-popup-image="https://…/bundle.png"` (a transparent bundle or collage; https only),
  `data-asr-popup-kicker` ("Take your next step" by default when there's an image or price; `""` hides it),
  `data-asr-popup-price="1999"` (shows "Get Hair Growth Blueprint for ₹1,999") and `data-asr-popup-offer` to write that
  line yourself. Empty attributes fall back to the form's own Pop-up header (docs/FORMS.md). The image shrinks so the
  whole pop-up fits the screen without scrolling (375px phones and 1366×768 laptops included).
- `data-asr-popup-width="640px"` changes the width (520px by default).
- The box takes the form's look: background, text colour, font, heading font and corners. On a funnel step, set the
  funnel's look (`set_funnel_look` with theme tokens) and the funnel's forms get colours, fonts, gradient button and
  corners that match the page (docs/FUNNELS.md "Funnel theme").
- On the app's own addresses, without a pages host (docs/FUNNELS.md "The pages host"), HTML pages run sandboxed, so the form frames inside them post their messages with origin
  `"null"`. forms.js accepts those only from a frame it made itself; that's what lets the box fit its height, take the
  form's look and move on to the next step there (before, those messages were dropped).
- Multi-step forms, lead validation, the one-question-per-screen layout and the form's own CSS all work in the pop-up.
- The pop-up carries the page's tracking into the form: the latest and first ad visit (utm_source, utm_medium,
  utm_campaign, utm_term, utm_content, fbclid, gclid…), `fbc` / `fbp`, the landing page and the first referrer.
- After the submission the page around the pop-up fires the Pixel event (same event id as the Conversions API copy)
  and follows the form's redirect; otherwise the thank-you message shows in the pop-up.
- `data-asr-popup="#my-form"` opens an element of the page instead (for example your own `data-asr-form` design, kept
  hidden on the page) and puts it back when closed.
- Escape, the × button or a click outside closes it. From your own code: `asrForms.open("FORM_ID")`, `asrForms.close()`.

The section page's own popup form (any button linking to plain `#popup`) still works as before, and has the same header: the page editor's Popup form dialog (heading = program title, image, line above the offer, price, offer line), or MCP `set_page_popup` (`new_form: true` creates the usual opt-in form for it); empty fields fall back to the form's Pop-up header.

The pop-up's box takes the form's background and text colour and fits the form's height. A form whose theme has
**Match page** on takes this page's look (background, heading colour, font, and the main button's colours, border,
corners and shadow, read from the button that opened it or the page's first solid button); see docs/FORMS.md
"Design (theme)". Forms never follow a visitor's dark mode.

## 3. Embeds

`<div data-asr-embed="FORM_ID"></div>` puts the built-in form in the page in a frame that grows and shrinks with the
form, with the page's tracking and the same redirect and Pixel handling as pop-ups. The old iframe embed code
(`/f/FORM_ID?embed=1`) still works; it doesn't carry the parent page's tracking or look. The booking page embed
(`/book/CALENDAR_ID?embed=1`) is transparent too and never in dark mode; give its iframe a height (about 640px). On a
funnel step the page takes over once they've booked: the Pixel's Schedule event and the funnel's next step
(docs/CALENDARS.md "Booking calendar in a funnel"). A form on the same page only saves their details: it shows its
thank-you message and never skips the booking.

## Videos

Embed the player, so the video plays right on the page on phones and computers:

```html
<div style="position:relative;aspect-ratio:16/9">
  <iframe src="https://player.vimeo.com/video/VIDEO_ID" title="Watch the video" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen style="position:absolute;inset:0;width:100%;height:100%;border:0"></iframe>
</div>
```

YouTube: `https://www.youtube-nocookie.com/embed/VIDEO_ID?playsinline=1&rel=0`. An unlisted Vimeo video keeps its `?h=…`
code. Pages are put right as they're served (`inlineVideos` in `packages/core/src/inline-videos.ts`): a watch or share link as the
frame's `src` becomes the player's address, and `playsinline`, `allow`, `allowfullscreen` and a referrer policy YouTube accepts
are added where missing; the saved HTML stays as written. Don't put a `sandbox` attribute on the frame. On the app's own
addresses players need the pages host (docs/FUNNELS.md "The pages host"); on the client's domain they just work.

## 4. Custom code sections

On section pages, **Add section → Custom code** takes your own HTML, CSS and JavaScript. It runs in a sandboxed frame
(its own origin: it can't read the page, the visitor's session or cookies; code with a video player runs on the pages host, docs/FUNNELS.md) that is always as wide as the page and as
tall as its content, with no scrollbar of its own and no space left over. The height is measured again whenever it can
change: the screen's width (a phone, a rotated screen, the builder's phone preview), fonts and images loading, and the
code changing its own content (`codeDocument` in `apps/web/src/components/page/code-block.tsx`). It's measured from
the content itself, so `html,body{height:100%}` in the code doesn't stop the frame from shrinking (the frame sets html
and body to their content's height), and an element sized in `vh` counts only as tall as what's inside it (in the frame,
`100vh` is the frame's own height). Inside it,
`data-asr-form` forms and `data-asr-popup` buttons work with the page's tracking; pop-ups open over the whole page and
the Pixel event fires on the page. Links open in the main window.

For a whole page of your own HTML, make a **website (HTML) page** instead (docs/FUNNELS.md "Websites").

## Tracking on outside pages

On our own pages the script uses the page's tracker (`window.asrTracking`). On any other site it keeps its own, in that
site's storage:

- first ad visit and latest ad visit (all `utm_*` keys, `fbclid`, `gclid`, `msclkid`), kept across pages and visits,
  the same way the GHL sales-page pop-up kept first-touch UTMs;
- the landing page and the first outside referrer;
- Meta's `_fbc` cookie from `fbclid` (and `_fbp` when the Pixel hasn't set one), so the Conversions API can match the visitor;
- a visitor id and a session id.

`asrForms.tracking()` returns what a submission would send. Hidden inputs named after tracking keys (`utm_source`, …)
are filled for pages that read them themselves, and `data-asr-param="coupon"` on a hidden input fills it from `?coupon=`.

## The built-in form's design

Under **Forms → your form → Settings**:

- **Layout**: all questions (one screen per "New step" break), or one question per screen.
- **Custom CSS**: start selectors with `.asr-form`. Parts: `.asr-field` (with `data-kind="email"` etc.), `.asr-label`,
  `.asr-input`, `.asr-field-error`, `.asr-progress`, `.asr-buttons`, `.asr-submit`, `.asr-next`, `.asr-back`,
  `.asr-form-error`, `.asr-success`. The form has `data-step="2"` on later steps. Use `!important` to beat built-in colours.

## Prompt for Claude Code (copy and paste)

Replace the form ids, then give this to Claude Code (or another AI) with your design brief:

```text
Build a landing page as a single self-contained HTML file (inline CSS and JS, no build step). It must work with
the ASR CRM forms script. Rules:

1. Load the script once, at the end of <head>:
   <script src="https://crm.asrmediapro.com/forms.js" defer></script>
2. Lead form: use <form data-asr-form="FORM_ID"> with your own design. Name inputs exactly:
   name (or first_name and last_name), email (type="email"), phone (type="tel") plus a hidden
   <input type="hidden" name="phone_country" value="IN">, and for each question the snake_case of its label
   (e.g. "What's your budget?" -> whats_your_budget). Use required on required inputs. Radio buttons share one name;
   checkboxes for several answers repeat the same name. A consent checkbox is name="consent".
3. Do not add action, method, fetch or submit handlers to the form, and no hidden tracking inputs: the script
   submits it, fills UTMs, fbclid, gclid, fbc/fbp, landing page and referrer, fires the Meta Pixel Lead with the
   right event id and follows the form's redirect.
4. Errors: put <div data-asr-error="INPUT_NAME"></div> under each input and <div data-asr-error=""></div> above the
   submit button. Style [aria-invalid="true"] inputs. Style form[data-asr-loading] for the sending state.
5. Thank-you: add <div data-asr-success hidden>…</div> inside the form (shown when there's no redirect).
6. Multi-step (optional): wrap each step in <div data-asr-step>, with <button type="button" data-asr-next> and
   <button type="button" data-asr-back>; use <p data-asr-progress></p> or the CSS variable --asr-progress for progress.
7. Every call-to-action button that should open the form in a pop-up gets data-asr-popup="FORM_ID" (for the built-in
   form) or data-asr-popup="#apply" to open your own form kept in a hidden element with id="apply". Optional:
   data-asr-popup-title="<program>", data-asr-popup-image="<https bundle image>", data-asr-popup-price="1999"
   (kicker and offer line are filled in) and data-asr-popup-width="600px".
8. No file uploads and no CAPTCHA. No other form or tracking libraries. Don't add the Meta Pixel base code: the CRM
   adds it from the account's tracking settings.
9. Mobile first, fast: compress images, lazy-load below the fold, no external fonts unless asked.
```

Then upload the file as a website (HTML) page in the funnel (or paste it into a Custom code section), publish, and test
one submission with `?utm_source=test` in the address: the contact should show the UTM under **Tracking details**.
