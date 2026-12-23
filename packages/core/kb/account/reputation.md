---
title: Reputation (review requests and reviews widget)
summary: Ask customers for reviews by email or WhatsApp, collect private ratings and feedback, send happy and unhappy customers alike to your review site, and show allowed reviews on your website.
area: reputation
position: 220
---

Reputation helps you get more reviews. You send a customer a review request by email or WhatsApp. They open a private
page, rate you from 1 to 5 stars and can leave a private note for your team. Everyone is then offered your public
review page (for example Google). Customers can also write a few words you may show on your website with the reviews
widget.

Open it from **Reputation** in the left menu of a client account. Requests to a single contact are sent from the
**Reviews** card on the contact's page.

## Who can use it

- The **Reputation** module must be on the account's plan. If your agency's plan for the account hides or locks it,
  the menu item is missing or shows an upgrade prompt.
- Permissions:
  - **Open Reputation** (`reputation.view`): see the page, requests, ratings and feedback.
  - **Send review requests** (`reputation.send`): ask contacts for a review (one by one, in bulk, or by the AI
    connector).
  - **Change review settings** (`reputation.manage`): change the review link, message and email subject, and choose
    which reviews show on your website.
- Account owners, account admins and agency roles have all three. Team members get them when Reputation is given to
  them. The Client reviewer role does not include Reputation.
- Sending a request also needs access to **Conversations**, because the message is saved in the contact's
  conversation.

## Set up your review link and message

1. Go to **Reputation**. Until a link is saved, you see "Add your review link below to start."
2. In the **Settings** card, fill in:
   - **Review link**: where customers post a public review. In Google Business Profile, choose "Ask for reviews" and
     copy the link (it looks like `https://g.page/r/…/review`). Any review site works. It must be a full link that
     starts with `https://`.
   - **Message**: the text customers receive. `{{first_name}}`, `{{business}}` and `{{link}}` are filled in for you.
     Keep `{{link}}`: it is replaced with the customer's private rating link. If the contact has no first name,
     "there" is used.
   - **Email subject**: used when you send by email.
3. Click **Save**.

Defaults, if you leave fields empty:

- Message: "Hi {{first_name}}, thank you for choosing {{business}}! Could you spare 30 seconds to tell us how we did?
  {{link}}"
- Email subject: "How did we do?"

Limits: link and message up to 1,000 characters each, subject up to 200 characters.

People without "Change review settings" can see the settings but the fields are greyed out.

### QR code for your counter or bill

Once a review link is saved, a **QR code** button appears next to Settings. It shows your review link as a QR code
that you can download as PNG or SVG. Scanning it opens your review site directly. It does not go through the private
rating page and is not tracked in Reputation.

## Ask one contact for a review

