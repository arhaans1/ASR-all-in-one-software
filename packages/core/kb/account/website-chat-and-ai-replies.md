---
title: Website chat and AI replies
summary: Put a chat button on any website so visitors can message you, answer them from Conversations, and let an AI assistant reply to website chat and WhatsApp messages with your business details, handing over to your team when needed.
area: conversations
position: 90
---

The **website chat** adds a chat button to your website. Visitors leave their name and email (or phone) and chat with you; every message lands in **Conversations**, where your team replies. **AI replies** can answer website chat and WhatsApp messages for you, using only the business details you give it, and hand the conversation to your team when it can't help.

Both are set up under **Conversations → Channels**, on the **Website chat** and **AI replies** cards.

## Who can use it

- Needs the **Conversations and broadcasts** feature on the account's plan.
- Setting up the chat widget and AI replies is for admins (account admins and your agency's team).
- Anyone who can send messages can reply to chats, and use **Stop AI** / **Let AI reply** in a conversation.
- AI replies need an AI key on the account, added under **Pages → AI settings** (Claude, ChatGPT, Grok or OpenRouter) by an admin. AI usage is billed to that key, so the client pays the AI provider directly.

## Set up the website chat

1. Go to **Conversations → Channels**.
2. On the **Website chat** card, click **Set up chat** (or **Edit** later).
3. Fill in:
   - **Show the chat on the website**: on or off. Off hides the button everywhere without removing the code.
   - **Title**: up to 60 characters, for example "Chat with us".
   - **Greeting**: up to 300 characters, shown when the chat opens.
   - **Colour**: the button and header colour.
   - **Also ask for a phone number (email or phone is then enough)**: tick it to offer a phone field. Otherwise visitors give their email.
   - **Button on the**: **Right** (default) or **Left** of the page.
   - **Office hours** (optional): tick **Show when you're away (in this account's time zone)**, pick the days you're open and the **From** and **Until** times, and write an **Away message** (up to 300 characters).
