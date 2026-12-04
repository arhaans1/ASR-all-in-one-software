# Social planner (Facebook + Instagram)

Plan, approve and publish posts to clients' Facebook Pages and Instagram professional accounts from each client
account (sidebar → **Social planner**, module `social`). Stage 1 covers the planner, composer, media and scheduled
publishing. Stage 2 (comments and DMs in Conversations, workflow triggers and actions, insights) is not built yet; see
"Stage 2" below.

## Pieces

| Where | What |
|---|---|
| `packages/db/src/schema/social.ts` | `social_settings` (require approval), `social_accounts` (one row per Page and per Instagram account, Page token encrypted), `social_posts`, `social_post_targets` (one row per post × account: its own text, status, attempts, retry time, Meta ids) |
| `packages/db/migrations/0265_social_planner.sql`, `0266_social_planner_fns.sql` | tables; catalog keys, RLS, grants, triggers (`app.social_post_rules`, `app.social_target_rules`, `app.social_post_alerts`), `app.notify_social`, and the publisher's `app.social_publish_claim` / `app.social_target_result` (app_service only) |
| `packages/core/src/social.ts` | Meta app config, Facebook Login (state, code exchange, Pages + linked Instagram), accounts, settings, posts (create / update / reschedule / approve / reject / retry / delete / list) |
| `packages/core/src/social-publish.ts` | Graph API calls and the publishing pass (`runSocialPublishing`, `publishSocialPostNow`) |
| `packages/core/src/social-client.ts` | browser-safe labels, limits and `socialPostProblems` (the composer's live checks; the server runs the same checks) |
| `apps/worker/src/social.ts` | the publisher loop on the Vultr worker (every 30 s) |
| `apps/web/src/app/s/[subAccountId]/social/` | calendar (month / week / list, drag to reschedule), composer, post page, accounts page |
| `apps/web/src/app/api/social/meta/start`, `callback` | Facebook Login for connecting Pages |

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
`instagram_manage_comments`, `business_management`. The comment and engagement scopes are asked for now so Stage 2
doesn't need everyone to reconnect.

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
  the author, `social_post_failed` to the author (then the account's admins) when a post fails fully or partly.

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
- `apps/worker/test/social.test.ts`: the loop and `SOCIAL_PUBLISHER=off`.

## Stage 2 (not built)

- Facebook and Instagram comments and DMs in Conversations (webhooks on the same Meta app).
- Workflow triggers: new comment, keyword comment, new DM, story reply. Actions: reply, private reply DM (within 7 days
  of a comment), tag, create contact, create deal, assign owner.
- Respect the 24-hour messaging window: no cold DMs.
- Insights: reach, engagement, followers per post and account.

Hook points: `social_accounts` already has each Page and Instagram id and token; `social_post_targets.external_id` is
the published post's id for comments and insights.