1. Open the contact (**Contacts**, then click the name).
2. Find the **Reviews** card. It lists earlier requests with the date, stars and any private note.
3. Pick how to send it:
   - **Email** (needs an email address on the contact),
   - **WhatsApp (QR)** (needs a phone number),
   - **WhatsApp API (within 24 hours of their last message)** (needs a phone number; the official WhatsApp API only
     allows free-form messages within 24 hours of the customer's last message).
4. Click **Ask for a review**. You see "Review request sent."

The message goes out through the account's own email or WhatsApp channel and appears in the contact's conversation
like any other message. The channel must already be connected (see [Email channels](/help/email-channels) and
[WhatsApp](/help/whatsapp)).

A contact can be asked **once every 7 days**.

## Ask many contacts at once

1. Go to **Contacts**. Tick contacts, or open a smart list or filter and choose **Select all matching**.
2. Choose **Ask for a review** and pick **WhatsApp (QR)**, **email** or the **WhatsApp API**.
3. The result tells you how many were asked and how many were skipped and why.

Rules:

- Up to **200 contacts** at a time. Messages go out straight away, five at a time, and each lands in the contact's
  conversation.
- These contacts are skipped (no request is created for them): asked in the last week, no phone number or email (or
  unsubscribed from email), or, for the WhatsApp API, outside the 24-hour window.
- Problems that apply to everyone stop the batch before anything is sent: no review link, the channel isn't
  connected, you don't have "Send review requests", or the plan's message limit is reached.
- The button only shows when Reputation is on for the account and you can send review requests.

## What the customer sees

1. They open their private link. The page asks "Hi <name>, how was your experience with <business>?" with 1 to 5
   stars and an optional box "Anything we could do better? (optional, only our team sees this)". They click **Send**.
2. Only the first rating counts.
3. If they rated 1 to 3 and did not leave a note, they are asked "We're sorry it wasn't better. What went wrong?"
   (only your team sees it) with a **Send to the team** button.
4. They can write a few words others can read and tick "<business> can show my first name, rating and these words on
   their website", then click **Share**. They can do this once (up to 1,000 characters).
5. Everyone, whatever their rating, sees "Would you also share your experience publicly?" and a **Write a review**
   button that opens your review link. There is no "review gating": unhappy customers are never hidden from the
   review site (Google's review policy forbids that). Clicking the button is recorded.

## The Reputation page

- Tiles for the dates you pick (the last 30 days at first): **Requests sent**, **Opened**, **Rated**, **Average rating**, **Clicked through** (went on to your review page)
  and **Private feedback**, with percentages of requests sent. "Opened" can include link previews made by WhatsApp.
- **Requests** table (latest 100): contact, when and how it was sent, status ("Not opened yet", "Opened" or "Went to
  your review page"), stars, private feedback and the customer's review words.

## Show reviews on your website (reviews widget)

Reviews the customer allowed are marked "Review (may be shown on your website)". Private ones are marked "Review
(private: not allowed on your website)" and can never be shown.

1. On a review the customer allowed, click **Show on website**. Click **Hide from website** to take it off. (Needs
   "Change review settings".) You can't edit the customer's words.
2. In the **Reviews widget** card, copy:
   - **Reviews page link**: a public page with review cards (stars, the words, first name and last initial, and the
     month). It shows 12 reviews by default; add `?limit=` to the link for up to 50.
   - **Embed code**: paste it into any website, or into a page's custom code section.

You can also add a **Reviews** section to a funnel or website page, which shows the same reviews in the page's own
colours and fonts. It stays hidden on the live page until there is a review to show. See
[Funnels and websites](/help/funnels-and-websites).

The widget shows nothing once Reputation is turned off for the account or the account is archived.

## How it connects

- **Automations**: the **Ask for a review** step sends the same request from a workflow, for example a few hours
  after an appointment is marked as showed or an order is paid. Choose WhatsApp (QR), the WhatsApp API or email; it
  uses your review link, message and subject. The step is skipped (the workflow carries on) when there is no review
  link, Reputation is off, the contact was asked in the last 7 days, the channel isn't connected, or the contact has no
  phone or email (or unsubscribed). See [Automations](/help/automations).
- **Conversations**: every request is a normal message in the contact's conversation, so replies arrive there. See
  [Conversations](/help/conversations).
- **Contacts**: single and bulk requests start from [Contacts](/help/contacts).
- Sending uses the account's own email and WhatsApp, so any sending costs are the account's own.

## Use it from AI apps (MCP)

If the account is connected to an AI app (see [MCP connector](/help/mcp-connector)):

- `list_review_requests`: requests (optionally for one contact) with ratings, private feedback and review words, the
  last 30 days' numbers, the settings, and the widget link and embed code.
- `update_review_settings`: change the review link, message or email subject.
- `send_review_request`: ask one contact now by email, WhatsApp (QR) or WhatsApp API.
- `set_review_shown`: show or hide an allowed review in the widget.
- `send_review_requests`: ask up to 200 contacts at once; contacts who can't be asked are skipped.

The same permissions apply as in the app.

## Troubleshooting

- **"Add your review link under Reputation → Settings first."** Save a review link in Settings before sending.
- **"This contact was asked for a review in the last 7 days."** Wait until a week has passed since the last request.
- **"Paste the full review link, starting with https://"** The link must be a complete https address.
- **"Keep {{link}} in the message: it's where the rating link goes"** Put `{{link}}` back in the message.
- **"You need "Send review requests" to do that."** or **"You need "Change review settings" to do that."** Ask an
  account admin or your agency to give you the permission.
- **"Sending a review request also needs access to Conversations."** You need the Conversations module too.
- **"The request was saved, but the message didn't go out. Check the conversation for the error."** Open the
  contact's conversation to see why (for example the channel is disconnected or the WhatsApp 24-hour window has
  closed), fix it, and try again after 7 days or send a message by hand.
- **"Only reviews the customer allowed can be shown."** The customer did not tick the box allowing their words on your
  website.
- **The WhatsApp API option is greyed out or fails.** The contact needs a phone number, and the API can only send a
  free-form message within 24 hours of their last message. Use WhatsApp (QR) or email instead.
- **Can I read my Google reviews here?** Not yet. Reputation tracks the ratings customers give through their own
  rating link and the clicks to your review site.
