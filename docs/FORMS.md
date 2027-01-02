# Forms

Public forms are the hosted link (`/f/<id>`), the iframe embed, the Form section in pages and the
popup opt-in on funnel pages. All of them render `PublicForm`
(`apps/web/src/components/forms/public-form.tsx`), which posts to `/api/forms/<id>/submit`. That
endpoint calls `submitForm` (`packages/core/src/forms.ts`) through `withAnon` and the
`app.submit_form` function.

Forms also run on custom-designed pages (docs/CUSTOM-PAGES.md): your own `<form data-asr-form="<id>">` posting by
input name to `/api/forms/<id>/headless` (`submitHeadlessForm`, the same `submitForm` path), pop-ups
(`data-asr-popup`) and auto-height embeds (`data-asr-embed`) from the forms script (`/forms.js`). The form's
**Layout** (one question per screen), **Theme** (below) and **Custom CSS** (`.asr-form` selectors) are under its settings.

AI apps build forms through MCP: `create_form`, `update_form`, `get_form` (fields by kind, contact custom
fields by key, hidden link fields, steps, tags, redirect, Meta event, assessment scoring and disqualify rules;
the reply lists each field's input name for a custom page), with `list_custom_fields` / `create_custom_field`.
`create_form` with a `funnel_id` (or `add_form_to_funnel` for an existing form) lists the form under that funnel
and, unless `wire_automations` is false, adds it to the funnel's "Form submitted" / "Form started" automations
next to the template's own form, so a custom sales form also creates the deal. See docs/CUSTOM-PAGES.md
"Building it through MCP".

## Build with AI

Forms → **Build with AI** drafts a whole form from a sentence, for example "A free consultation request for a dental
clinic: name, WhatsApp number, email, the treatment they want and the best time to call". It runs on the client
account's own AI key (Settings → AI; one AI request from the plan, billed to their Claude, ChatGPT, Grok or
OpenRouter account).

- The AI is given the field kinds, the account's contact custom fields (key, type and choices, so a matching question
  fills the existing field instead of a new one) and the business facts (custom values). It returns the same shape as
  the MCP tool `create_form`: the fields (contact details, custom fields, questions with choices, rating, consent,
  headings and steps, show-if and jumps) and some settings: button label, thank-you message, tags, layout, and, when
  the description asks for them, scoring with outcomes and disqualify rules.
- The look, the pop-up header, redirects and the Meta event are left to the person (anything else the AI sends is
  dropped, and redirect links are cleared).
- Its answer goes through the form builder's own checks (`checkNewFormSpec`: an email or phone question, custom field
  keys that exist, choices, show-if and jumps that point at real fields, scoring points on real questions), at most 25
  fields. If a check fails, the problem is sent back once for a fixed answer; if that fails too, nothing is saved.
- The form is saved and opens in the form builder with a short summary; it collects nothing until it's on a page or
  its link is shared.

Code: `packages/core/src/form-ai.ts` (`buildFormWithAi`, `checkAiForm`), the dialog in
`apps/web/src/app/s/[subAccountId]/forms/build-with-ai.tsx`.

## Design (theme)

Every form has a **Theme** (form builder → Theme; `settings.theme`, `packages/core/src/form-theme.ts`). Public forms
(the link, embeds, pop-ups, Form sections and funnel pop-ups) and the booking page **never follow the app's dark
mode**: their `<main>` has `data-light-page` and `globals.css` keeps the dark tokens off any page that has one, so a
visitor's dark-mode phone can't turn labels white on a white card.

- **Style**: light (default) or dark: the starting colours.
- **Colours**: background (behind the form: the pop-up box, the hosted page, an embed), card (a panel around the
  fields), labels and text, input background / border / text, button background / text / border. Empty ones follow
  the style (or the page, below).
- **Font** (any Google font, loaded from Google Fonts), **corners** (0–40 px) and **button shadow** (none, soft,
  strong, or lengths and colours).