4. Click **Save**.
5. Copy the embed code that now appears on the card and paste it before `</body>` on every page of your website (or into a page's body code). It works on your pages built in this app, HTML pages and outside sites.

The card shows **On** or **Off**.

### Office hours

Outside office hours the chat's header says "Away", and visitors see your away message (with your hours under it, like "Mon–Sat, 10:00 am – 7:00 pm (IST)") above the form and after their first message. If you leave the away message empty, it says "We're away right now. Leave a message and we'll reply when we're back," with the next opening time filled in. Visitors can still write while you're away, and the AI still answers if AI replies are on for website chat. The away message is only shown, never sent.

## What the visitor sees

1. They click the chat button and the chat opens in a small window.
2. For the first message they enter **Your name**, their email (or phone) and their message, then click **Start chat**.
3. They see "Thanks! We'll reply here soon. If you leave, we'll get back to you by email or phone."
4. Your replies appear in the chat while it's open (it checks every few seconds).
5. **Start a new chat** ends the session and starts over.

The visitor is matched to an existing contact by email or phone, or added as a new contact with the source "Chat widget". For privacy, the chat only shows messages from the current chat session, so someone typing a customer's email never sees their earlier messages, emails or WhatsApp.

## Reply to a chat

1. Open the thread in **Conversations**. Chat messages show "Website chat".
2. **Send as** is set to **Website chat** when the last message came from the chat.
3. Write your reply and send. It appears in the visitor's chat straight away.

While a chat thread is open, the inbox refreshes every 5 seconds. Chat replies can't be scheduled and can't include files. If the visitor has left, reply by email or WhatsApp instead.

### Limits

- 2,000 characters per message.
- 20 messages per 5 minutes per chat, and 60 new chat messages a minute per account.
- Per visitor address: 5 new chats and 60 messages per 10 minutes.
- A hidden field blocks simple bots. There's no CAPTCHA and no file upload.

## Set up AI replies

First add an AI key under **Pages → AI settings**. The **AI replies** card shows which key and model it will use (the most recently saved key).

1. Go to **Conversations → Channels**.
2. On the **AI replies** card, click **Set up AI replies** (or **Edit**).
3. Fill in:
   - **Let the AI reply**: on or off for the whole account.
   - **Channels**: **Website chat**, **WhatsApp (API)** and/or **WhatsApp (QR)**. Email is never answered by the AI.
   - **Assistant name** (up to 60 characters): what it calls itself, for example "Asha from Smile Dental".
   - **Instructions** (up to 4,000 characters): its job and tone, for example "Help people choose a treatment and get them to book a free consultation: (your booking link)".
   - **Business details** (up to 20,000 characters): services, prices, hours, address, links and common questions. The AI uses only these facts and never invents prices, offers or promises.
   - **Hand-off message** (up to 500 characters): what it says when it passes the conversation to your team. Default: "Thanks for your message! Someone from our team will reply shortly."
   - **Hand off after this many AI replies in a conversation**: 1 to 50 (10 by default).
4. Click **Save**.

To turn it on you need instructions or business details, and at least one channel.

### Add business details from a page

Under **Business details**, use **Add from a page**:
1. Pick **One of your pages** (it reads what's published, or the draft) or **A website address** (a public https page).
2. Click **Add text**.
3. The page's words (headings, text, prices, FAQ answers; not links or images) are added at the end of the box under "From (page title):". Up to 8,000 characters per page.
4. Trim anything the AI doesn't need or shouldn't say, then click **Save**.

Pages that only show their text with JavaScript have nothing to read.

## How AI replies work

- It replies within seconds on website chat and WhatsApp (API), and within about a minute on WhatsApp (QR).
- AI messages show "AI" in the thread.
- **It hands the conversation to your team** when the person asks for a human, is upset, has a payment or refund problem, needs advice the business details don't cover, or after the set number of AI replies. It sends the hand-off message (if it has nothing better to say), leaves an internal note with the reason, and marks the thread unread.
- **Your team takes over by replying**: a team member's own message in that conversation stops the AI there.
- Each thread with AI replies shows a bar at the top: "AI replies to new messages", "AI replying", "Handed to the team" or "AI off in this conversation", with **Stop AI** or **Let AI reply**. Letting it reply again starts its reply count over.
- Messages older than 30 minutes (for example after an outage) are left for the team.
- Do not disturb and the plan's WhatsApp allowance still apply. Each AI reply is one AI request against the plan's monthly AI limit. Without an AI key, or over a limit, the conversation goes straight to your team with a note.
- Nothing runs while Conversations is locked or hidden for the account.

## Other AI help in the inbox

These work whether or not AI replies are on, and use the same AI key:
- **Suggest a reply** drafts a reply for you to check and send.
- **Summarise** sums up a conversation, with an option to add it as a note.
See [Conversations](/help/conversations).

## How it connects

- [Conversations](/help/conversations): where chats and AI replies show up.
- [Contacts](/help/contacts): new chat visitors become contacts (source "Chat widget") and start "Contact created" automations.
- [Automations](/help/automations): a chat message ends steps waiting for "they reply". The "AI replies on / off (for this contact)" step turns the AI on or off for one contact. The "Customer replied" trigger is for email and WhatsApp only.
- [Funnels and websites](/help/funnels-and-websites): paste the embed code into a page's body code, and pull business details from your pages.
- [WhatsApp](/help/whatsapp): the AI can answer both WhatsApp kinds.

## Use it from AI apps (MCP)

- `get_conversation_ai`: the AI replies settings.
- `update_conversation_ai`: change them (admins). Fields you leave out keep their value.
- `set_conversation_ai`: stop the AI in one conversation, or let it reply again.
- `send_message` with `channel: "chat"`: answer a visitor in the chat widget.

## Troubleshooting

**"Add your AI key first (Pages → AI settings)."** An admin needs to add an AI key before the AI (or Suggest a reply and Summarise) can work.

**"Tell the AI about the business (instructions or business details) before turning it on."** Fill in at least one of them.

**"Pick at least one channel for AI replies."** Tick Website chat, WhatsApp (API) or WhatsApp (QR).

**"This month's ai requests limit (…) has been reached."** (shown for Suggest a reply and Summarise) The plan's monthly AI requests are used up. AI replies also stop and conversations go straight to your team until next month. Ask your agency if you need more.

**"Set up the chat widget under Conversations → Channels first."** You picked Website chat to reply but the widget isn't set up.

**"Files can't be sent in the website chat. Send them by email or WhatsApp."** Switch **Send as** to email or WhatsApp.

**"Chat replies go straight away."** Chat replies can't be scheduled.

**The chat button doesn't appear on my site.** Check **Show the chat on the website** is ticked, the embed code is on the page (before `</body>`), and you've published the page.

**Visitors see "Too many messages. Please wait a minute and try again."** The rate limit was reached; it clears within minutes.

**Visitors see "Your chat has expired. Please start a new one."** Their chat session is no longer valid. They click **Start a new chat**.

**From a page: "That page has no readable text (it may need JavaScript to show anything)."** Copy the text in by hand instead.

**The AI said something wrong.** Check the business details: the AI only uses what's there. Remove or correct the fact, and add clearer instructions.
