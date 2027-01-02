---
title: Forms
summary: Build lead forms (single or multi-step, with scoring and disqualify rules), share them as a link, pop-up or embed, and see every submission, the contact it created and where the lead came from.
area: funnels
position: 140
---

Forms collect leads. Every submission creates or updates a contact, adds your tags and can start automations. You can share a form as its own link, show it on your pages (a **Form** section or a pop-up), or embed it on any website. Open **Forms** in the left menu (it's in the **Sites** group).

## Who can use it

- Forms are part of the **Pages, Funnels & Forms** module, so the account's plan must include it and you need access to it (the "Pages, funnels and forms" permissions: open, edit, and delete).
- Anyone with that access can create and edit forms. A few things are for admins only, such as adding a new Number contact field for a score.
- **Build with AI** uses the account's own AI key (set by an admin under **Settings → AI**).

## Create a form

1. Open **Forms** and click **New form**.
2. Type a **Form name**, for example "Free consultation request", and click **Create form**.
3. The form starts with name, email, phone and a message. The form builder opens.

### Build a form with AI

1. Click **Build with AI**.
2. Under **What should the form ask?**, describe it, for example "A free consultation request for a dental clinic: name, WhatsApp number, email, the treatment they want and the best time to call."
3. Click **Build form**.

The AI drafts the questions, choices, button text, thank-you message and tags. It uses your existing contact custom fields where a question matches one, and leaves [placeholders] for details it doesn't know. It can add scoring and disqualify rules when you ask for them. Up to 25 fields. The form opens in the builder so you can check it. It costs one AI request from your plan, billed to your own AI provider. The look, the pop-up header, redirects and the Meta event are left for you to set.

## The form builder

The top bar has the form name, its status (**Accepting** or **Paused**) with **Pause** / **Resume**, **Duplicate**, **Delete form** and **Save changes**. Links to **Submissions** and **Analytics** sit next to it. A **Preview** lets you try the show / hide rules without submitting anything.

### Add and arrange fields

Click **Add field** and choose from:

- **Contact**: Full name, First name, Last name, Email, Phone, Company. These fill the contact record.
- **Contact custom fields**: any of your account's custom fields (for example City). The answer fills that field.
- **Questions**: Short answer, Long answer, Dropdown, Single choice, Multiple choice, Date, Number, Rating (stars or 0–10), Consent checkbox, Signature (drawn), Hidden (from link), Text / heading, and New step (multi-step form).

Click a field to edit its label, placeholder, choices (one per line) and **Required**. Use **Move up** / **Move down** to reorder and **Remove field** to delete.

Useful field types:

- **Rating**: 1 to 5 stars, or 0 to 10 for "How likely are you to recommend us?". Ratings work with show-if rules, scoring, disqualify rules and jumps.
- **Signature (drawn)**: the visitor signs with a finger or mouse. No file is uploaded; submissions show it as a small image.
- **Hidden (from link)**: filled from a **Link parameter** in the form's address, for example `?coupon=DIWALI`.
- **Show only if**: show a field only when an earlier answer matches.
- **New step**: splits the form into steps (a multi-step form).

Every form must ask for an email or a phone number. Tracking (UTMs, ad click ids, landing page and so on) is saved automatically: you'll see "Tracking fields are captured automatically" in the field list.

### Multi-step forms and jumps

Add **New step (multi-step form)** fields to split the form. In a multi-step form, a Dropdown, Single choice or Rating question can **Jump ahead**: for each answer choose **Continue as normal**, **Go to step: ...** (a later step) or **Finish: submit the form**. Skipped questions aren't asked, aren't required and aren't saved.

**Layout** lets you show **All questions, or one screen per step break**, or **One question per screen**.

### After submitting

- **Thank-you message**: shown after a successful submit. Merge fields work, for example "Thanks, {{contact.first_name | there}}!"
- **Send them to a page**: send people to a link instead, such as a thank-you page or your booking page.
- **Button text**: the submit button's label.
- **Tag new contacts**: comma-separated tags added to everyone who submits (these can start "Tag added" automations).

When the form is on a funnel page, it automatically sends people to the funnel's next step.

### Notify the team

Tick the people (from the account's team and your agency's team) who should get an email for each new response.

### Confirmation email

Tick **Send a confirmation email** to email the person who filled in the form, from the account's own email (built-in email unless you connected your own). Set a **Subject** and **Message**. It needs an email question on the form.

Merge fields: `{{contact.first_name}}`, `{{contact.last_name}}`, `{{contact.name}}`, `{{contact.email}}`, `{{form.name}}`, `{{form.answers}}` (every answer, one per line), `{{location.name}}`, and `{{tag | fallback}}` for empty values.

It goes out within a minute of each response. It isn't sent to disqualified people, to addresses that bounced or marked email as spam, or twice in an hour to the same person for this form. For longer follow-ups, WhatsApp or anything with waits, use a "Form submitted" automation.

### Contact fields (save answers on the contact)

Every form saves each question's answer in its own contact custom field, so the answers show on the contact's page (left column, or the **Details** tab on a phone), you can filter contacts by them and use them in automations. Under **Contact fields**, choose where they show on the contact: **A group named after this form** or **Qualifying details**. Fields are created for you the first time you save. Signatures, consent and headings aren't saved this way. Rename a question and save the form, and its contact field takes the new label too (unless another form also saves into that field, or another contact field already has that name).

### Lead quality

- **Validate emails and phone numbers** (on by default): stops fake and mistyped emails and phone numbers. Emails must be real addresses on domains that receive mail; throwaway domains are blocked; common typos get a fix ("Did you mean name@gmail.com?" with a one-tap **Use ...** button). Phones must be valid for their country (Indian numbers must be mobiles), and junk like 9999999999 or 1234567890 is refused. Valid answers show "Verified email" or "Valid number".
- **Save the lead after the first step**: for multi-step forms. When the visitor clicks Next on step 1, the contact is saved straight away and "Started a form (first step saved)" automations start. Put name, phone and email on step 1. Pair it with the automation goal "They submit a form" so follow-ups stop once they finish. "Form submitted" automations, tags and notifications still wait for the real submit.

- **AI answer check** (off by default): after someone submits, AI reads their answers for a few seconds while they see "Your application is being reviewed…". Under **AI qualification training**, describe your **Good and bad applicants**, the way you'd explain it to a new team member; visitors never see it. Good leads go on to your next step. Gibberish, "test", very vague answers or a website that doesn't exist get a polite reason under that question, and the person can fix it and send again, up to 3 times. Someone who doesn't pass can't open the booking page your form sends people to.

How the AI answer check works for your team:

- Your agency chooses which accounts can use it. If the switch is greyed out, the note under it says who can turn it on.
- It uses your AI key (**Settings → AI**), or your agency's. If there's no key, you see **Connect your AI key**. Under **AI model** you can pick a smarter, slower model; the fast, low-cost one is used otherwise. No key, an AI error or no answer in about 8 seconds lets the lead through, marked **AI check skipped**, so you never lose a real lead.
- Contacts get the tag **ai-approved** or **ai-rejected**. Automations can start on "Form lead approved by AI" and "Form lead rejected by AI", and use `{{form.name}}`, `{{form.answers}}` and `{{form.ai_reasons}}`, for example to move rejected leads to a "Disqualified" stage. "Form submitted" automations, your form's tags and the Meta Lead event only happen for leads that passed or were skipped.
- **Submissions** shows each verdict and the reasons, with an **AI rejected only** filter. Open a rejected one and click **Approve anyway** to let them through: they're emailed the next step or booking link (or you get the link to send yourself).
- **Teach it.** When the AI gets one wrong, click **Wrong call** on the submission or on the contact's activity, pick what it should have been and say why in a few words. The AI uses your latest 20 corrections the next time someone fills in this form. Tick **Also approve this lead now** or **Also reject this lead now** to change that lead too. **Approve anyway** teaches it as well.
- See everything your team taught it under **AI qualification training** in the form's settings, where you can edit or delete each example.
- Plain booking links stop working for that calendar without a passed form. Use a second calendar for people who shouldn't need the form.

Your agency can also turn on a paid mailbox checker (ZeroBounce or NeverBounce) for stricter email checks on submit, and Twilio Lookup to turn away virtual (VoIP) phone numbers. It chooses which accounts use them; the note under **Validate emails and phone numbers** shows whether they're on for yours. The free checks always run.

### Disqualify leads

Add rules under **Disqualify if** (for example "Budget equals Under ₹10,000"). A disqualified lead can get **Tag disqualified contacts**, see a **Message for disqualified leads**, or be sent to a page (**Or send them to a page**). Calendars can refuse online bookings from contacts with that tag (see [Calendars](/help/calendars)).

### Scoring (quiz or assessment)

Give answers of choice questions points (from -1000 to 1000). The total picks one of up to 10 **Outcomes** (score ranges checked in order). Each outcome can have its own thank-you message (use `{{score}}` and `{{outcome}}`), its own page, and tags. **Save the score on the contact** in a Number contact field (admins can add one with **+ New Number field...**, for example "Assessment score"). Disqualify rules win over outcomes.

### Theme, pop-up header and custom CSS

- **Theme**: **Style** light or dark, colours for the background, card, labels, inputs and button, a **Font** (any Google font), **Corners** and **Button shadow**. **Match page** takes the colours, font and main button of the page the form is on. Public forms never follow the app's dark mode.
- **Pop-up header**: shown above the form when a button opens it in a pop-up: **Title**, **Image** (an https link; a transparent PNG works best), a short line above the offer, and the offer line ("Get <title> for ₹<price>"). A **Price** of digits shows as rupees (1999 shows as ₹1,999).
- **Custom CSS**: style the form with `.asr-form` selectors.

### Meta event

The event a submission sends to Meta (default Lead): the Pixel in the browser and the Conversions API from the server, with the same event id so Meta counts it once. Pick a standard event or type a custom name. Tracking must be set up first (see [Funnels and websites](/help/funnels-and-websites)).

**Form type** sets the usual event for you: **Opt-in** sends Lead, **Application, assessment or survey** sends SubmitApplication, **Registration** sends CompleteRegistration and **Contact or enquiry** sends Contact. **Other** leaves the event as you set it. You can still pick another event after choosing a type.

In a funnel, only a person's first opt-in sends Lead. If the same person fills in another Lead form in that funnel (or the same form again) within 24 hours, no second Lead is sent, so Meta counts each person once. An assessment after the opt-in sends SubmitApplication instead. The assessment and application forms that funnel templates make, scored surveys, and forms named assessment, survey or application are already set to SubmitApplication.

## Share a form

The **Share** card (save first so visitors see your changes) has:

- **Link**: the form's own page, with a copy button and a **QR code** (PNG and SVG downloads).
- **Embed code** and **Embed (fits its height)**: paste on any website.
- **Pop-up button**: code for a button that opens the form in a pop-up.
- **Link with the contact's details filled in**: the form's link with merge tags such as `{{contact.first_name}}` and `{{contact.email}}`. Put it in an email, WhatsApp message, broadcast or automation and each contact gets the form with their own details already typed in.

### Fill in a form from its link

Add answers to the form's link and the form opens with them typed in, for example `?first_name=Asha&email=asha@example.com&phone=9876543210`. Open a question in the builder to see its link parameter ("Fills in from the link"): the contact's own fields use `first_name`, `last_name`, `name`, `email`, `phone` and `company_name`, custom fields their field key, other questions their id. A choice must be one of the question's choices and a date looks like `2026-12-31`; anything that doesn't fit is left empty. Consent, signatures and files are never filled in. Forms in pop-ups and embeds take the parameters of the page they are on.

On your own pages, add a **Form** section, or set the page's **Popup form** in the page editor. On custom HTML pages you can use your own form design that still goes through this form. See [Funnels and websites](/help/funnels-and-websites).

A paused form stays on its pages but shows "This form isn't accepting responses right now."

## Submissions

Open a form's **Submissions** to see each response with **When**, the **Contact** (opens the contact), **Source**, **Tracking** (UTMs and click ids) and whether it was **Disqualified**. **Export CSV** downloads every submission (up to 10,000), one column per question plus the page, tracking and a link to the contact. Times are in the account's time zone.

### Find and delete submissions

Submissions shows 50 responses a page, newest first; use **Newer** and **Older** to move between pages. Above the list:

- **Search answers** finds words in any answer, such as a name, email or reply. Type at least 5 digits to find a phone number however it was written.
- **From** and **To** keep the responses sent on those days (in the account's time zone).
- **Disqualified only** keeps the disqualified ones.

Click **Apply**, or **Clear** to see everything again. **Export these** then downloads only what you found. Click a response's time to open it.

Admins can delete responses, for example spam or tests: tick them (the box at the top ticks the whole page), click **Delete** and confirm. A response's own page has **Delete** too. The answers and attached files are deleted for good; the contact stays, with what was saved on it.

How submissions match contacts:

- Same email (any letter case) updates that contact.
- Otherwise the same phone number (compared by its last 10 digits) updates that contact, unless it has a different email.
- Otherwise a new contact is created.

A form with one name field takes full names: "Priya Sharma" becomes first name Priya, last name Sharma.

## Analytics

A form's **Analytics** page shows, for the last 7, 30 or 90 days: **Views** (people who saw the form), **Started** (typed or picked a first answer), **Submissions** and **Conversion** (submissions out of people who saw it), a chart per day, and for multi-step forms a **Step by step** list showing where people give up. Paused forms and robots aren't counted. Views are kept for 100 days.

## Settings and limits

- Public forms never accept file uploads.
- No CAPTCHA: lead validation, a hidden spam trap and rate limits do that job.
- Submits are limited to 10 per form per visitor IP in 10 minutes ("Too many submissions. Please try again later.").
- A form's automations still need to be on. If the form starts an automation that is a draft or paused, the builder says so: submissions save the contact but no messages go out.

## How it connects

- **Automations**: "Form submitted" (one or several forms), "Started a form (first step saved)", "Tag added", and exit goals "They submit a form". See [Automations](/help/automations).
- **Funnels and pages**: Form sections, page pop-ups and funnel opt-ins. See [Funnels and websites](/help/funnels-and-websites).
- **Contacts**: contacts, custom fields, tags, notes and tracking details. See [Contacts](/help/contacts).
- **Calendars**: send people to your booking page after the form, and block bookings from disqualified contacts. See [Calendars](/help/calendars).
- **Goals**: "Form submissions" goals on Reporting. See [Goals](/help/goals).

## Use it from AI apps (MCP)

- `list_forms`: the account's forms.
- `export_csv` with `kind: "form_submissions"` and `form_id`: the same CSV as **Export submissions**, every answer as a column, in slices of up to 5,000 rows.
- `get_form`: one form's fields, steps, tags, redirect, Meta event, scoring and disqualify rules, with each field's input name.
- `create_form`: builds a form in one call; with a funnel it's listed under that funnel and wired into its automations.
- `update_form`: changes fields or settings (including the theme and pop-up header).
- `add_form_to_funnel`: adds an existing form to a funnel and its automations.
- `list_form_submissions`: recent submissions.
- `find_form_submissions`: search responses by words, dates or Disqualified, page by page.
- `delete_form_submissions`: deletes chosen responses (admins only).
- `get_form_stats`: the Analytics numbers.
- `get_form_prefill_link`: the link with the contact's merge tags, each question's link parameter, and a link with values you give.
- `set_form_status`: turns a form on (active) or pauses it.
- `duplicate_form`: makes a copy.
- `delete_form`: deletes a form and its submissions for good (contacts stay).

## Troubleshooting

- **"This form isn't accepting responses right now."** The form is paused. Click **Resume** in the builder.
- **"Please enter your email or phone number."** Every form needs an email or a phone answer.
- **"Did you mean ...?"** The email looks like a typo of a big provider. Tap the suggested fix.
- **"Enter a valid email address, like name@example.com."** Check the address.
- **"Only people on this account's team or the agency team can be notified."** Pick team notifications only from the listed people.
- **"Only admins can add contact fields. Ask an admin, or pick an existing Number field."** Adding a new Number field for the score needs an admin.
- **Leads arrive but no messages go out.** The automation the form starts is off (draft or paused), or the funnel isn't published yet. Turn it on.
- **Deleting a form** deletes its submissions too. Contacts it created stay, and pages showing it show nothing there.