- **Button gradient** (`buttonGradient`, a second colour: the button fades from its background to it) and **heading
  font** (`headingFont`, for the form's title and step headings). A funnel's look sets both (docs/FUNNELS.md "Funnel
  theme"); with Match page the page's gradient is used unless the form has its own button colour.
- **Match page**: take the look of the page the form is on. On our section pages and funnels: the page's theme
  (light or dark, the brand colour on the button, serif if the page is serif). On HTML pages and outside sites, the
  forms script reads the page's computed styles (background, heading colour, font, and the main button's colours,
  border, corners and shadow) and sends them with the pop-up or embed (`asr_style`); the server keeps only colours,
  font names, numbers and shadows made of lengths and colours (`decodePageLook`). The form's own colours still win.
  Funnel template forms, and MCP `create_form` with a `funnel_id`, start with Match page on.
- The theme becomes CSS scoped to the form (`formThemeCss`, inside `:where()` so it's as weak as one class): the
  form's **Custom CSS** comes after it and still wins.
- The pop-up box (forms.js and funnel pop-ups) takes the form's background, text colour, heading font and corners
  (a little rounder than the inputs) and fits the form's height.

MCP: `create_form` / `update_form` take `settings.theme` (`preset`, `match_page`, `background`, `card`, `text`,
`input_bg`, `input_border`, `input_text`, `button_bg`, `button_text`, `button_border`, `button_shadow`, `font`,
`radius`; the funnel look also sets `buttonGradient` and `headingFont`); only the keys given change and `null` clears one. Bad values are refused with a message.

Decided, not deferred:
- **No file uploads on public forms, ever.** Signed-out visitors never write to Storage.
- **No CAPTCHA.** Lead validation (below), the hidden spam-trap field and the per-IP rate limit
  do that job.

## Save answers on the contact

Every form saves its answers on the contact. The old "Save answers on the contact" switch
(`settings.saveAnswers`) is always on now: the setting is kept only so older forms still parse, and
`false` is ignored (an older form gets its fields mapped the next time it's saved). Every question
(short / long answer, dropdown, single and multiple choice, date, number; not consent, hidden,
headings or the contact's own fields) is saved in its own contact custom field, shown on the
contact's page in the left column (the Details tab on phones) under its field group:

- Saving the form calls `mapFormAnswerFields` (`packages/core/src/custom-field-groups.ts`), which
  runs `app.form_answer_fields(form, questions, group)`. That function makes each missing field
  once, in a group named after the form (or the system group "Qualifying details" when
  `settings.answersGroup` is `qualifying`), and returns the key, stored on the question as
  `customFieldKey`. Renaming the question keeps the key, so answers keep going to the same field.
  New choices on a question are added to the field's choices.
- It runs for anyone who can edit forms (the funnels module), even without permission to change
  custom fields; it only ever adds fields, choices and the form's group.
- Field types: text→text, textarea→textarea, select→select, radio→radio, checkboxes→multi_select,
  date→date, number→number. Two forms asking the same question (same label and type) share a field;
  a same-named question of another type gets its own (`…_2`).
- On submit, `validateSubmission` turns each checked answer into the field's value
  (`answerToCustomValue`; a multiple choice is stored as a list, so choices with commas are safe) and
  `app.submit_form` keeps only keys that exist on the account. `app.get_public_form` returns those
  fields' definitions (never read-only ones).

Custom fields sit in groups (`custom_field_groups`): Contacts → Custom fields → Fields | Groups.
Every account has two system groups, "Qualifying details" and "Tracking details" (read-only
fields filled by tracking); they can be moved but not renamed or deleted. Deleting another group moves its
fields to Ungrouped. The old `folder` text on fields mirrors the group's name for one release
(a trigger keeps the two in step, and writers that only send `folder`, such as fields copied from a
template, are put in the group of that name); a later release stops writing it.

## Signature fields
- "Signature (drawn)" is a question kind: the visitor signs in a box with a finger or mouse (Clear starts
  again). Required signatures need a real drawing (at least three points), not a tap.
- No file is uploaded or stored (signatures aren't files; see "File upload" for questions that take one). The strokes are kept as vector data in the
  response's answer: `signature:v1:` and an SVG path of straight segments in a 600 x 200 box
  (`M12,40L15,42…`), at most 4800 characters (long drawings are thinned to fit). The server accepts only
  that shape (`signaturePath` in `packages/core/src/form-signature.ts`).
- Submissions show the signature as a small image; the contact note, the team notification email and
  `answerText` say "Signed (drawn signature)" instead of printing the data. "Save answers on the contact"
  leaves signatures out.
- Headless forms (`data-asr-form`) accept a signature only as that same encoded value.

## File upload
- "File upload" is a question kind: the visitor attaches a PDF, Word (DOCX), Excel (XLSX) or PowerPoint (PPTX) file
  or a photo (JPG, PNG, WebP, GIF or HEIC). Nothing else is offered or accepted (no executables, HTML, SVG, text or
  macro files). Each question's largest file is 10 MB unless it sets its own ("Largest file (MB)" in the builder,
  `maxMb` on the field, at most 25 MB: the bucket's limit). Required file questions need a file.
- A question takes one file unless it allows more ("Allow up to (files)", `maxFiles`, at most 5), and every kind above
  unless it ticks only some ("File types", `fileTypes`: `pdf`, `word`, `excel`, `powerpoint`, `image`; none or all
  ticked means all). The picker offers only those types, the upload route refuses others, and the byte check on submit
  refuses a file whose content is another type (a Word file renamed .pdf on a PDF-only question).
- When the file is picked, the browser asks `POST /api/forms/<form>/upload` (`fieldId`, `name`, `size`) for a one-time
  upload address and sends the file straight to Storage (requests to the app stop at 4.5 MB on Vercel). The address
  is only given for a published (active) form whose question takes a file, in the form's own folder of the private
  `form-files` bucket (`<account>/<form>/<random>.<ext>`), within the question's limit, at most 10 a minute per visitor
  (IP) and 300 a minute per form. The route never takes the file itself: Vercel stops requests at 4.5 MB. The question's value is
  then a signed upload token (`ffu1.…`, 2 hours) naming that path, the question and the file's name.
- When the form is sent and every other answer passed (so a refused email never costs the upload), the server reads
  each file back and checks its bytes: documents must be what their name says and have no macros; photos are stored
  again as WebP (at most 2400 px, metadata such as GPS removed) and the original removed; anything else is removed and
  the question shows what's wrong. The answer then holds the file's name as its `value` and the stored file as
  `file` (`{ path, name, size, type }`) in `form_submissions.answers` (`packages/core/src/form-files.ts`). On a
  question that takes several, the value is a list of tokens (at most `maxFiles`), and the answer holds the names
  joined with ", " as its `value` and the stored files as `files` (a list of the same); `formAnswerFiles` reads either.
- The server key is used for this only (CLAUDE.md): visitors have no Supabase session. The team downloads a file from
  **Submissions** (the file's name is a link) with its own session: a one-minute signed link, after their own read of
  the response (RLS, the funnels module) listed it; storage RLS gives the `form-files` bucket to the same people.
  The MCP endpoint's `get_form_file` gives a 10-minute signed link the same way. Notes, the team email, the CSV export
  and automations see the file's name.
- Files no response lists (a form never sent, a response deleted, an account removed) are removed by the jobs tick a
  day after they were stored (`app.orphan_storage_files`).
- Headless forms (`data-asr-form`) and custom HTML pages don't take files. "Save answers on the contact" leaves file
  questions out.

## Rating questions
- "Rating (stars or 0–10)" is a question kind with two scales: **1 to 5 stars** (default) or **0 to 10**
  ("How likely are you to recommend us?", NPS). The visitor taps a star or a number (arrow keys work;
  tapping the same one again clears an optional answer).
- The scale is kept as the question's choices ("1".."5" or "0".."10"), so show-if conditions, disqualify
  rules, survey points and jumps work on ratings like on choices (e.g. a 0–6 answer jumps to a "What
  could we do better?" step, a 9–10 answer skips to the end).
- With "Save answers on the contact", the answer is saved in a number field, so contact filters
  (is more than / is less than) and smart lists can find unhappy or happy customers.
- AI tools (MCP `create_form` / `update_form`): `{ "kind": "rating", "scale": "stars" | "nps" }`;
  `get_form` returns the scale. Custom-designed forms send the number as the answer.

## Jump to a step

In a multi-step form, a **dropdown** or **single choice** question can send people ahead depending on
their answer. Open the question → **Jump ahead**, and for each answer pick one of these:
- *Continue as normal*;
- *Go to step: …* (any "New step" further down);
- *Finish: submit the form*.

- The jump happens when they go to the next step. Questions after it in the same step still show.
  With **one question per screen**, the jump happens right after the question.
- Skipped questions aren't asked, aren't required and aren't saved. They don't count for scores
  or disqualify rules. Show-if rules still apply within the steps they do see.
- Hidden link fields are never skipped.
- Saving checks every jump: only dropdown, single-choice and rating questions can jump, the answer must be
  one of the choices, and the target must be a step further down. Removing a step or a choice
  removes its jumps.
- AI tools (MCP `create_form` / `update_form`): `jumps: [{ "equals": "No", "to": "<page_break id>" | "submit" }]`
  on a select or radio field. `get_form` lists `step_breaks` with their ids.
- Code: `visibleFields` in `packages/core/src/form-schema.ts`. The same function runs in the browser
  (steps) and on the server (checks), so both always agree.

## Scored surveys
- "Scoring (quiz or assessment)" in the form builder gives answers of choice questions (dropdown, single and
  multiple choice, contact choice fields) points from -1000 to 1000. Only answers the visitor could see count
  (show-if rules apply); multiple choice adds up every ticked answer.
- Outcomes (up to 10) are score ranges, checked in order: the first that holds the total wins. An outcome can
  replace the thank-you message (`{{score}}` and `{{outcome}}` are filled in; empty keeps the form's message),
  send them to its own page, and add tags (to start "Tag added" automations). No outcome matching keeps the
  form's usual thank-you. In an outcome's (or the form's) page link, `{{score}}` and `{{outcome}}` are filled
  in URL-encoded, e.g. `https://…/book?assess_score={{score}}&assess_tier={{outcome}}` passes them to the
  booking page.
- AI tools (MCP `create_form` / `update_form`): `settings.scoring` `{ enabled, points: { "<field id>": { "<answer>":
  points } }, outcomes: [{ label, min, max, tags, message, redirect_url }], score_field_key }` and
  `settings.disqualify` `{ rules: [{ field_id, equals }], tags, message, redirect_url }`. Only the parts given
  change (points and outcomes are replaced as a whole); giving points turns scoring on.
- Disqualify rules win: a disqualified lead sees the disqualify message and gets no outcome tags.
- The total is added to the response ("Score: 7 (Warm)", also in the contact note and the team email) and,
  when a Number contact field is chosen, saved there for smart lists and automation conditions. With no Number
  field yet, "New Number field…" in that list adds one on the spot (default name "Assessment score"; admins only,
  `ensureNumberContactField`, which reuses a Number field of the same name).
- How it's stored: `settings.scoring` (`scoringSchema` in `packages/core/src/form-schema.ts`). The server works
  out the score, puts `survey_score` / `survey_outcome` (an index into the form's own outcomes) in the
  response's meta after dropping any `survey_*` keys the visitor sent, and `app.submit_form` adds that
  outcome's tags and the score field. Visitors can't choose an outcome or a score.

## Confirmation email

Settings → **Confirmation email** sends the person who filled the form in a short email of the
form's own (subject and message, with merge tags), from the client account's own email: built-in
email (Amazon SES) unless the account connected its own SMTP. Turning it on needs a subject, a
message and an email question on the form.

- Tags: `{{contact.first_name}}`, `{{contact.last_name}}`, `{{contact.name}}`, `{{contact.email}}`,
  `{{form.name}}`, `{{form.answers}}` (every answer, one per line, signatures as "Signed"),
  `{{location.name}}`; `{{tag | fallback}}` for empty values.
- The tick (`/api/jobs/tick`, every minute) claims each new response once
  (`form_submissions.confirmed_at`, `app.form_confirmations_due`, service only) and queues the email
  with `app.queue_system_email`, so it shows in the contact's conversation and counts as email usage.
- Not sent for disqualified responses, addresses that bounced or complained, or the same person on the
  same form again within an hour (a double submit, or someone typing another person's address
  twice). Only responses from the last 30 minutes are picked up, so switching it on doesn't email
  older ones.
- Visitors never see the email's settings (the public form gets it switched off).
- Longer follow-ups, WhatsApp or anything with waits: a "Form submitted" automation.

## Save the lead after the first step

For multi-step forms, such as the call funnels' two-step application. In the builder: **Lead
quality → Save the lead after the first step** (`settings.saveFirstStep`). It's off by default and
on for the call-booking templates.

- **What it does:** when the visitor clicks Next on step 1, `PublicForm` posts the step's values to
  `POST /api/forms/<id>/start`. That endpoint allows 10 saves per IP per form in 10 minutes and has
  the same spam trap as submitting.
- **On the server:** `saveFormLead` checks only step 1's fields, with lead validation if the form
  has it on, then calls `app.save_form_lead` (anon, SECURITY DEFINER). The function:
  - refuses forms that haven't switched this on;
  - needs an email or phone;
  - finds or creates the contact and keeps any custom fields from step 1;
  - adds the note "Started the form … (first step saved)" at most once a day;
  - starts **"Started a form"** automations (`form_started`, optionally narrowed to one form).
- **What doesn't happen:** no submission is recorded, so "Form submitted" automations, team
  notifications and the form's tags wait for the real submit.
- **Following up:** pair the trigger with the goal **"They submit a form"**, so the follow-up
  stops when they finish. The call funnels' W0 does this.
- **When the save fails:** field errors keep the visitor on step 1. Any other failure (offline, a
  server error) lets them carry on, because the final submit saves them anyway.
- **Put name, phone and email on step 1.** A first step without an email or phone saves nothing.

## Lead validation

A per-form toggle in the builder: **Lead quality → Validate emails and phone numbers**
(`settings.validateLeads`).
- **On for every form unless someone switched it off:** new forms (Form builder, funnel opt-ins,
  page popups) and forms saved before the toggle existed (no `validateLeads` key: the schema default
  is `true`). Only an explicit `false` turns it off. (Until December 2026 a missing key read as off,
  so a Form-builder form saved by an older version skipped every check.)

### When it runs
- **As the visitor leaves an email or phone field (blur):**
  - Phones are checked in the browser.
  - Emails get the syntax check in the browser, then `POST /api/forms/<id>/check`. That endpoint
    allows 30 checks per IP per form in 10 minutes and runs `checkFormField`.
  - The error shows under the field, with a red border. An email that passes every check (including
    the server's) gets a green border and a small "Verified email" tick; a valid phone gets "Valid number".
    Editing the field clears the tick until it's checked again. "Checking…" (a spinner) and the tick sit
    inside the field, at its right edge, so nothing below moves as the visitor leaves the field: a line
    appearing under it would push the consent box or Submit down mid-click and the click would miss.
  - An error line can't sit inside the field, so it waits for the tap that moved focus away to land: on a
    phone the blur comes in the middle of the tap, and a line shown right then would push the consent box
    down so the tap missed it (the box stayed unticked and Submit stayed off). The form notes each pointer
    press; a check that blurs within 800 ms shows its result after the next click (or 500 ms).
- **After a check failed:** Next and Submit stay disabled until the field is fixed.
- **While a check is running:** Next and Submit stay on. A click waits for the running check (the same
  request, not a second one) and then carries on, or shows the error. (They used to turn off as the check
  started; a click already on its way, such as the one right after ticking the consent box, then landed on a
  disabled button and was lost, so the visitor stayed on the page.)
- **Clicking Next or Submit on an unchecked field:** the field is checked first.
- **On submit:** the server runs every check again (`checkLeads` in `submitForm`), so a script
  that skips the page gets the same answer.

### Email (`packages/core/src/lead-check.ts`, `lead-check-server.ts`)
1. **Syntax:** a normal `local@domain.tld` address. Errors read "Enter a valid email address, like
   name@example.com."
2. **Lookalikes of the big providers are refused with the fix** (`suggestEmailDomain` in
   `lead-check.ts`, browser and server, before the MX lookup: typo domains like `gmaio.com` are
   registered to catch mistyped mail, so they have mail servers). The error reads "Did you mean
   arhaans@gmail.com?" and the form shows a **Use arhaans@gmail.com** button that fixes it in one tap.
   - Providers: Gmail, Googlemail, Yahoo, Ymail, Hotmail, Outlook, Live, iCloud, Rediffmail, Proton.
   - A blocklist of common misspellings (`EMAIL_TYPO_LABELS`: gmaio, gmial, gmai, gnail, gmal,
     yaho, hotmial, outlok, iclod, rediffmal…), plus edit distance (a swap of neighbouring letters
     counts as one edit): one edit for names of 5–6 letters, two for longer ones, none for "live".
   - The right name with a wrong ending: `.con`, `.cm`, `.co`… (`gmail.co`), and any ending but
     `.com` for single-domain providers (`gmail.co.in`, `gmail.org`).
   - Never flagged: the mainstream list, real providers with similar names (mail.com, email.com,
     gmx, aol, cloud.com…), and a big provider's other countries (yahoo.co.id, outlook.de,
     hotmail.fr).
   - Website (HTML) page forms get the same check on the server (the error page or JSON says
     "Did you mean …?").
3. **Mainstream providers pass without a lookup:**
   - Gmail / Googlemail
   - Yahoo (incl. ymail, rocketmail)
   - Hotmail / Outlook / Live / MSN
   - iCloud / me / mac
   - Proton
   - Zoho
   - Rediffmail
4. **Throwaway domains are blocked.** The list comes from `disposable-email-domains-js`, which
   wraps the community `disposable-email-domains` list (CC0). Update the package to refresh it.
5. **Any other domain must receive mail.** A DNS MX lookup must return at least one mail server.
   - A missing domain or a "null MX" (`.`) is rejected.
   - Timeouts (3 s) and DNS server errors let the lead through, so a DNS hiccup never loses a
     lead.
   - Results are cached for an hour per server instance.
6. **Optional, off by default: a paid mailbox checker** (see below).

### Phone
- **Number check:** `libphonenumber-js` with India as the default country (the visitor can pick
  another). Closed, the country picker shows only the flag and dial code (🇮🇳 +91), so it fits at
  375px; opened, the browser's own list shows the country names. The default country comes from
  the visitor's IP (the hosting header), else India.
  - The same picker is on booking pages, webinar registration and checkout
    (`components/forms/phone-input.tsx`); those forms send the number as E.164 when it parses,
    else as typed, so the server's own check still applies.
  - The number must be valid for its country.
  - Indian numbers must be mobiles (6–9 followed by 9 digits).
  - Saved as E.164.
- **Junk check:** all-same digits (9999999999) and runs up or down (1234567890, 9876543210) are
  rejected.
- **Optional, off by default: a paid line type check with Twilio Lookup** (see "Paid phone checker" below).
- **Optional, off by default: a one-time code over WhatsApp or SMS.**
  - Turn it on per form with `settings.verifyPhoneOtp`, and register a provider with
    `setPhoneOtpHook({ send, verify })`.
  - The form then sends `<phoneFieldId>__otp`, which the server verifies.
  - No provider is wired yet, so the setting does nothing until one is.

### Paid mailbox checker (per agency, optional)
Agency settings → **Email checking on forms**:
- **Who:** agency owners and admins (`team.manage`).
- **What they set:** ZeroBounce or NeverBounce, their own API key, and an on/off switch. Each
  check is billed to the agency's own account with that service.
- **How the key is stored:** encrypted with `APP_ENCRYPTION_KEY`, in
  `agency_mailbox_checkers.encrypted_key`.
  - Saved through `app.save_mailbox_checker`.
  - The column can't be selected by any API role.
- **How it's read:** the submit endpoint calls `app.form_mailbox_checker(form_id)` through
  `withService`. That function returns the key only when the checker is on for the agency and the form's
  subaccount uses it (see "Which subaccounts use the paid checks").
- **What gets rejected:**
  - ZeroBounce: `invalid`, `spamtrap`, `abuse`, `do_not_mail`.
  - NeverBounce: `invalid`, `disposable`.
- **When the service is down or out of credits:** the lead is accepted with the free checks.
- **Runs only on submit,** not on blur, so each lead costs at most one check.
- The provider endpoints (`api.zerobounce.net/v2/validate`, `api.neverbounce.com/v4/single/check`)
  follow the providers' public docs. They haven't been tried against a live account.

### Paid phone checker: Twilio Lookup v2 (per agency, optional)
Agency settings → **Phone verification (Twilio Lookup v2)**, right below Email checking. It asks Twilio what kind of
line a number is (Line Type Intelligence; Line Status isn't used):
- **Who:** agency owners and admins (`team.manage`).
- **What they set:** their Twilio Account SID and Auth Token, an on/off switch, and what to block: virtual / burner VoIP
  (`nonFixedVoip`, on by default), fixed VoIP (`fixedVoip`, off) and landlines (`landline`, off). Each lookup is
  billed to the agency's own Twilio account.
- **How the account is stored:** both values are encrypted with `APP_ENCRYPTION_KEY` in `agency_phone_checkers`
  (`encrypted_sid`, `encrypted_token`), saved through `app.save_phone_checker`. No API role can select those columns;
  the page gets only the last 4 characters of each. A field left empty keeps what's saved.
- **How it's read:** the submit endpoints (`/submit` and `/headless`) call `app.form_phone_checker(form_id)` through
  `withService`, which returns the account only when the checker is on for the agency and the form's subaccount uses it
  (see "Which subaccounts use the paid checks").
- **Order, so nothing wastes a credit:** the free number and junk checks run first, then the email checks (and the
  one-time code, if any). Twilio is asked last, once, on submit only (never on blur), and only if everything else
  passed and the form has lead validation on.
- **The request:** `GET https://lookups.twilio.com/v2/PhoneNumbers/<E.164>?Fields=line_type_intelligence` with Basic
  auth, 4 s at most (`twilioLineTypeChecker` in `lead-check-server.ts`).
- **What gets rejected** (422 on the phone field):
  - `valid: false`, and landlines when blocked: "Please enter a valid mobile phone number."
  - `nonFixedVoip` / `fixedVoip` when blocked: "Please use a real mobile number, not a virtual or VoIP number."
  - `tollFree`, `premium`, `pager` and `voicemail` always, whatever is ticked: no person signs up with those.
  - Everything else is accepted (`mobile`, `personal`, `sharedCost`, `uan`, `unknown`).
- **It fails open:** a timeout, a network or HTTP error, a refused account, or a carrier error code (such as 60601: Canada
  needs Twilio's approval) logs a warning, without the number, and the lead is accepted.
- **Test a number** runs one live lookup with the saved account and rules, whether or not the checker is on, and shows
  valid or not, the line type, the carrier and whether a form would accept it. It reads the account with
  `app.agency_phone_checker(agency_id)` (`withService`) only after the person's own read of the setting passed RLS. A
  number the free check refuses is never sent to Twilio.
- Not covered, like the mailbox checker: website (HTML) page forms, bookings, webinars and checkout.
- It follows Twilio's public docs and hasn't been tried against a live account.

### Which subaccounts use the paid checks
A paid check runs on a submit only when all three levels say so:
1. **Agency:** the key (or Twilio account) is saved and the check is switched on (Agency settings).
2. **Subaccount:** Agency settings → **Paid checks by subaccount**, by owners and admins (`team.manage`). Each check has
   its own scope, `selected` (the default) or `all` (every subaccount, new ones too), in the checkers' `scope` column.
   While it's `selected`, each subaccount has its own switch per check (`sub_account_lead_checks.email` / `.phone`).
   Without a choice, the agency's own workspace (`kind` `internal`) is on and clients are off.
3. **Form:** Form settings → Lead quality → **Validate emails and phone numbers** (`settings.validateLeads`).

The free checks depend only on the form's switch. `app.lead_check_state(sub_account_id, 'email' | 'phone')` is the one place
that decides levels 1 and 2 (`on`, `account_off`, `agency_off`); the two `app.form_*_checker` functions use it. Changes go
through `app.save_lead_check_accounts` (all or nothing). The form builder's note under Lead quality reads
`app.lead_check_status`, for anyone who can edit the account's forms. MCP: `get_lead_check_accounts`,
`set_lead_check_accounts`. Migration 1520 put every existing checker on `selected`, so clients stopped using the paid
checks until they're switched on.

## AI answer check

A per-form toggle in the builder: **Lead quality → AI answer check** (`settings.aiCheck = { enabled, instructions,
model }`, off by default), with an **AI qualification training** section. After the visitor submits, the account's AI reads the
answers: gibberish, "test", very vague answers and people the owner doesn't want are turned down politely, question by
question, and can fix their answers on the spot. MCP: `ai_check: { enabled, instructions, model }` in the form settings.
Visitors never get the instructions (`app.get_public_form` and `toPublicForm` leave them out).

### Who may use it
Like the paid checks, three switches must all be on (`app.form_ai_state`: `on`, `account_off`, `agency_off`):
1. The super admin's, per agency: Super admin → agencies → **AI answer check** (`agency_ai_lead_checks.enabled`, off by
   default; `app.set_agency_ai_lead_check`; MCP `get_ai_lead_check_agencies`, `set_agency_ai_lead_check`).
2. The agency's, per subaccount: **Agency settings → AI answer check by subaccount** (`scope` `selected` or `all`, and
   `sub_account_lead_checks.ai`; the agency's own workspace starts on, clients off; `ai_settings.manage` or
   `team.manage`, section `ai_lead_check`: owners, agency admins and roles with "AI settings and keys", also linked from
   Agency → AI settings;
   `app.save_ai_lead_check_accounts`; MCP `get_ai_lead_check_accounts`, `set_ai_lead_check_accounts`).
3. The form's own.

Where it's off, forms behave as if their switch were off: leads go straight through and booking pages behind them are
open. It only ever runs on the subaccount's own AI key or its agency's, never a platform key, so ASR is never charged.
Without a key the builder shows "Connect your AI key" and every lead goes through. Migration 1543 turned it on for ASR
Media Pro's agency and the Meta App Review Demo account; no form uses it until someone turns it on there.

### AI qualification training
Nothing about who is good or bad is hard-coded: the AI reads all the answers together and judges by what they mean, from
1. **Good and bad applicants**: the owner's own description for this form (`instructions`, up to 4,000 characters);
2. the team's corrections (`form_ai_corrections`): each check gets the form's latest 20 (`AI_EXAMPLES_USED`), newest
   first, with the answers, the right call and why.

**Wrong call** on any finished verdict (the response's page and the contact's timeline) saves what it should have been
plus a short reason (`app.form_ai_correct`), one example per response; a later one replaces it. By default only the AI
learns; **Also approve / reject this lead now** changes the lead too. A lead the team rejects gets `ai-rejected`, starts
"Form lead rejected by AI" (once per response), can't book any more, and isn't told. **Approve anyway** saves an example
as well. Examples keep the answers without names, emails, phones, files, signatures and consent
(`app.form_ai_example`). They are listed in the training section, where they can be edited and deleted (RLS: Pages,
funnels & forms). MCP: `list_form_ai_examples`, `correct_form_ai_verdict` (training only), `update_form_ai_example`,
`delete_form_ai_example`.

### The model
**AI model** offers the models of the connected key's provider (`packages/core/src/form-ai-models.ts`). "Fast and low
cost", the default, is Grok 4.20 without reasoning on an xAI key, Claude Haiku 5.5 on Anthropic, GPT-5 mini on OpenAI
(also through OpenRouter). A choice for another provider is ignored after the key changes. If the key can't use the
model, its own model is tried in the time left. Checks ask for as little thinking as the model allows, to fit 8 seconds.

### What happens after submit
1. The response is saved as always (validation and the paid checks first), with `form_submissions.ai_check = 'pending'`.
   Nothing that says "this is a lead" happens yet: no tags, no "Form submitted" automations, no Lead event, no team email.
2. The server asks the AI (`runFormAiCheck` in `packages/core/src/form-ai-check.ts`) while the form shows
   "Your application is being reviewed…". Only answers in words are sent: never the email, phone, signature or files.
3. **Passed** (`approved`): the form's tags plus `ai-approved`, "Form submitted" and "Form lead approved by AI"
   automations, the Lead event, and the form's normal next step.
4. **Not passed** (`rejected`): the contact gets `ai-rejected`, the "Form lead rejected by AI" automation starts and
   Meta's `LeadRejected` is queued (each once per response). The visitor sees only the questions to fix, with a reason
   under each, and **Send again**. The same response and contact are updated and checked again.
   Steps in these automations (any automation, really) can use `{{form.name}}`, `{{form.answers}}`, `{{form.ai_result}}`
   and `{{form.ai_reasons}}`, for example to move rejected leads to a "Disqualified" stage with the reason in a note.
5. After **3 fixes** they see "We can't take this application forward right now." Starting over with the same email or
   phone within 24 hours counts towards the same 3.
6. **Skipped**: no AI key, the plan's AI requests used up, an AI error, or no answer in 8 seconds. The lead goes through
   as usual and is marked "AI check skipped", with why. If the server stopped halfway, the jobs tick lets the response
   through after a few minutes (`form_ai_release_stuck`).

### The AI and the website check
- The account's own key, or the agency's when it has none (`app.ai_key_resolve`); see "The model". Counted as one AI request.
- Website answers are also opened by the server (HEAD, then GET, a short time limit). Only a site that certainly isn't
  there is turned down; a slow one, or one that blocks robots, isn't held against anyone. Internal and private addresses
  are never called, redirects included: the address is looked up first and the request goes to that exact address.
- Answers go to the AI as data, with the instruction not to follow anything written in them.

### For the team
- Verdict and reasons: on the response, in the Submissions list (and its "AI rejected" filter), on the contact's timeline
  and as a note on the contact, and in the CSV (only for forms that used the check).
- **Approve anyway** on a rejected response (`app.form_ai_approve`, needs Pages, funnels & forms): everything a pass does,
  and the next step is emailed to the contact. Without an email (or email set up) the link is shown to copy and send.
- Team notification emails for a rejected response wait 15 minutes, in case the visitor fixes it.
- Turned-down responses still count as submissions in the form's totals and in A/B tests.

### The booking page
A calendar behind a form with the check on opens only with a pass: docs/CALENDARS.md "Only for people who passed the AI check".

### For developers
- `POST /api/forms/<id>/submit` (and `/headless`) answers a rejection with 422 and `review: { final, message, token,
  fixesLeft, metaEvent, eventId }`. The token (signed, one day, this form and response only) sent back as `review` makes
  the next submit a fix. A passed one has `pass`, the signed contact link.
- Database (migration 1543): `form_ai_begin`, `form_ai_result`, `form_ai_resubmit`, `form_ai_fixable`,
  `form_ai_release_stuck`, `form_ai_gate_forms` and `form_ai_passed` (`app_service` only); `form_ai_approve`, `form_ai_correct`, `form_ai_status`,
  `set_agency_ai_lead_check`, `ai_lead_check_agencies_on` and `save_ai_lead_check_accounts` (people).

## Find and delete submissions

The Submissions page (GoHighLevel's submissions search, date filter and delete; `packages/core/src/form-submission-list.ts`)
shows 50 responses a page, newest first, with **Newer** / **Older** and "1–50 of 230". Above the table:

- **Search answers**: words in any answer or attached file name (any case; `%` and `_` count as typed). Five or more
  digits also find phone numbers however they were written ("98450 12345" finds "+919845012345").
- **From** / **To**: days in the client account's time zone, both included (turned round if the wrong way).
- **Disqualified only**.

The filter lives in the page's address (`?q=&from=&to=&dq=1&page=`), so it can be shared or bookmarked, and **Export
these** downloads only the matching responses (`exportSubmissions` with the filter). Each row's time opens that
response.

**Deleting** is for the account's admins (`canManage`; the `form_submissions_delete` RLS policy,
`app.can_manage_sub_account`): tick responses (or the header's box for the whole page), **Delete**, confirm. A
response's own page has **Delete** too. The answers go for good (logged by the `audit` trigger); attached files go with
the jobs tick's clean-up of files no response lists; the contacts they created stay with what was saved on them, and
automations they started aren't undone. Anyone else who tries is told "Only the account's admins can delete
responses." MCP: `find_form_submissions` and `delete_form_submissions` (docs/MCP-TOOLS.md "Find and delete form
submissions").

## Export submissions

The form's Submissions page has **Export CSV** (GHL's submissions export): every submission (newest first, up to
10,000) in one file that opens in Excel or Google Sheets. One column per question, by its label, in the order the
questions were asked (one added later goes after the earlier ones); then Disqualified, the page it was sent from,
the visitor's tracking (UTM, click ids and the rest, only the columns some submission has) and a link to the
contact. Times are in the account's time zone; signatures read "Signed (drawn signature)"; cells that look like
formulas are made safe. With the page's search, dates or Disqualified on, only the matching responses. It's read as the signed-in person (`exportSubmissions`, RLS), so it needs the Funnels
module like the page.

## Matching submissions to contacts
- A submission updates the contact with the same email (any letter case).
- With no email match, it updates the contact with the same phone number, unless that contact has another email (two people sharing a phone, such as family members, stay two contacts; contacts without an email, like imported or WhatsApp ones, still match). Numbers are compared by their digits (the last 10, or the whole number when shorter), so `+91 98765 43210`, `098765-43210` and `9876543210` match. When several contacts match, the one with the exact same text wins, then the oldest.
- Otherwise it creates a new contact.
- Bookings, checkouts, webinar registrations and inbound messages use the same rule (`app.match_contact`).
- What the person typed wins (0848). A form's name replaces the contact's first **and** last name, so "Asr" over
  "Asr Srivastv" leaves no last name; the phone is replaced too. A form without a name field leaves the name alone.
  The same goes for the two-step form's first step and website (HTML) page forms. Bookings, chats, inbound messages
  and checkouts only fill in what's missing (`app.upsert_public_contact`, its `p_replace_name` argument). A checkout
  handed off from the form (`checkout_handoff`) is prefilled with the contact's name, so the order gets the name too.

A form with one name field and no **Last name** field (the popup / funnel opt-in's "Name") takes full
names: "Priya Sharma" is saved as first name "Priya", last name "Sharma", as website (HTML) forms do.

## Tracking (native tracker)
Every form, popup and website-page form saves where the lead came from. Nothing to set up per form:
the form builder shows a locked row "Tracking fields are captured automatically".

- **Fields** (`packages/core/src/tracking-fields.ts`, 45 of them): seeded as system, read-only custom
  fields in the **Tracking details** group of every client account (`app.seed_tracking_fields`, run for
  new accounts by `app.seed_sub_account_field_groups` and backfilled once). A field someone had made
  with the same key (say `utm_source`) is adopted, keeping its values.
  - The touch: `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `utm_id`,
    `utm_campaign_id`, `utm_adset`, `utm_adset_id`, `utm_ad`, `utm_ad_id`, `placement`, `site_source_name` (Meta's
    `fb`, `ig`, `msg` or `an`; since 1402), `device`, `fbclid`, `gclid`, `msclkid`, and a `first_…` copy of each.
  - Parameter names are read ignoring case (`UTM_Source` is `utm_source`), and Meta's own names count too
    (`TOUCH_ALIASES`): `campaign_id` → `utm_campaign_id`, `adset_id` → `utm_adset_id`, `ad_id` → `utm_ad_id`,
    `campaign_name` → `utm_campaign`, `adset_name` → `utm_adset`, `ad_name` → `utm_ad`. Our own key wins when both
    are there. `parseTouch` in `packages/core/src/tracking.ts`, and the same rules in forms.js.
  - Meta's standard UTMs put the ad set's name in `utm_term` and the ad's in `utm_content`. A touch from Facebook or
    Instagram (`utm_source` facebook, instagram, fb, ig, meta…, or a Meta `site_source_name`) without `utm_adset` /
    `utm_ad` takes them from there (`fillMetaAdNames`; on submissions too, for forms.js and older cookies). Contacts
    saved before that keep what they had (no backfill).
  - The template for Meta ads, also the ad builder's default (docs/META_ADS.md "URL parameters"):
    `utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_content={{ad.name}}&utm_term={{adset.name}}&utm_id={{campaign.id}}&utm_campaign_id={{campaign.id}}&utm_adset={{adset.name}}&utm_adset_id={{adset.id}}&utm_ad={{ad.name}}&utm_ad_id={{ad.id}}&placement={{placement}}&site_source_name={{site_source_name}}`.
  - Meta: `fbc`, `fbp`. Visit: `landing_page_url`, `event_source_url`, `initial_referrer`,
    `visitor_id`, `first_visitor_id`, `session_id`, `user_agent`, `ip_address`, `event_id`.
- **Visits in the touch cookie** (`mergeTracking`): a visit with only the click id the latest touch already has (a
  reload, a bookmark of the ad's page, a link that lost its UTMs) keeps the latest touch, with its campaign, ad set and
  ad; a new click id replaces it. Addresses are stored exactly as they arrived, query included (`landing_page_url` is
  the first page with all its parameters, up to 1000 characters); only forms.js's own parameters are removed.
- **Tracking coverage** (MCP `get_tracking_coverage`, `trackingCoverage`): per day in the account's time zone (up to 90
  days) and in total, the contacts added, how many came from Meta, and how many carry the campaign, ad set and ad (names
  and ids), placement, `fbc`, `fbp`, an email and a phone. Needs Contacts; read as the person (RLS).
- **Write rules** (`app.apply_contact_tracking`):
  - A touch is atomic. When a submission carries any touch key, the contact's whole latest touch is
    replaced, so a Google visit never keeps the term or fbclid of an earlier Facebook ad.
  - `first_…` (including `first_visitor_id`), `landing_page_url` and `initial_referrer` are written once, never
    changed.
  - The rest (`fbc`, `fbp`, `visitor_id`, session, IP, browser, event id…) take the newest non-empty value. Since 0848
    `visitor_id` is the latest browser's id like the session id; the database copies the first one it gets into
    `first_visitor_id` (and, for contacts saved before 0848, the stored one, which was the first). An empty value
    never blanks a field.
  - Values are checked and dropped (never cut) when empty, `null`/`undefined`, a template left
    unfilled (`{{…}}`), too long or malformed. `fbc` must look like `fb.1.<ms>.<fbclid>`.
- **The snapshot** of each submission is kept on `form_submissions.tracking` and shown on the
  Submissions page (Source and Tracking columns). The contact page shows Tracking details as a
  first touch / latest touch table plus the visit fields.
- **How it's captured** (server first, the visitor's address is never changed):
  - The proxy (`apps/web/src/lib/tracker.ts`) sets cookies on public page visits (`/p`, `/site`, `/f`,
    `/w`, `/book`, `/pay` and clients' own domains): `_fbc` only for a new or different `fbclid`,
    `_fbp` only if missing (both 90 days, readable by Meta's Pixel), and HttpOnly `_asr_vid` (1 year),
    `_asr_sid` (30 minutes, rolling) and `_asr_t` (the first/latest touch, landing page and referrer).
    All `Path=/; Secure; SameSite=Lax`. No cookies for prefetches, prerenders or bots.
  - On the shared app address (and agencies' app domains) each client account's pages keep their own
    touch cookie, `_asr_t_<account id without dashes>`, for `/p/<account>/…` and `/site/<account>/…`, so a
    visitor's ad click on one client's page never becomes another client's first touch. A submission
    reads the cookie of the page it came from (its Referer); anything else (hosted forms, booking,
    checkout, webinar pages, clients' own domains) uses `_asr_t`. `stateCookieFor` in
    `packages/core/src/tracking.ts`.
  - It passes the fields to the page in the `x-asr-trk` request header (any copy sent by the visitor
    is removed). Pages put them in `window.asrTracking`; website (HTML) pages also get hidden inputs
    added to their forms, without touching inputs the author filled.
  - The submit routes add the IP and browser from the request, never from the form, and make an
    `event_id` (returned to the page for T7's browser events). The IP is `cf-connecting-ip` first (client
    domains behind Cloudflare), then `x-real-ip`, then the first `x-forwarded-for`.
  - A first visit with no referrer from another site saves `initial_referrer` as `direct`.
  - Pop-ups and embeds (`asr_parent=1`) keep the parent page as `event_source_url` and page, and forms.js's
    own parameters (`asr_trk`, `asr_style`, `asr_parent`, `asr_popup`) are removed from every stored address.
  - An embedded form on another site only sees its own address and the parent's referrer.
- **Other places a lead converts** (T5) send the same tracking, and the server adds the IP and browser:
  - Webinar registration (`/w/<id>`): kept on `webinar_registrations.tracking`, contact updated now.
  - Booking (`/book/<id>`, booking sections and embeds): kept on `appointments.tracking`, contact updated now.
  - Checkout (`/pay/<id>`): kept on `orders.tracking` (or `subscriptions.tracking` for plans) for the
    Purchase event later. The buyer only becomes a contact when the payment is confirmed, so a trigger
    applies the checkout's tracking to the contact then.
  - Trigger-link clicks (`/l/<token>`): the link's destination counts as a touch (its UTMs), plus the
    cookies this browser already has and its IP and browser. Link scanners and previews (bots) add
    nothing, and a click never makes up a visitor id or Meta browser id.
  - The tracked webinar join link (`/w/join/<id>`, T6): joining (by the signed link, the device's
    cookie or the email step) saves the visit on the registration if it has none yet (e.g. one made by
    an automation) and updates the contact. Joining is a POST from the page, so link scanners add nothing.
  - All go through `app.save_conversion_tracking` (server only). Each snapshot is written once; the
    contact gets the same write rules as a form. Webinar registration and booking also return the
    `eventId` for T7.
- **Privacy:** IP address and browser are personal data under India's DPDP Act. They're stored only
  on the contact and submission, for ad attribution and the Conversions API, and are covered by the
  client's own privacy notice. A "wait for consent" switch for the Pixel isn't built yet.

## Meta event

Each form has a **Meta event** setting in the form builder (default `Lead`; a standard event or a
custom name). After a successful submit the page fires that Pixel event with the submission's `event_id`,
and the server sends the same event (automatic Meta events, see `docs/FUNNELS.md` "Automatic Meta events"),
so Meta counts it once. The site's or funnel's "Lead on form submit" switch turns both off.

- **Form type** (`settings.purpose`, next to the picker): `optin` (the default), `application` (an
  assessment, application or survey), `registration`, `contact` (an enquiry) or `other`. Picking one sets
  the event to its usual name (`FORM_PURPOSE_EVENTS` in `packages/core/src/form-schema.ts`): Lead,
  SubmitApplication, CompleteRegistration, Contact; Other keeps the event as it is. The event can still be
  changed afterwards. Over MCP, `create_form` / `update_form` take `purpose` (and set `meta_event` from it
  when no `meta_event` is given).
- **One Lead per person in a funnel**: a Lead goes only for the person's first Lead form in a funnel; their
  next Lead form in the same funnel (or the same form again) within 24 hours sends nothing, from the server
  or the browser, so an opt-in followed by a second Lead form doesn't count them twice. Other events
  (SubmitApplication, Contact, …) always go. Outside funnels the same holds for the same form.
  `app.meta_form_event_name(submission)` (migration 1403) decides it; the submission trigger queues nothing
  for null, and the form's reply (`/api/forms/<id>/submit` and `/headless`) carries the same answer as
  `metaEvent` (`app.meta_form_event`, found by the submission's event id), `null` meaning no Pixel event.
  `public-form.tsx` and forms.js fire the reply's event, so the two stay one event with one id.
- Funnel templates' assessment (CAM) and application (call booking) forms are `application` forms
  (SubmitApplication). Migration 1405 moved existing forms still on Lead that are one of those, a scored
  survey, or named "assessment", "survey" or "application".
## Pop-up header

When a button opens a form in a pop-up, a header can sit above it, in the order of our GHL sales page pop-up: the
program's **title**, the mega bundle or collage **image** (a transparent PNG; https only), a short **kicker** line
("Take your next step"), then the **offer** line ("Get <title> for ₹<price>"), then the form in its theme. Nothing
else. Set it in three places; per field, the first one that has a value wins:

1. the button: `data-asr-popup-title`, `-image`, `-kicker`, `-price`, `-offer` (forms.js, any site);
2. the page: the section page's Popup form dialog (or MCP `set_page_popup`);
3. the form: form builder → Pop-up header (`settings.popup`; MCP `create_form` / `update_form` `settings.popup_header`).

A price of digits is shown as rupees (`1999` → `₹1,999`); anything else is shown as written. The kicker appears by
default once there is an image or a price; an empty kicker hides it. The header takes the form's background, text colour
and font (or the page's, with Match page), so the pop-up box is one colour with no white frame. The image scales down
(from 220px tall to as little as 48px) so the whole pop-up fits without scrolling. On other sites forms.js draws the header in the
form's Google font without a connection to Google and without pulling more of the page's own font files: if the page
has that family upright and loaded (our self-hosted pages keep every basic Latin letter when they have pop-ups), the
header uses it; otherwise it loads one subset, `/api/font/css?h=<Google stylesheet>&t=<the header's other characters>`
(basic Latin plus those characters, files from `/api/font`). When the page has the family only in other styles (say
italic), that copy is named `"<family> asr"` (`&as=1`) so the page's own text never switches to it. The header sets its
own font style, weight, capitals and letter spacing, so a page's `h2` / `p` rules (an italic heading style) don't
restyle it or pull italic font files. The light form and light section pages add no Google `<link>` for a form's theme
fonts (`FormFontLinks`, `components/forms/font-links.ts`): those come with the document, from this site. Code: `packages/core/src/popup-header.ts`
(rules), `forms-script.ts` (other sites), `components/page/page-extras.tsx` (section pages).

## Fill in from the link

Like GoHighLevel's query-string prefill, a form's link can carry answers: `/f/<id>?first_name=Asha&email=asha@example.com`
opens with them already typed in (`packages/core/src/form-prefill.ts`, `prefillFromParams`). It works on the hosted
link, forms on pages, and pop-ups and embeds from forms.js: their frame's own address is the same for every visitor
(edge cache), so they take the parameters of the page around them from `#asr_trk`'s `event_source_url`
(`pageParams`; the page's own parameters win). Hidden fields take the page's parameters that way too.

- **Parameters.** The contact's own fields by name: `first_name` (also `firstname`, `first`), `last_name`, `name`
  (full name; else `first_name` and `last_name` together), `email`, `phone` (also `mobile`, `whatsapp`),
  `company_name` (also `company`). Contact custom fields and questions saved on the contact by their field key
  (`budget`); other questions by their id. The builder shows each question's parameter when it is open
  ("Fills in from the link"). Consent, signatures, files and text blocks are never filled in.
- **Only values that fit.** A choice must be one of the question's choices (any case; multiple choice takes
  `a,b` or the parameter repeated), a date `YYYY-MM-DD`, a time `HH:MM`, a number a number; text is cut at 500
  characters (2,000 for long answers). Anything else leaves the field empty.
- **Merge tags in messages aren't URL-encoded**, so a `+` in an email or before a phone's country code arrives as a
  space; it is put back.
- The answers are filled in after the page loads (so the server's empty inputs are redrawn) and never over something
  the visitor already typed. They don't count as starting the form (Analytics).
- **Share card → "Link with the contact's details filled in"**: the hosted link with `{{contact.first_name}}`,
  `{{contact.email}}`, `{{contact.<key>}}`… for every field the contact has a value for (`prefillLink`), to paste in an
  email, WhatsApp message, broadcast or automation. MCP `get_form_prefill_link` gives the same, each field's parameter,
  and a link with given values (docs/MCP-TOOLS.md "Forms filled in from the link").

## Phone country

Phone fields start on a country the visitor can change. In order: the form's own **phone country** (`phoneCountry`,
two letters, MCP `create_form` / `update_form` `phone_country`; null clears it), else the client account's country
from its time zone (`countryFromTimeZone`: Asia/Kolkata → India; `accountPhoneCountry` reads it with
`app.account_time_zones`), else the visitor's country from the hosting header, else India. This applies to the hosted
form and pop-ups (`/f/<form>`, also inside forms.js), forms on pages, the checkout's phone field, and the booking
page (the calendar's time zone). Zones that name no country (UTC) fall through to the visitor's.

## QR codes

Share links have a **QR code** button: a form's link (Share card), funnel pages (next to Copy), published website
pages, product payment links (Payments → Products), a webinar's registration page and the course portal. It opens the
code with PNG (1024 px, print size) and SVG downloads, named after the item. The code is made in the browser with the
`qrcode` package; nothing is sent anywhere. Calendars' booking links don't have one yet.

## Automations that aren't on

A form keeps taking submissions while the automation it starts (named in its "Form submitted" or "Form
started" trigger) is a draft or paused, such as the template automations of a funnel that isn't
published yet. Those submissions save the contact, but no deal is created and no messages go out. When
the form is on, the form builder and the funnel page say so (with links to each automation), and the
connector's `create_form` (with `funnel_id`) and `add_form_to_funnel` replies add a `warning` and
`inactive_automations` (`idleFormAutomations` in `@asr/core`).

## Analytics

Each form has an **Analytics** page (next to Submissions in the form builder; GHL's form analytics): for the last 7, 30
or 90 days, how many people **saw** the form, how many **started** it (typed or picked a first answer), how many
**submissions** it got and the **conversion** (submissions out of people who saw it), a chart per day of people and
submissions, and for multi-step forms a **Step by step** list: how many people reached each step and how many sent it.

The public form (hosted link, embed, page section and pop-up; never the builder's preview) sends a small beacon to
`/api/forms/<id>/track` when it's shown, on the first answer, on each Next and after a successful submit. A person is
the page tracker's first-party visitor id when the page has one, else a random id kept in the browser
(`asr_form_vid`); no IP address or answers are stored. Rows are one per form, person and day in `form_visits`
(written only by the server through `app.record_form_event`, `app_service`), readable by people with the Funnels
module. Paused forms aren't counted, robots are skipped, and each address can send 60 events a minute (a form 1,200).
Visits older than 100 days are removed by the jobs tick (`app.form_visits_prune`); submissions themselves are kept.
Submission counts come from the submissions, so they include those made before analytics existed; views start when
this shipped.

The connector's `get_form_stats` returns the same numbers (with a link to the page).

