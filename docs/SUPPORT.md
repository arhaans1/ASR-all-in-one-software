# Support and Knowledge Base

Built by session S4, with migrations in **0806–0810, then 0850–0869**. Another session is using 0811–0830, so S4 skips
that block. Status: plan (December 2026). Each PR below updates this file as it lands.

## What people get

1. **Help center (knowledge base).** Every page has a **Help** item: agency, client account and super admin.
   - It holds a detailed, end-to-end article for every feature, plus search.
   - Platform support staff write and edit the articles in the super admin panel.
2. **Support chat.** A floating "Help" button in agency and client-account screens. It opens a chat:
   - The AI answers from the help articles and links the articles it used.
   - When the AI can't answer, or the person asks for a human, it says it will connect them to the support team. That is a live handoff: staff see the chat in their inbox and reply in it.
   - The person can also turn the chat into a ticket.
3. **Tickets.** Agencies and client accounts raise tickets from Help → "Contact support", from the chat, by email reply, or through the MCP. Tickets go to the **platform's** support staff, not to the agency's own team.
   - Every staff reply is emailed to the customer through Resend.
   - Every customer message is emailed to the assigned staff member (or to all support staff while a ticket is unassigned).
   - Both sides can reply by email, and inbound replies thread back onto the ticket.
4. **Support inbox** (super admin → Support). Holds chats waiting for a human, and tickets.
   - Assign to staff; status open / pending / solved; filters (mine, unassigned, status, agency).
   - Internal notes, and a badge for anything new.
   - Notifications: in the panel, and by email.

Everything is also available through the MCP (see "MCP tools").

## Who is who

- **Support staff** are `platform_admins` rows with role `owner`, `admin` or `support`. The `support` role is already
  in the catalog (`platform_support` → `platform.support`).
  - New SQL helper: `app.is_support_staff()`.
  - A CHECK constraint is added on `platform_admins.role`.
  - The owner adds and removes support staff on a new super admin page, **Support → Staff**. Today that is done only in the database.
- **Customers** are the signed-in people of an agency or client account.
  - Any member can open the help center, chat, and raise a ticket for the account they're in.
  - A ticket is visible to the person who raised it, to the agency's owners and admins (`app.can_agency(agency, 'team.manage')`), and, for a client account's ticket, to that account's owners and admins (`app.can(sub, 'team.manage')`).
- **White-label.** Agencies can hide ASR support from their client accounts with an agency setting, **Settings → Client support**: `agencies.client_support` (`asr`, the default, or `off`). With `off`, client accounts still get the help center, but without "Contact support" or the chat. The agency's own team always has support.

### Why staff can read these rows

Support tables are **platform records shared with the customer**: messages written *to* ASR. They are not tenant data,
so their policies allow `app.is_support_staff()`.

This is narrow, and limited to `support_*` and `kb_*` tables. A ticket gives staff no access to the account's other data; that still needs a support grant ("Log in as" / support access, `support_grants`). CLAUDE.md gets a line saying so, so the "never `OR app.is_platform_admin()`" rule stays intact for tenant tables.

## Data (migrations)

### Articles: `kb_articles` (platform table, no tenant)

- **Columns:**
  - `id`, `slug` (unique), `title`, `summary`;
  - `audience` (`agency` | `account` | `admin`), `area` (a module key from `modules.ts` or an agency or admin area key), `position`;
  - `body_md` (Markdown, the source), `body_html` (sanitized with the Docs sanitizer, `docContentToHtml`);
  - `search` (generated tsvector over title, summary and body, with weights A, B, C, plus a GIN index);
  - `published`, `seed_hash` (see "Built-in articles"), `updated_by`, `created_at`, `updated_at`.
- **RLS:**
  - Signed-in people read published `agency` / `account` articles.
  - `admin` articles and drafts are visible to support staff only.
  - Writes are for support staff only.
  - It has the audit and set_updated_at triggers.
- **Search** is Postgres full text (`websearch_to_tsquery('english', …)`, `ts_rank`, `ts_headline` for snippets), so no new extension and no embedding costs. pgvector can come later if search quality needs it.
- **Built-in articles:**
  - They live in the repo as Markdown with front matter (`packages/core/kb/<audience>/<slug>.md`: title, summary, area, position), written from the code and these docs.
  - `syncKbArticles` (super admin "Update built-in articles" button and MCP `sync_help_articles`) inserts new ones.
  - It updates an existing one only while its `seed_hash` still matches its current content, i.e. staff haven't edited it. Edited articles are left alone and listed as "edited; built-in version changed".

