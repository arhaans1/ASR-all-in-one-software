# Social planner (Facebook + Instagram)

Plan, approve and publish posts to clients' Facebook Pages and Instagram professional accounts from each client
account (sidebar → **Social planner**, module `social`). Stage 1 covers the planner, composer, media and scheduled
publishing. Stage 2 adds comments and DMs in Conversations, workflow triggers and actions, and insights; see
"Stage 2: engagement and insights" below.

## Pieces

| Where | What |
|---|---|
| `packages/db/src/schema/social.ts` | `social_settings` (require approval), `social_accounts` (one row per Page and per Instagram account, Page token encrypted), `social_posts`, `social_post_targets` (one row per post × account: its own text, status, attempts, retry time, Meta ids) |
| `packages/db/migrations/0265_social_planner.sql`, `0266_social_planner_fns.sql` | tables; catalog keys, RLS, grants, triggers (`app.social_post_rules`, `app.social_target_rules`, `app.social_post_alerts`), `app.notify_social`, and the publisher's `app.social_publish_claim` / `app.social_target_result` (app_service only) |
| `packages/core/src/social.ts` | Meta app config, Facebook Login (state, code exchange, Pages + linked Instagram), accounts, settings, posts (create / update / reschedule / approve / reject / retry / delete / list) |
| `packages/core/src/social-publish.ts` | Graph API calls and the publishing pass (`runSocialPublishing`, `publishSocialPostNow`) |
| `packages/core/src/social-client.ts` | browser-safe labels, limits and `socialPostProblems` (the composer's live checks; the server runs the same checks) |
| `apps/worker/src/social.ts` | the publisher loop on the Vultr server (every 30 s; the `social` container) |
| `apps/web/src/app/s/[subAccountId]/social/` | calendar (month / week / list, drag to reschedule; a phone opens on the list unless a view was picked), composer, post page, accounts page |
| `apps/web/src/app/api/social/meta/start`, `callback` | Facebook Login for connecting Pages |
| `packages/db/migrations/0267_social_engagement.sql`, `0268_social_engagement_fns.sql` | stage 2: `social_identities`, `social_comments`, `messages.social`, insights / followers / webhook columns, `workflow_enrollments.context`; RLS and the server functions below |
| `packages/core/src/social-engage.ts` | stage 2: webhook check and parsing, recording comments and DMs, sending replies / private replies / DMs, the outbox, webhook subscriptions, insights and follower counts, the inbox and insights views |
| `apps/web/src/app/api/social/meta/webhook` | Meta's webhook (GET check, POST signed deliveries) |
| `apps/web/src/app/api/social/meta/data-deletion`, `deauthorize`, `apps/web/src/app/data-deletion`, `packages/core/src/social-privacy.ts`, migration `0269_social_meta_user.sql` | Meta's data deletion and deauthorize callbacks and the public status page (see "Data deletion and deauthorize") |
| `apps/web/src/app/s/[subAccountId]/social/insights` | the insights overview |

## Meta app

App-agnostic: the code reads the app from environment variables, so the live app (likely ZinoTrack) can be swapped in
without code changes.

| Where | Name | Value |
|---|---|---|
| Vercel | `SOCIAL_META_APP_ID` / `SOCIAL_META_APP_SECRET` | the Meta app used for publishing (falls back to `META_APP_ID` / `META_APP_SECRET`) |
| Vercel (optional) | `SOCIAL_GRAPH_VERSION` | Graph API version (falls back to `META_GRAPH_VERSION`, then `v21.0`) |
| Worker (optional) | `SOCIAL_META_APP_SECRET` | adds `appsecret_proof` to the worker's Graph calls (needed if the app requires it) |
| Worker (optional) | `SOCIAL_PUBLISHER=off` | turns the worker's publisher off |

Without the app id and secret the accounts page says publishing isn't set up and shows no Connect button.

The app needs Facebook Login with the redirect URI `https://<app domain>/api/social/meta/callback` and these
permissions (Advanced Access through App Review for clients' Pages): `pages_show_list`, `pages_read_engagement`,
`pages_manage_posts`, `pages_manage_engagement`, `instagram_basic`, `instagram_content_publish`,
`instagram_manage_comments`, `business_management`, plus Stage 2's permissions (see "App Review for Stage 2").

## Connecting accounts

People with `social.manage` click **Connect with Facebook** and pick the client's Pages. The callback swaps the code for
a long-lived user token, lists the Pages with their Page tokens (which don't expire when made from a long-lived token)
and each Page's `instagram_business_account`, and saves one `facebook` row per Page and one `instagram` row per linked
account. Tokens are sealed with `encryptSecret` and never logged; signed-in people can't select `encrypted_token`
(column grants). Connecting again refreshes the tokens and clears an error.

Each client's Instagram must be a **Business or Creator** account **linked to the Facebook Page**; Pages without one
are listed after connecting.

## Posts

A post has text, media (images, a carousel of up to 10, a video, or a Reel), an optional first comment, a date and the
accounts it goes to, each optionally with its own text (the composer offers one text per platform).

Statuses: `draft` → `pending_approval` → `scheduled` → `publishing` → `posted` / `partial` / `failed`.
Approval: `none`, `pending`, `approved`, `rejected`, `overridden`.

- **Save draft** keeps it (problems allowed). **Send for approval** needs `social.create`. **Schedule** and **Post now**
  need `social.publish`, and also `social.approve` when the account requires approval.
- **Client approval** (Social accounts → Client approval): when on, posts must be approved before they're scheduled.
  Approvers (`social.approve`, e.g. the `client_reviewer` role) approve or send back with a note. An agency member who
  isn't on the client's team approving or scheduling is recorded as `overridden`.
- Changing an approved post's content drops the approval. Published posts can't be changed; deleting a post doesn't
  remove it from Facebook or Instagram.
- The database enforces all of this in `app.social_post_rules` (people can only set draft / pending / scheduled; only
  the publisher marks posts published or failed).
- Alerts (bell and email, `team_notifications`): `social_approval_requested` to approvers, `social_approval_decided` to
  the author, `social_post_failed` to the author when a post fails fully or partly. Only people on the account; when the
  author isn't, its publishers instead (docs/PUSH.md "Who gets an account's alerts").

The AI connector can list accounts and posts, create and change drafts, send them for approval, schedule, approve and
delete them (`list_social_accounts`, `list_social_posts`, `create_social_post`, `update_social_post`,
`review_social_post`, `delete_social_post`; docs/MCP-TOOLS.md "Social planner").

## Bulk upload (CSV)

**Social planner → Bulk upload** (needs `social.create`) adds many posts at once, like GoHighLevel's CSV upload:

- One row per post, with the columns **Date**, **Time**, **Text** and (optional) **First comment** and **Image**, found
  by name (ignoring case; "Caption", "Post" or "Message" also work for the text, "Media", "Photo" or "Video" for the
  image). Dates like `2026-12-25` or `25/12/2026`
  (day first), times like `18:30` or `6:30 pm`, in the account's time zone. Up to 100 posts per file; a sample file
  is offered.
- Pick the accounts every post goes to and add them as **drafts** (rows without a date stay undated), **sent for
  approval** (when the account requires approval) or **scheduled** (needs `social.publish`, and `social.approve` when
  approval is required; every row needs a date and time).
- Each row is saved on its own, as the person, with the composer's checks. Rows with problems are listed by row
  number and the rest are still added.
- Pictures and videos come from the account's media library (upload them there first): the Image column holds their
  file names or their links, separated by `;` or `|` (up to 10). A name used by several files is reported; use that
  file's link. Instagram needs at least one, so rows without one can only be drafts for Instagram.
- Code: `importSocialPosts` in `packages/core/src/social-import.ts` (one savepoint per row), the page in
  `apps/web/src/app/s/[subAccountId]/social/import`.

## Write with AI

Under the post text, the composer has a box to **Write with AI**. Describe the post ("Diwali offer on teeth whitening") and the account's AI writes it. This matches GoHighLevel's Content AI in the social planner. Once there's text, the same box becomes **Rewrite with AI** ("shorter", "more playful", "add a question") and changes the current text.

- It writes for the chosen accounts: Instagram posts end with 5 to 10 hashtags, Facebook posts have at most 3, and "both" when both kinds of account are picked. It uses the brand kit's business name, tagline, tone of voice and facts. It doesn't invent prices, offers or links; where one is needed it writes a placeholder in square brackets.
- Nothing is saved until the person saves the post. Per-platform texts and the first comment stay as they are.
- Cost: it uses the account's own AI key and counts one AI request against the plan's monthly AI requests (feature `social_post`). Code: `writeSocialPostText` in `packages/core/src/ai-writing.ts` and `writeSocialPostAction`.

## RSS feeds

**Social planner → RSS feeds** turns new items from a blog, YouTube channel or news site into posts (GoHighLevel's RSS
posting). Needs "Write and edit social posts" (`social.create`); scheduling needs "Schedule and publish social posts".

- **Add a feed**: its https address (WordPress `…/feed`, a YouTube channel's
  `https://www.youtube.com/feeds/videos.xml?channel_id=…`, any RSS or Atom feed), an optional name (the feed's own title
  otherwise), the accounts, the post text and what happens to new items:
  - **Save as drafts**: the team finishes them in the planner (add a picture, pick a time);
  - **Send for approval**: approvers get the usual alert;
  - **Schedule**: posted as soon as the item is found, or **one a day** at a time in the account's time zone (the next
    free day after the feed's latest waiting post, at most two weeks ahead). When the account requires approval, they
    wait for it first.
- **Post text**: `{{title}}`, `{{link}}` and `{{summary}}` (the item's description without HTML, about 300 characters).
  Facebook shows a link preview for the link.
- **Instagram** needs a picture, so feeds make only drafts for Instagram accounts (the database refuses anything else).
- Items already in the feed when it's added (or when its address changes) are only remembered. Each later read makes at
  most 5 posts (the newest; the rest are listed as skipped), so a feed that suddenly republishes everything can't flood
  the planner. Each feed lists its latest items: already there, post made (with a link) or skipped (and why).
- Feeds are read about once an hour by the jobs tick (`runSocialFeeds`), **Check now** reads it within a minute, and
  **Turn off** stops it. A feed that can't be read shows why; it's tried again an hour later.
- The AI connector manages feeds too: `list_social_feeds`, `save_social_feed`, `set_social_feed_status`,
  `delete_social_feed` (docs/MCP-TOOLS.md "Social planner").
- Reading: public https addresses only (private and internal addresses are refused, redirects are checked again, at
  most 3), 10 seconds and 2 MB at most (`fetchFeed` in `packages/core/src/social-feeds.ts`; RSS 2.0, RSS 1.0 and Atom).
- Database (0631–0632): `social_feeds` (RLS: everyone with the planner sees them; `social.create` adds, changes and
  removes them, schedule needs `social.publish`; `app.social_feed_guard` checks the accounts, sets `created_by` and
  resets the reader's columns) and `social_feed_items` (read-only for people). The jobs tick uses
  `app.social_feeds_due` and `app.social_feed_record` (app_service only), which adds the posts as their feed's creator.

## Media

The media library now holds videos too (MP4 / MOV up to 50 MB; images up to 15 MB) in a **Social** folder. Videos go
straight from the browser to Storage on a one-time signed upload URL made with the person's own session (storage RLS
applies), then get recorded. Posts store each file's public URL, so the worker needs no Supabase settings and Meta can
fetch the files.

## Publishing

Scheduled publishing runs on the **Vultr worker** (`apps/worker/src/social.ts`), not Vercel cron (Hobby runs once a
day). Every 30 seconds it calls `runSocialPublishing` as `app_service`:

1. `app.social_publish_claim` locks up to 10 due targets for 10 minutes (`FOR UPDATE SKIP LOCKED`, so the worker and
   the app's **Post now** never publish the same target twice) and returns the sealed Page token.
2. Each target is published with the Graph API:
   - Facebook: text → `/{page}/feed`; one photo → `/{page}/photos`; several → unpublished photos then `attached_media`;
     video → `/{page}/videos` with `file_url`; Reel → `video_reels` start, hosted upload with `file_url`, finish.
   - Instagram: one image or a Reel (`REELS`, shared to the feed) → container → wait for `FINISHED` → `media_publish`;
     carousel → child containers (`is_carousel_item`) → `CAROUSEL` container → publish. Videos are polled (up to 30
     minutes); the container ids are kept on the target so a later pass carries on rather than starting over.
   - The first comment goes to `/{id}/comments`; if it fails the post still counts as posted.
3. `app.social_target_result` records the outcome and works out the post's status.

**Retries**: up to 4 attempts with 1, 5 and 15 minute waits (doubled for rate limits). Token errors (codes 190, 102, 10,
2xx) fail at once and mark the account **Reconnect**. **Retry** on a failed post queues the failed accounts again.

**Meta caps**: before each Instagram post the worker reads `content_publishing_limit`; at the limit it waits an hour.
If that check fails it falls back to 50 posts per account per rolling 24 hours (counted in the database). Facebook Page
rate limits come back as errors and are retried with longer waits.

**Post now** and **Retry** also publish straight from the web request (so they work before the worker is updated);
anything slower, like videos still processing, is finished by the worker.

## Tests

- `packages/core/test/social.test.ts`: connecting (mocked Graph), posts, approval and override, rescheduling, retry,
  publishing to Facebook and Instagram (photo, carousel, Reel, first comment, caps, waits, token errors) with a mocked
  `fetch`; no real tokens.
- `packages/db/test/rls.test.ts` "social planner": tenant isolation, unreadable tokens, insert resets, publisher-only
  statuses, locks while publishing, server-only claim / result / notify.
- `packages/core/test/social-engage.test.ts` (stage 2, mocked Graph and signed webhook bodies; no real tokens): the
  verify token and signature checks, parsing (echoes and the Page's own comments left out), recording comments, DMs,
  story replies and mentions on new or existing contacts (once, in every client account that connected the Page),
  inbox replies (public, one private reply per comment within 7 days, DMs only inside the 24-hour window), rate-limit
  retries through the outbox, token errors, the workflow triggers (keyword, per post, DM, story) and steps, merging
  contacts, webhook subscriptions, insights with refused metrics and follower counts, and the overview.
- `packages/db/test/rls.test.ts` "stage 2": identities and comments read-only and scoped to Conversations and the
  contact, server-only insights / followers / webhook columns, app_service-only functions.
- `apps/worker/test/social.test.ts`: the loop, the outbox and insights passes, and `SOCIAL_PUBLISHER=off`.

## Stage 2: engagement and insights

### Comments and DMs in Conversations

Meta's webhooks come in at `POST /api/social/meta/webhook`. Every delivery is checked against `X-Hub-Signature-256`
(HMAC-SHA256 of the raw body with `SOCIAL_META_APP_SECRET`); a wrong or missing signature gets 401 and nothing is
stored. Meta's subscription check (`GET` with `hub.mode=subscribe`) only passes with `SOCIAL_META_VERIFY_TOKEN`.

What is recorded (`parseSocialWebhook`, then `app.social_record_inbound` as app_service):

| Webhook | Field | Becomes |
|---|---|---|
| Page (`object: page`) | `feed` (item `comment`, verb `add`) | a Facebook comment |
| Page | `messages` | a Messenger DM |
| Instagram (`object: instagram`) | `comments` | an Instagram comment |
| Instagram | `messages` | an Instagram DM, story reply (`reply_to.story`) or story mention (`story_mention` attachment) |

Echoes of our own sends, deletions, edits, reads and the Page's own comments are left out. Each event goes to every
client account that connected that Page or Instagram account (`app.social_route`); the same id is stored once per
account (`provider_message_id` is `<social account id>:<Meta id>`), so Meta's re-deliveries do nothing.

The person is matched by their Facebook / Instagram id on that account (`social_identities`), or a new contact is
created through `app.upsert_public_contact` (name from the comment, the Messenger profile or the Instagram username;
source "Facebook" / "Instagram"). Comments are also kept in `social_comments` (post id, permalink, whether we replied
and whether a private reply was sent). Messages land in the contact's conversation with channel `facebook` or
`instagram` and `messages.social` saying what it was (`comment`, `dm`, `story_reply`, `story_mention`, `comment_reply`,
`private_reply`). Comments don't count as "replied" for automations' **Stop early when they reply**; DMs do.

### Replying from the inbox

- **Reply publicly** on a comment bubble: posted under the comment (`POST /{comment}/comments` on Facebook,
  `/{comment}/replies` on Instagram).
- **Private reply** on a comment bubble: a DM answering the comment (`POST /{page}/messages` with
  `recipient.comment_id`). Meta allows **one per comment, within 7 days** of it; the database claims the comment
  (`social_comments.private_reply_message_id`) so two people can't both send one, and releases it if sending fails. The
  reply's `recipient_id` links the commenter's Messenger id to the contact, so later DMs land in the same thread.
- **Messenger / Instagram DM** in the channel picker: only while the 24-hour window is open (the contact messaged that
  Page or account in the last 24 hours, `social_identities.last_inbound_dm_at`). **No cold DMs**: outside the window the
  option is disabled, the server refuses it, and `app.social_send_context` checks again right before sending.

Text limits: Facebook comments 8,000, Instagram comments 2,200, Messenger 2,000, Instagram DMs 1,000 characters. Files
and "Send later" aren't offered for these channels.

### Rate limits and retries

A send that Meta rejects as busy or rate-limited stays `queued` with a retry time (1 minute, or 5 for rate limits,
doubling up to 3 times); the every-minute tick (`runSocialOutbox` in `/api/jobs/tick`) and, once updated, the worker
retry it. After 4 tries, or a day in the queue, it's marked failed. A dead token (code 190 etc.) marks the account
**Reconnect**. Nothing here needs the worker: the tick does all of it, and the worker only adds capacity after
`deploy/wa-worker/update.sh` is run.

### Workflow triggers and steps

| Trigger | Settings |
|---|---|
| New Facebook / Instagram comment | platform, account, posts (any, or picked: posts from the planner or a pasted post id) |
| Comment with a keyword | the same plus keywords (any of them, not case sensitive) |
| New Facebook / Instagram DM | platform, account (story replies and mentions don't count) |
| Instagram story reply or mention | account; replies, mentions or both |

The event is saved on the enrollment (`workflow_enrollments.context.social`: platform, account, comment, post, kind,
text), so the steps know which comment to answer.

| Step | What it does |
|---|---|
| Reply to the comment | a public reply under the comment that started the run |
| Private reply to the commenter (DM) | one per comment, within 7 days; skipped otherwise |
| Send a Facebook / Instagram DM | only inside the 24-hour window; skipped otherwise |

Tag, create or update contact, create deal and assign owner are the existing steps (**Add tag**, **Update contact
field**, **Create deal**, **Assign owner**); the contact already exists when the run starts. Per-post
matching uses the post id Meta sends (`<page>_<post>` on Facebook; the media id on Instagram); a picked post matches
either the full id or the part after `_`. Comments on Facebook videos and Reels may carry a different id than the one
the planner stored, so pick those by pasting the id Meta shows.

### Insights

The tick reads numbers for posts published from the planner (hourly for 2 days, every 6 hours up to 14 days, then daily,
up to 90 days) and follower counts every 6 hours (`runSocialInsights`; a rate limit stops the pass). Shown on the post
page (with **Refresh numbers**, at most every 2 minutes per post) and on **Social planner → Insights** (followers per
account, and reach, impressions and engagement per post for 7 / 30 / 90 days).

| Platform | Reach | Impressions | Engagement |
|---|---|---|---|
| Instagram | `reach` | `views` | `total_interactions` (or likes + comments + shares + saves) |
| Facebook post / photo | `post_impressions_unique` (or `post_total_media_view_unique`) | `post_impressions` (or `post_media_view`) | reactions + comments + shares |
| Facebook video / Reel | `total_video_impressions_unique` | `total_video_impressions` (or `blue_reels_play_count`) | likes + comments |

Metrics Meta refuses for a post (retired or not valid for that post type) are tried one by one and left out.

### Setting it up

1. Vercel: `SOCIAL_META_VERIFY_TOKEN` (a long random string you choose; never commit it).
2. In the Meta app (done by the app's admin, not by the code): Webhooks → **Page**: callback
   `https://<app domain>/api/social/meta/webhook`, the verify token above, fields `feed` and `messages`. **Instagram**:
   the same callback and token, fields `comments` and `messages`.
3. Each Page is subscribed to the app automatically when it's connected (`POST /{page}/subscribed_apps` with
   `feed,messages`); **Social planner → Accounts** shows "Comments and messages: on" and has a **Turn on** button.
4. Accounts connected before Stage 2 click **Connect more or reconnect** once to grant the new permissions.
5. For Instagram DMs the account's owner turns on Instagram app → Settings → Messages and story replies → Message
   controls → Connected tools → **Allow access to messages**.

### App Review for Stage 2

New permissions (asked for at connect time; Advanced Access through App Review for clients' Pages):

| Permission | Why |
|---|---|
| `pages_manage_metadata` | subscribe each Page to the app's webhooks |
| `pages_read_user_content` | read comments and commenters on the Page's posts |
| `pages_messaging` | Messenger DMs and private replies to comments |
| `read_insights` | Page post insights |
| `instagram_manage_messages` | Instagram DMs, story replies and mentions, private replies to Instagram comments |
| `instagram_manage_insights` | Instagram media insights and follower counts |

Already asked for in Stage 1 and used here: `pages_manage_engagement` (public replies on Facebook),
`pages_read_engagement`, `instagram_manage_comments` (Instagram comments and replies), `instagram_basic`.

Webhook fields to subscribe: Page `feed`, `messages`; Instagram `comments`, `messages`. (`live_comments`, `mentions`
and message reactions / reads are not used.)

### Server functions (app_service only)

`app.social_route`, `app.social_identity_name`, `app.social_record_inbound`, `app.social_send_context`,
`app.social_send_result`, `app.social_outbox_due`, `app.workflow_social_queue`, `app.social_account_tokens`,
`app.social_webhooks_result`, `app.social_insights_due`, `app.social_insights_save`, `app.social_followers_due`,
`app.social_followers_save`, `app.social_record_lead` (Facebook lead forms), and `app.social_meta_user_disconnect` (Meta's data deletion / deauthorize callbacks). People only read `social_identities` and `social_comments` (Conversations module and the
contact in their scope); the insights, follower and webhook columns are set by the server only (reset on insert,
no update grant).

## Lead forms (Facebook Lead Ads)

Like GoHighLevel's "Facebook lead form submitted". Off until `SOCIAL_META_LEADS=1` is set in Vercel; with it on:

- **Connect** also asks for `leads_retrieval` and `pages_manage_ads` (both need Meta App Review; Pages connected
  earlier reconnect once to grant them), and each Page is subscribed to the `leadgen` webhook field beside `feed` and
  `messages` ("Turn on comments and messages" re-subscribes existing Pages).
- **The webhook** (`/api/social/meta/webhook`, same signature check) gets `leadgen` changes naming the lead. For every
  client account that connected the Page, the server reads the lead (`GET /{leadgen_id}`: answers, form, ad, campaign)
  and the form's name with the Page token, then calls `app.social_record_lead`:
  - the contact is matched by email or phone, or added with source "Facebook lead form: <form name>"; `full_name` is
    split into first and last name;
  - every other answer is offered by its question key (lower case, `a-z 0-9 _`, e.g. "What is your budget?" →
    `what_is_your_budget`), and fills the contact field with that key (read-only system fields are left alone);
  - the lead is stored once per account in `social_leads` (Meta's retries are ignored) and all answers go in a note;
  - leads without an email or phone are skipped, and Meta errors (a token without `leads_retrieval`) are logged
    without the token and don't fail the webhook.
- **Automations**: the trigger "Facebook lead form submitted (Lead Ads)" (`facebook_lead_form`, shown in the builder
  only while the flag is on) can be narrowed to one Page and to forms (picked from forms that already sent leads, or
  by the form id from Meta's Instant Forms library). The run keeps `context.lead` (form, ad, campaign, lead id).
- **Who sees leads**: people with Contacts who can see the contact (RLS); only the server writes them. Merging
  contacts moves the leads to the kept contact.
- **MCP**: `list_facebook_lead_forms` (forms that sent leads, and whether the flag is on) and `list_facebook_leads`
  (filter by `form_id` or `contact_id`; answers, ad, campaign, Page, time). Both need Contacts and only read.

To test before App Review, use Meta's Lead Ads Testing Tool with a Page you admin while the app is in development mode.

## Data deletion and deauthorize (Meta app settings)

Meta requires a data deletion callback and lets apps register a deauthorize callback. Both are public endpoints (no
session; the proxy lets them through) that check Meta's `signed_request` (`<signature>.<payload>`, base64url,
HMAC-SHA256 of the payload with `SOCIAL_META_APP_SECRET`, falling back to `META_APP_SECRET`) in
`packages/core/src/social-privacy.ts`:

| Meta app setting | URL | What happens |
|---|---|---|
| Facebook Login → Settings → **Deauthorize callback URL** | `https://<app domain>/api/social/meta/deauthorize` | the person removed the app: every Page / Instagram account they connected (in any client account) is disconnected, which deletes its sealed token, its queued posts and its comment / DM links |
| Facebook Login → Settings → **Data Deletion Request URL** (or App settings → Basic → User data deletion) | `https://<app domain>/api/social/meta/data-deletion` | the same, then answers `{ url, confirmation_code }`; Meta shows both to the person |
| App settings → Basic → **Privacy Policy URL** | `https://<app domain>/privacy` | includes a "Facebook and Instagram data" section |
| (for reviewers / people) | `https://<app domain>/data-deletion` | public instructions; `?code=…` shows the status of a request |

- Which accounts belong to the person: `social_accounts.meta_user_id`, the app-scoped Facebook user id saved when
  connecting (`GET /me?fields=id` during the code exchange). People can write it but not read it. Accounts connected
  before this was added have none; they're matched after the next reconnect.
- `app.social_meta_user_disconnect(user_id)` (app_service only) deletes those rows, clears the Meta Ads token, ad
  account and identity that person connected with Facebook Login (`meta_ad_links.meta_user_id`, docs/META_ADS.md), and
  returns how many.
- Confirmation codes are stateless: `<time>-<count>-<nonce>-<signature>`, signed with a key derived from
  `APP_ENCRYPTION_KEY`. They hold no personal data, so the status page shows only when the request was handled and how
  many accounts were removed. Deletion happens at once, so every valid code shows "Deletion completed".
- Comments and messages already received stay in the business's Conversations (the business controls that data); the
  page tells people to email for anything else.

### Public machine-to-machine routes

The proxy (`apps/web/src/proxy.ts`, `OPEN_PATHS` and the prefix checks) skips the session check for routes that verify
their own caller: Meta's webhook and callbacks above, payment and billing webhooks, WhatsApp channels, Amazon SES events
and inbound replies (`/api/email/inbound`, SNS-signed), Supabase's send-email hook, and the jobs (`CRON_SECRET`).
`/api/social/meta/start` and `/api/social/meta/callback` need the signed-in person and stay behind sign-in.
`apps/web/test/proxy-open-routes.test.ts` checks both lists.
