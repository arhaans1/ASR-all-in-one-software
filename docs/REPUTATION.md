# Reputation: review requests

A client account asks its customers for reviews. The **Reputation** module (`reputation`) has a page at
`/s/<sub>/reputation` and a **Reviews** card on each contact's page.

## How it works

1. **Settings** (Reputation page, needs "Change review settings"):
   - the **review link**: in Google Business Profile, "Ask for reviews" gives a `https://g.page/r/…/review` link;
     any review site works;
   - the **message**, with `{{first_name}}`, `{{business}}` and `{{link}}` (`{{link}}` is required);
   - the **email subject**.
   Only plain `https` links are stored (app check and a database check).
   Once the link is saved, **QR code** (next to Settings) shows it as a QR code with PNG and SVG downloads, for a
   poster at the counter or the bill: scanning it opens the review site directly (no rating page or tracking).
2. **Ask for a review** (contact page → Reviews, needs "Send review requests"): pick Email, WhatsApp (QR) or the
   WhatsApp API. The request goes out through the account's own channel and shows in the contact's conversation
   like any message, so sending is billed to the client's own email or WhatsApp. A contact can be asked once every
   7 days. Sending also needs the channel to be connected, and access to Conversations (the message is saved there).
3. **The contact's private page** (`/rate/<token>`, signed out): "How was your experience with …?" with 1-5 stars and
   an optional private note for the team. The first rating counts.
4. **Everyone is offered the review site**, whatever they rated: there's no "review gating", which Google's review
   policy forbids. Ratings of 1-3 are asked "What went wrong?" first (private), and the **Write a review** button
   is still there. The button goes through `/rate/<token>/go`, which records the click and redirects.
5. **Reputation page**: the dates picked, the last 30 days at first (sent, opened, rated, the average rating, how many went to the review page,
   private notes), and every request with its rating and note. "Opened" can include link previews in WhatsApp.

## Reviews widget

GoHighLevel's reviews widget, from the reviews customers give through their own rating link (reading Google reviews
needs Google's API approval, see Later):

- **On the rating page**, after rating, the customer can write a few words others can read and tick "<business> can
  show my first name, rating and these words on their website". They can do this once; the first answer counts. Low
  ratings get the same box: the team chooses what to show, not the page.
- **Reputation page**: those words appear under the request, marked as allowed or private. With "Change review
  settings", **Show on website** / **Hide from website** picks which allowed reviews are shown. The team can't edit the
  words, and private ones can't be shown (a database check).
- **Reviews widget** card: the signed-out page `/reviews/<account id>` (cards with stars, the words, first name and
  last initial, and the month) and an `<iframe>` embed code for any website, including a page's custom code section.
  `?limit=` takes up to 50 (12 by default). The page shows nothing once Reputation is off or the account is archived.
- **Reviews page section** (docs/FUNNELS.md "Reviews section"): the same reviews right on a funnel or website page,
  in the page's own colours and fonts, without an iframe. It's hidden on the live page until there's a review to show.

How it works:

- `reputation_requests.testimonial` (up to 1,000 characters), `public_ok` and `shown_at`; a check allows `shown_at` only
  with `public_ok` and a rating. All three are audited.
- `app.reputation_testimonial(token, text, public_ok)` (anon) saves the words once, only after a rating.
  `app.reputation_open` also returns `has_testimonial` and `public_ok`.
- The team updates only `shown_at` (a column grant), under the `reputation_requests_show` policy (`reputation.manage`).
- `app.public_reviews(account, limit)` (anon, SECURITY DEFINER) returns the business name and the shown, allowed reviews
  (name as "Priya S.", rating, words, month in India time), or null for an unknown or hidden account.
- Code: `saveReviewTestimonial`, `setReviewShown`, `publicReviews`, `reviewsEmbedCode` in `packages/core/src/reputation.ts`.
- MCP: `list_review_requests`, `update_review_settings`, `send_review_request`, `set_review_shown` (docs/MCP-TOOLS.md "Reputation").

## Automations

The **Ask for a review** step (Automations) sends the same request from a workflow, for example a few hours after an
appointment is marked as showed or an order is paid. Choose WhatsApp (QR), the WhatsApp API or email; it uses the
review link, message and subject from Reputation. The step is skipped, and the workflow carries on, when there's no
review link, Reputation is off for the account, the contact was asked in the last 7 days, the channel isn't connected
or the contact has no phone number or email (or unsubscribed from email). Requests sent by an automation have no
sender (`sent_by` is empty). The runner records them through `app.workflow_review_request` (service only).

## Bulk requests

On the contacts list, tick contacts or open a smart list, choose **Select all matching** if needed, then use **Ask for
a review** and pick WhatsApp (QR), email or the WhatsApp API.

- Up to 200 contacts at a time. The messages go out straight away, five at a time, and each lands in the contact's
  conversation.
- Each contact is tried on its own. These are skipped, and the result says how many:
  - contacts asked in the last 7 days;
  - contacts with no phone number or email, or unsubscribed from email;
  - for the WhatsApp API, contacts outside its 24-hour window.
- A skipped contact leaves no request behind.
- Problems that apply to everyone stop the batch before anything is sent: no review link, the channel isn't
  connected, no "Send review requests" permission, or the plan's message limit.
- The button shows only when Reputation is on for the account and the person has `reputation.send`.
- Code: `bulkReviewRequests` in `packages/core/src/reputation.ts` (one savepoint per contact).

## Permissions

| Key | What it allows |
| --- | --- |
| `reputation.view` | Open Reputation, see requests and ratings |
| `reputation.send` | Send review requests |
| `reputation.manage` | Change the review link and message |

Owners, admins and agency roles get all three; team members get them per module like other modules. The plan feature
`reputation` can hide or lock the module.

## Database

- `reputation_settings`: one row per account (`review_url`, `message`, `email_subject`).
- `reputation_requests`: one per request (`contact_id`, `channel`, `token`, `sent_by`, `opened_at`, `rating`,
  `feedback`, `rated_at`, `review_clicked_at`). The team can only add rows (as themselves); answers come only
  through the link functions. Rating and feedback changes are audited; opening and clicking aren't.
- Signed-out link functions (granted to `anon`, SECURITY DEFINER): `app.reputation_open(token)` (business name,
  first name, what's been answered; marks it opened), `app.reputation_rate(token, rating, feedback)` (first rating
  and note count) and `app.reputation_review_link(token)` (the review site, recording the click).

## Later

- Reading the reviews themselves from Google Business Profile (needs Google's API approval).