### Tickets and chats: `support_threads` and `support_messages`

- **`support_threads`:**
  - Owner: `agency_id` (FK `agencies`), `sub_account_id` (nullable; composite FK to `sub_accounts(id, agency_id)` when set), `requester_id`.
  - Kind and state: `kind` (`chat` | `ticket`), `status` (`bot` | `open` | `pending` | `solved`; `bot` means only the AI has answered and it's hidden from the inbox), `priority` (`normal` | `high`).
  - Content: `subject`, `channel` (`app` | `chat` | `email` | `mcp`).
  - Handling: `assigned_to` (support staff), `reply_token`.
  - Read state: `last_customer_at`, `last_staff_at`, `customer_read_at`, `staff_read_at`.
  - Also `solved_at`, `created_at`, `updated_at`.
- **`support_messages`:** `thread_id`, `author_kind` (`customer` | `staff` | `ai` | `system`), `author_id`, `body` (plain text, shown with line breaks), `internal` (staff notes, never shown to customers or emailed), `via` (`app` | `email` | `mcp`), `email_message_id`, `article_ids` (the articles the AI cited), `created_at`.
- **RLS:**
  - The customer side, as in "Who is who", sees non-internal messages only.
  - Staff see everything.
  - Customers can't change status (except to re-open by replying) or assignment.
  - Audit trigger, plus tests in `packages/db/test/rls.test.ts`.
- **Status rules** (a trigger):
  - A customer message re-opens a pending or solved thread.
  - A staff reply moves `open` → `pending`, unless staff choose a status.
  - Pending tickets with no customer reply for 7 days are solved by the tick, with a system message.
- **Rate limits** (SECURITY DEFINER functions): 20 new tickets per account per day, 200 chat messages per person per day.

### Staff notifications: `support_notifications`

- Columns: `staff_id`, `thread_id`, `kind` (`new_ticket` | `handoff` | `customer_reply` | `assigned`), `read_at`, `emailed_at`.
- Rows are created by triggers on threads and messages:
  - for the assignee;
  - or, while a thread is unassigned, for every support staff member;
  - `handoff` notifications are emailed at once.
- The tick emails unread ones after 2 minutes, batched per staff member.
- The super admin shell shows the unread count on the **Support** item.

## Email (Resend)

- **Outbound** goes through `sendPlatformEmail`, with these additions:
  - The `Reply-To` is a signed address, `t<thread hex>.<sig>@<SUPPORT_EMAIL_DOMAIN>`, signed the same way as SES replies (HMAC keyed from `APP_ENCRYPTION_KEY`, purpose `support-reply`).
  - `headers` carries `Message-ID`, `In-Reply-To` and `References`, so mail apps thread the conversation.
  - Customers get: ticket received (with the ticket number), each staff reply, and solved.
  - Staff get: new ticket, customer reply, handoff, and assigned to you.
- **Inbound:** Resend receiving on `SUPPORT_EMAIL_DOMAIN` (its MX records point at Resend).
  - The `email.received` webhook posts to `/api/support/inbound`, signed in the Standard Webhooks / Svix format; the check reuses the `verifyAuthHook` code, keyed by `RESEND_INBOUND_SECRET`.
  - The handler:
    1. fetches the message from Resend's API by its id;
    2. checks the signed address;
    3. matches the sender: the requester or one of the account's people → customer message; a support staff member's email → staff reply; anyone else → dropped and logged;
    4. strips quoted history and signatures (`On … wrote:`, `>` lines, and the separator line our emails include);
    5. records the message through a service function, `support_record_email` (`withService`).
  - **To verify against Resend's docs at build time:** the exact payload and fetch-API shape. resend.com wasn't reachable from the build session when this was written.
  - Without `SUPPORT_EMAIL_DOMAIN`, emails still go out, but replies point people back to the app.
- **New tickets by email** (sending to `support@…` with no thread) are out of scope for v1. They need sender-to-account matching.

## AI answers

- `answerSupportQuestion(question, history, audience)`:
  1. full-text search the top 6 published articles for the person's audience;
  2. pass their text, trimmed to about 12,000 characters, and the last 10 messages to the model;
  3. the reply schema is `{ reply, articleSlugs, confident, handoff }`.
  - If `confident` is false or `handoff` is true, the widget offers **"Talk to a person"** and **"Raise a ticket"**. The AI also says it can't answer this and offers to connect them.
  - Under the prompt rules, the AI only answers from the articles, never invents features, and links the articles it used.
- **Key and cost:** the platform pays.
  - The key is `SUPPORT_AI_API_KEY` (Anthropic), the model `SUPPORT_AI_MODEL`, defaulting to the small, fast Claude model, with a small output cap.
  - Each person gets 50 AI answers a day (counted in `support_messages`).
  - Without a key, the widget shows matching articles and the human and ticket options instead of an AI answer.

## Screens

- **Customer:**
  - The **Help** item in each shell's sidebar opens `/help` (search, articles by area), `/help/<slug>`, and **My tickets** (`/help/tickets`, `/help/tickets/<id>`: the thread, reply box and status). Pages work under `/agency/<id>/help` and `/s/<id>/help`, so the right account is known.
  - The **chat widget** is mounted once in `AppShell` for agency and client-account levels.
    - It shows a list of messages, an input, suggested articles, "Talk to a person" and "Raise a ticket".
    - It polls every 4 seconds while open and a human is on the chat.
    - It keeps the open chat across pages.
- **Super admin:**
  - **Support** inbox: a list with filters, then the thread view, with reply / internal note, status, assign and the customer's account (link to start an owner visit or support grant).
  - **Help articles:** list, edit (Markdown with live preview), publish / unpublish, "Update built-in articles".
  - **Staff**: owner only.

## MCP tools

| Customer (any member) | Staff only (`app.is_support_staff()`) |
|---|---|
| `search_help_articles` `{query, audience?}` | `list_support_inbox` `{status?, assigned?, agency_id?}` |
| `get_help_article` `{slug}` | `assign_support_thread` `{thread_id, staff_id?}` |
| `ask_support` `{question, thread_id?}`: AI answer, starts or continues a chat | `set_support_status` `{thread_id, status}` |
| `create_support_ticket` `{subject, message, sub_account_id?}` | `add_support_note` `{thread_id, body}` |
| `list_support_tickets` / `get_support_ticket` | `create_help_article` / `update_help_article` / `delete_help_article` |
| `reply_support_ticket` `{thread_id, message}` (staff: replies as staff) | `sync_help_articles` |
| `request_human_support` `{thread_id}`: handoff | `list_support_staff` |

## PRs

1. **Help center:** this plan, migrations `0806_kb` and `0807_kb_fns`, core (`kb.ts`: search, get, write, sync), the
   built-in articles for every feature (agency, client account and super admin), written from the code and
   `docs/*.md`, the super admin articles editor, the customer help center pages and the Help menu item, the MCP article
   tools, and RLS, core, MCP and e2e tests. (Foundation and articles ship together, to save production deploys.)
2. **Tickets and inbox:**
   - migrations `0808_support` and `0809_support_fns`, plus `platform_admins.role` check and staff page;
   - threads, messages and notifications;
   - the customer ticket pages and the super admin inbox;
   - Resend outbound with threading headers, and the inbound webhook;
   - the agency setting, MCP ticket and inbox tools, and tests (including the inbound handler with a signed fake payload).
3. **Chat:** migration `0810_support_chat_fns`, the AI answerer, the widget, live handoff in the inbox, MCP `ask_support` and `request_human_support`, and tests (model calls mocked).

Each PR lists its migrations in its body for the PM to apply, and is followed by a production smoke test.

## Settings (environment)

| Variable | Used for |
|---|---|
| `RESEND_API_KEY`, `EMAIL_FROM` | Already set. Outbound email. |
| `SUPPORT_EMAIL_DOMAIN` | Domain for signed reply addresses (Resend receiving), e.g. `support.asrmediapro.com` |
| `RESEND_INBOUND_SECRET` | Signing secret of the `email.received` webhook (`whsec_…`) |
| `SUPPORT_AI_API_KEY`, `SUPPORT_AI_MODEL` | AI answers (platform-paid; optional) |
