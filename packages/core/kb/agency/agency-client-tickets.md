---
title: Tickets from clients and client chat
summary: Answer your client accounts' support tickets yourselves, by email or in the app, choose the support email they go to, and give your clients a help chat on your own AI key.
area: support
position: 75
---

Your client accounts' own people (the people you invited to a client account, not your agency team) get support from
**you**, not from ASR. Their tickets, and their help chats when you turn the chat on, come to **Support** > **Tickets** in
the agency menu (`/agency/<your agency>/help/clients`) and to your support email. ASR never sees them.

Your own team still gets help from ASR: tickets you raise from **Help → Contact ASR support**, or from a client account
while you're signed in as a member of the agency, go to ASR's support team.

## Who can use it

Everyone on the agency's team can read and answer client tickets. People who manage white-label settings change the
settings card on the same page.

## Set it up

On **Tickets**, in **Support for your client accounts**:

1. **Client accounts can**: **Raise tickets with us** (the default) or **Only read the help articles** (they keep the
   guides, but there's no **Contact support**).
2. **Support email**: where new client tickets, chats passed to a person and client replies are emailed, for example
   `support@youragency.com`. Leave it empty to email your agency owners instead.
3. **Give client accounts the help chat**: adds **Ask for help** to your clients' menu. The assistant answers from the
   help guides; **Talk to a person** passes the chat to you. It runs on **your own AI key**, so your AI account is
   billed for it, never ASR's. Add a key first on **AI** in the agency menu (see
   [AI settings and spend](/help/ai-settings-and-spend)). It uses the provider you chose for writing when you have that
   key, otherwise Anthropic, OpenAI, OpenRouter or xAI, in that order.
4. **Client accounts with the chat**: every client account is ticked. Untick any you want to leave out: they don't get
   **Ask for help**, but they keep the help guides and can still raise tickets. New client accounts get the chat.
5. Click **Save**.

## Answer a client ticket

1. Open **Support** > **Tickets**. At the top, choose **All clients**, **Self-managed** or **Managed by you**; the number
   is how many are open. Tabs: **Open** (waiting on you), **Waiting on client**, **Solved**, **With the assistant** (chats
   only the assistant has answered) and **All**.
2. Click the subject. You see the conversation, who sent it and from which client account (**Open the client account**
   goes there).
3. Write in **Reply**, choose **Then set status** (**Waiting on customer** by default) and click **Send**. The client
   sees it in **Help → Your tickets** and gets it by email from "&lt;your agency&gt; Support", signed with your agency's
   name. If nobody had the ticket, it's now assigned to you.
4. Tick **Note for staff only (not sent)** to leave a note for your team. Notes are never emailed or shown to the
   client.

On the right, change **Status**, **Priority** and **Assigned to** (anyone on your agency team), then click **Save**.

**Self-managed** clients have no chat with you and aren't in the Client Hub, so their tickets here are how they reach
you. They're marked **Self-managed** in the list. Clients you manage can raise tickets too, and still have their chat and
its **Tickets** tab in the [Client Hub](/help/agency-board-chat-and-projects).

## Answer by email

The emails we send to your support email carry the ticket's own reply address. Reply from your support email, or from
the email you sign in with, and your answer goes to the client as a reply from your team. Replies from other addresses
are ignored, to keep tickets private.

## Ask ASR about a client ticket

If you need ASR's help with a client's problem, write it in **Ask ASR support about this** on the ticket and click
**Send to ASR support**. It opens a ticket with ASR ("Client ticket #N: …") under **Help → Support tickets**. Your
client doesn't see it.

## Use it from AI apps (MCP)

- `list_support_inbox` with `agency_id`: your client tickets, with counts. Add `management: self` for self-managed clients' only.
- `get_support_ticket`, `reply_support_ticket`, `add_support_note`, `set_support_status`, `assign_support_ticket`: read,
  answer and manage a client ticket.
- `ask_asr_about_ticket`: ask ASR support about a client's ticket.
- `get_agency_support_settings`, `update_agency_support_settings`: client tickets on or off, the support email and the
  client help chat.

## FAQ

**My clients don't see Ask for help.** Turn on **Give client accounts the help chat**, make sure that client account is
ticked under **Client accounts with the chat**, and that you have an AI key on **AI**.

**Can ASR read my clients' tickets?** No. Only your agency's team, the person who raised it and the client account's
admins can.

**Who pays for the client chat?** You do, through your own AI key. ASR's key is only used for your own team's chats with
ASR.
