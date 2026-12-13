---
title: Support inbox and support team
summary: Answer tickets and help chats from agencies' teams, add notes the customer never sees, assign them, set their status, set the help chat's AI key, and manage the support team.
area: admin
position: 35
---

The support inbox is where ASR's support team answers tickets and chats from **agencies' teams** (raised from **Help →
Contact support** in the agency or any of its client accounts). Open it from **Support inbox** in the super admin menu
(`/admin/support`).

A client account's own people never reach ASR: their tickets and chats go to their agency (**Client tickets** in the
agency menu), and you don't see them here. If an agency needs ASR's help with one, it opens its own ticket about it
("Client ticket #N: …").

## Who can use it

Platform staff: the owner, admins and support staff. Only the platform owner adds people to the support team or
removes them.

A ticket shows you the ticket only. To look around the customer's account, you still need an owner visit or support
access from the agency (see [Owner visits and support access](/help/admin-owner-visits)).

## The inbox

- **Notifications** at the top list what's new for you: **New ticket** (sent to everyone on the team), **Customer
  replied** (to the person it's assigned to, or everyone while nobody has it) and **Assigned to you**. Opening a ticket
  clears its notices; **Mark all read** clears them all. Notices you haven't read after 2 minutes are also emailed to you.
- Tabs: **Open** (waiting on us), **Waiting on customer**, **Solved**, **With the assistant** and **All**. Open and
  waiting show their counts.
- Filter by who it's **Assigned to** (Anyone, Me, Nobody, or a person), and search by words in the subject or a ticket
  number (for example `1042` or `#1042`). Click **Filter**.
- Each row shows the subject and number (and **High priority** when the customer ticked urgent), who sent it and from
  which agency and client account, the status, who has it, and the last update. A dot marks a customer message nobody on
  the team has opened yet.

The heading also shows how many tickets are assigned to you and how many open ones nobody has taken.

## Answer a ticket

1. Click the subject. You see the whole conversation, the customer's name and email, and their agency and client
   account (**Open the agency** goes to the agency's page).
2. Write in **Reply**.
3. Choose **Then set status**: **Waiting on customer** (the default), **Open** or **Solved**.
4. Click **Send**. The reply is emailed to the customer and shown in their **Help → Your tickets**. If nobody had the
   ticket, it's now assigned to you.

To leave something for the team only, tick **Note for staff only (not sent)** before **Send**. Notes show with a
**Note: not sent to the customer** label, are never emailed, and never shown to the customer. A note doesn't change the status.

When the customer replies (in the app or by email), the ticket goes back to **Open**.

## Help chats

People ask the help assistant from **Ask for help** in their menu. While only the assistant is answering, the chat
stays under **With the assistant**, and nobody is told. You can read those chats to see what people ask and which
answers fell short (often a sign a help article needs work).

When they click **Talk to a person**, the chat moves to **Open**, everyone on the team gets a **Chat needs a person**
notice, and the row is marked **Chat**. Answer it like a ticket: your reply shows in their chat panel within a few
seconds, and is emailed to them as well. If they click **Raise a ticket**, it becomes an ordinary ticket and they get the
usual ticket emails.

The assistant's answers show as **Assistant** with the guides it linked. ASR pays for them, on the key set in **Help
chat AI** (below), and it answers up to 50 questions a day per person. Without a key, it lists the matching guides and
offers a person.

## Help chat AI

**Support inbox → Help chat AI** (`/admin/support/ai`) shows which AI the help chat uses for agencies: the provider,
the model and the last characters of the key.

The platform owner and admins can change it:

1. Pick the **Provider** (Anthropic, OpenAI, OpenRouter or xAI).
2. Enter the **Model** (leave it as it is for the provider's default).
3. Paste the **API key**. It's stored encrypted and never shown again. To change only the model later, leave the key
   empty (same provider).
4. Click **Save**.

**Remove the key** stops AI answers (the chat then lists matching guides). Without a key here, the chat uses the
server's own key (`SUPPORT_AI_API_KEY`) if one is set. Client accounts' chats never use this key: an agency can give
its clients a chat on its own AI key.

## Status, priority and assignment

On the right of a ticket, change **Status**, **Priority** (Normal or High) and **Assigned to** (anyone on the support
team, or Nobody), then click **Save**. The person you assign it to gets an **Assigned to you** notice.

## Reply by email

Ticket emails come from "ASR Support". Staff notices carry the same reply address as the customer's emails: reply to
a notice from the email you sign in with, and your reply goes to the customer as a staff reply (the ticket moves to
**Waiting on customer**). Replies from addresses that aren't the customer's or a support team member's are ignored.

## The support team

**Support inbox → Support team** lists everyone who answers tickets, with their role.

The platform owner can:

1. Type the **Email** the person signs in with (they must have signed in once) and pick **Role**: **Support** or
   **Admin**.
2. Click **Add**.

**Remove** takes someone off the team: their open tickets go back to Nobody. The owner can't be changed here.

Everyone on the team can also open the super admin panel, so add only people you trust.

## Use it from AI apps (MCP)

- `list_support_inbox`: the inbox, with counts (status, assigned, search; `bot` for chats with the assistant).
- `get_support_ticket`: one ticket with its messages and notes.
- `reply_support_ticket`: reply to the customer (and set the status).
- `add_support_note`: a note the customer never sees.
- `set_support_status`, `assign_support_ticket`: status, priority and assignment.
- `list_support_staff`, `set_support_staff`: the team (adding and removing is for the owner).
- `mark_support_notifications_read`: clear your support notifications.
- `get_support_ai`, `set_support_ai`, `clear_support_ai`: the help chat's AI (the key is never shown).

## Troubleshooting

- **"Pick someone from the support team."** You can only assign tickets to people on the support team.
- **"No one has signed in with that email yet. Ask them to sign up first."** The person needs to sign in to the app once
  before you can add them.
- **"Owners can't be changed here."** The owner's role is fixed.
- **A customer says they never got our reply.** Check the reply shows in the ticket (not as a note). Emails go out within
  a minute or two; ask them to check spam, or to open **Help → Your tickets**.
