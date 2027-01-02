# Building a client's funnel through MCP

AI apps connected to the MCP endpoint (`/api/mcp`) can set up a client account end to end, without anyone
clicking through the app. This page lists the setup tools (pipelines, calendars, courses, products,
payments, domains, media). Automations and WhatsApp templates are in `AUTOMATIONS-MCP.md`; docs (native documents) in `DOCS.md`; sheets (spreadsheets) in `SHEETS.md`.

## Rules every tool follows

- **Same access as the app.** Every tool runs as the signed-in person (OAuth) through `withUser`, so
  row-level security applies. A tool checks the same module and level the app's page checks
  (`requireModuleAccess` in `apps/web/src/lib/mcp/access.ts`, which mirrors `requireModule`): the module
  must be in the client account's plan and turned on for the person, and admin-only screens need an admin
  (agency owner, staff, or a client account admin).
- **Audit-logged.** Changes go through the tenant tables' `audit` trigger with the person as the actor,
  the same as a change made in the app.
- **Inputs are checked** with zod, then by the same core functions the app uses (`packages/core`); an
  error comes back as a plain sentence.
- **Idempotent where it makes sense.** "Create" tools that are keyed by a name return the existing item
  (`created: false`) instead of making a duplicate, so a build can safely be run again.
- **Chainable.** Replies carry ids and links (board, booking, checkout, course and public links).
- Pass `sub_account_id` from `list_workspaces` to every tool.

## Pipelines

Admin-only, with the Opportunities module (the same as the pipeline editor on the Opportunities page).

| Tool | What it does |
|---|---|
| `list_pipelines` | Pipelines with their stages (ids). |
| `create_pipeline` | `name` and optional `stages` (names in order; up to 20; default stages if left out), optional `allow_duplicate_deals` (default false). If a pipeline with that name exists (any case) it is returned unchanged with `created: false`. |
| `set_pipeline_duplicate_deals` | `pipeline_id`, `allow`. Off (the default): a contact has at most one open deal in the pipeline; `create_opportunity` is refused naming that deal, and the Create deal step updates it. Existing deals are left as they are. See docs/CONTACTS.md "Duplicate deals". |
| `rename_pipeline` | New `name` for `pipeline_id`. |
| `delete_pipeline` | Only a pipeline with no deals; never the last one. |
| `add_pipeline_stage` | `pipeline_id`, `name`, optional 1-based `position` (past the end = last). A stage with the same name is reused (`created: false`) and moved to `position`. |
| `rename_pipeline_stage` | New `name` for `stage_id` (unique in its pipeline, ignoring case). |
| `reorder_pipeline_stages` | Every stage id of the pipeline, once each, in the new order. |
| `delete_pipeline_stage` | `stage_id`; if it has deals, `move_deals_to_stage_id` (same pipeline) moves them first. A pipeline keeps at least one stage. |
| `list_lost_reasons` | Reasons given for lost deals, most used first (`limit`, default 20). Any Opportunities user, read-only; pass one as `lost_reason` to `update_opportunity`. |
| `get_deal_history` | `opportunity_id`. When the deal was added and each stage / pipeline move and value, owner and status change, oldest first, with `at` and `by` (null: an automation, import or form). Read-only; see docs/CONTACTS.md "Deal history". |
| `update_business_details` | `phone`, `address` (either or both; an empty string clears one). The account's business phone and address for `{{location.phone}}` / `{{location.address}}` (Settings → Account); `get_workspace` returns them. Needs `settings.edit`. |

Every pipeline reply is `{ id, name, allowDuplicateDeals, openDeals, stages: [{ id, name, position }], url }`, where `url` is the
pipeline's board. Stage ids feed `create_opportunity` and the workflow steps `create_opportunity` and
`move_opportunity`.

Example: a CAM funnel's pipeline in one call.

```json
{ "name": "CAM funnel", "stages": ["Lead", "Bought ₹699", "Call booked", "Showed", "Won"] }
```

## Calendars

Admin-only, with the Calendars module (the same as the calendar settings page).

| Tool | What it does |
|---|---|
| `create_calendar` | `name` and any settings below, in one call. If a calendar with that name exists (any case), the settings passed are applied to it (`created: false`). A new calendar's times start every `duration_minutes` unless `slot_interval_minutes` is given; its time zone is the client account's unless `timezone` is given. |
| `update_calendar` | `calendar_id` and only the settings to change. |
| `get_calendar` | Every setting, the team and the messages (anyone with Calendars). |
| `set_calendar_booking_questions`, `set_calendar_date_hours`, `set_calendar_seats` | The single-setting tools, unchanged. |

Settings: `description`, `duration_minutes`, `slot_interval_minutes`, `buffer_minutes` (the gap after each appointment), `buffer_before_minutes` (the gap before; `null` = the same as after), `min_notice_minutes`,
`max_days_ahead`, `timezone` (IANA), `weekly_hours` (`{"mon":[{"start":"10:00","end":"13:00"}, …]}`; a day left out
is closed), `blocked_dates`, `date_hours`, `booking_questions`, `location`, `confirmation_message` (shown after
booking), `redirect_url` (free bookings: an https page visitors go to once booked, e.g. a funnel's thank-you page;
`null` turns it off), `tags`, `blocked_tags`, `meeting_link` (none / google_meet / zoom), `auto_record_meetings` (the notetaker records bookings with a Google Meet link, while the account has it; docs/NOTETAKER.md), `product_id` (paid bookings: an
active one-time product), `seats_per_slot`, `max_per_day` (most bookings a day, 1 to 100; `null` = no limit), `look_busy_percent` (look busy: the share of each day's open times, 0 to 50 %, the booking page hides; 0 = off), `duration_options` (lengths to choose from: up to 4 other lengths in minutes visitors can pick, e.g. `[60, 90]`; `[]` / `null` = only `duration_minutes`; not for group calendars), `host_name` and `host_photo_url` (the person and https photo shown as "Your
host" on the booking page; `null` removes them), `color` (the calendar's colour in the Calendar view, `"#rrggbb"`; `null` = automatic), `event_title` (the title of the event in the host's connected calendar and of the Zoom meeting, with `{{contact.name}}`, `{{contact.first_name}}`, `{{contact.last_name}}`, `{{contact.email}}`, `{{contact.phone}}`, `{{calendar.name}}`; `null` = "calendar name: contact name"), `invite_booker` (the calendar invite to the person who booked; on by default), `extra_invitees` (up to 20 emails that get a copy of every booking in their own calendar, marked free; replaces the list, `[]` = nobody), `status` (active / paused), and:

- `team`: `kind` single (one `host`), round_robin or collective (everyone attends), with `members` given by user
  id or email (the client's team, or someone already on one of its calendars), `priority` 1–3 and their own `weekly_hours`; `distribution`,
  `assign_lead`, `lead_pipeline_id`, `visitors_pick_host` (round robin: visitors choose who they meet, or anyone
  available; left as it is when not passed). Replaces the team.
- `notifications`: `email`, `whatsapp` (off / qr / api with `confirm_template` / `reminder_template`),
  `confirmation`, `reminders` (minutes before, up to 3), subjects and bodies, `allow_cancel`,
  `allow_reschedule`, `manage_cutoff_hours`. Only what's passed changes.

Every reply has `bookingUrl` (`/book/<id>`), `embedCode` (the same iframe as the Share card) and `settingsUrl`.
Use the calendar id in a page's booking section or a funnel's booking step.

Booking menus (docs/CALENDARS.md "Booking menus"): one page listing several calendars.

| Tool | What it does |
|---|---|
| `list_booking_menus` | The account's menus (anyone with Calendars): `id`, `name`, `description`, `calendar_ids` in the order shown, `status`, `url` (`/book/menu/<id>`), `embed_code`. Read-only. |
| `save_booking_menu` | Admins: creates a menu (no `menu_id`) or replaces one's `name`, `description`, `calendar_ids` (up to 20 of the account's own calendars, in order; another account's are refused) and `status` (active / inactive: the link stops working). Returns the menu with its links. |
| `delete_booking_menu` | Admins: deletes a menu (destructive; its link stops working, the calendars stay). |

Blocked time (docs/CALENDARS.md "Blocking off time"): time booking pages leave out.

| Tool | What it does |
|---|---|
| `list_blocked_times` | Blocked time overlapping `from` / `to` (ISO with an offset; default now for 31 days, at most 92), anyone with Calendars: `id`, `calendar_id` and `calendar`, or `user_id` and `person`, `title`, `starts_at`, `ends_at`. Read-only. |
| `block_off_time` | Blocks a calendar (`calendar_id`, admins) or a team member on every calendar of the account they host or are on (`user_id`, default you; everyone else only themselves) from `starts_at` to `ends_at` (ISO with an offset, at most 31 days), with an optional `title`. Returns the block. |
| `delete_blocked_time` | Removes a blocked time by `block_id` (destructive): admins any, everyone else their own. |

## Courses and communities

Admin-only, with the Courses or Community module (the same as the course builder and the community settings).

| Tool | What it does |
|---|---|
| `create_course` | `title` and any of the course settings below, in one call. A course with the same title (any case) is updated instead (`created: false`). |
| `update_course` | `course_id` and only what changes. |
| `duplicate_course` | `course_id`: a draft copy with every module and lesson (docs/DUPLICATE.md), returned like `create_course`. |
| `list_courses`, `get_course` | Unchanged. |
| `enroll_student` | Also emails the student a 7-day sign-in link to the portal unless `send_invite` is false; returns `invite` (status and reason, as for `add_community_member`). |
| `create_community` | `name`, `description`, `cover_image_url` (the banner across the top in the member portal; https, e.g. from `upload_media` or `pick_library_media`; `""` removes it), `icon_url` (a square icon beside the name in the portal, about 280 × 280; `""` removes it), `status`, `channels` (each `name`, `team_only`, `emoji`: one emoji shown instead of `#`, `""` removes it), `course_id`. A community with the same name is updated instead. New ones start with Announcements (team only), General and Wins. |
| `update_community` | `community_id` and only what changes. |
| `list_communities` | Communities and course groups with counts (`members` without the team, `team`: the team's own portal access), banner (`coverImageUrl`) and portal links. |

Course settings: `description`, `cover_image_url` (https, e.g. from `upload_media`), `status` (`published` shows it
in the student portal), `certificate_enabled`, `certificate_signer`, `comments_enabled`, `group: true` (the course
gets its own discussion group; its students join it), and `modules`:

```json
{ "modules": [
  { "title": "Start here", "lessons": [{ "title": "Welcome", "video_url": "https://youtu.be/…", "thumbnail_url": "https://…/welcome.png", "body": "…", "images": ["https://…/roadmap.png"] }] },
  { "title": "The method", "drip_days": 7, "lessons": [{ "title": "Step 1", "attachments": [{ "name": "Workbook", "url": "https://…/workbook.pdf" }],
    "quiz": { "questions": [{ "prompt": "…", "options": ["A", "B"], "correct": [1] }], "pass_percent": 70, "required": true },
    "assignment": { "prompt": "Write your plan for week 1", "required": false, "files": true } }] }
] }
```

Modules and lessons are matched by title: missing ones are added, existing ones updated (only the fields passed),
and nothing is deleted, so the same build can run again. A new course's empty "Module 1" becomes the first
module. `drip_days` opens a module that many days after enrolling; `drip_on: "YYYY-MM-DD"` opens it on a date
instead. `lessons_in_order: true` opens each lesson once the ones before it are complete. `unlock_emails: false` stops the "A new module is open" emails to members when a module opens by drip (on by default; docs/COURSES.md "When a module opens"). `video_completion` (`manual`, `auto`, `required`) sets how lessons with a video are completed (docs/COURSES.md "Completing with the video"). `unlock_level: 2`–`9` lets members open the course themselves, free, at that community level (null turns it off). `complete_at_percent: 50`–`100` completes a video lesson once members have watched that share of it, skipped parts not counted (null turns it off; docs/COURSES.md "Watch time"). Lesson text is plain text (line breaks kept);
`images` are stored with the lesson's attachments and shown as pictures under the text in the portal. `assignment`
adds a task the team reviews (docs/COURSES.md "Assignments"; `files: true` lets students attach up to 3 files); null removes it. `free_preview: true` lets
signed-in contacts without the course watch that lesson (docs/COURSES.md "Free preview"). `thumbnail_url` is the lesson's optional
thumbnail in the portal's lesson list (docs/COURSES.md "Lesson thumbnails"; for a YouTube video,
`https://img.youtube.com/vi/<id>/hqdefault.jpg` is the video's own image); `""` removes it. A module's `thumbnail_url` is
its header image in the portal (docs/COURSES.md "Module images").

Channels are matched by name (missing ones added, `team_only` updated). `course_id` makes the community that
course's group (null unlinks). To sell access, link a product with `set_product_access` (Products below).

Replies carry `adminUrl` and `portalUrl` (`/learn/<account>/c/<course>`, `/learn/<account>/community/<id>`), and
the module and lesson ids.

### Assignment answers

| Tool | What it does |
|---|---|
| `list_assignment_submissions` | `course_id` (optionally `status`: submitted, approved, changes): answers with the lesson, student, answer, attached files (name, size, type; downloaded in the app) and feedback, waiting ones first, and the Assignments tab link. Needs Courses. |
| `review_assignment` | `submission_id`, `decision` (`approved` completes the lesson; `changes` needs `feedback`, which the student sees). Needs "Edit courses". |

### Progress and quiz results

| Tool | What it does |
|---|---|
| `get_course_progress` | `course_id`: students with access, started, finished, average progress (0-1), how many finished each lesson in course order, completion bands (`0%` … `100%`), each lesson's watching (`lessonWatch`: viewers, average % and minutes watched, how many watched 25/50/75/95%), each student's best quiz result per quiz (up to 500), and the Progress tab link. The team's own access isn't counted. Needs Courses. |
| `list_learning_members` | The Members & access table (docs/COURSES.md "Members table"): per person groups, courses, progress %, courses / modules / lessons completed, minutes watched, last active, active days, posts, comments, likes received, level and points, joined and last post. Filters `q`, `group_id`, `course_id`, `role`, `not_started`, `inactive`; `sort` (`lastActive`, `name`, `progress`, `lessons`, `watch`, `activeDays`, `posts`, `level`, `joined`) and `direction`; `limit` up to 500 (default 100). Needs Courses or Community. |
| `get_member_learning` | `contact_id`: one person's courses (module by module, lesson by lesson: completed date, % watched and minutes, best quiz score, assignment status), each course's completion date and certificate, their groups, posts and comments (latest 50 each), level, points and active days (docs/COURSES.md "Member detail"). Needs Courses or Community. |
| `set_member_lesson_progress` | `contact_id`, `lesson_id`, `action` (`complete` or `reset`): marks a lesson complete for them (a required quiz or assignment is skipped) or clears its completion, watch time and video position. Needs "Edit courses and give access"; logged, with a contact note. |
| `reset_member_course` | `contact_id`, `course_id`: clears every lesson's completion, watch time and video position in that course (quiz results and certificates are kept); returns `lessonsCleared`. Needs "Edit courses and give access"; logged, with a contact note. |

### Lesson comments

| Tool | What it does |
|---|---|
| `list_lesson_comments` | `course_id`: the newest 100 comment threads (lesson, author, text, replies), whether comments are on, and the Comments tab link. Needs Courses. |
| `reply_lesson_comment` | `comment_id`, `text` (up to 2,000 characters): replies as the connected person; the student sees it in the portal. Needs "Edit courses". |
| `delete_lesson_comment` | Removes a comment and its replies. Needs "Edit courses" (or it's your own reply). |

### Community posts and events

With the Community module, as the connected person (RLS decides: events need "Moderate the community", pinning is
admin-only). Times are on the account's clock (`YYYY-MM-DDTHH:MM`).

| Tool | What it does |
|---|---|
| `list_community_posts` | `community_id` (optionally `channel_id`, `sort`: new / active / top, `offset` for older pages): up to 100 posts with likes, comments, latest activity, poll results and the author (`authorUserId` for a team post), `hasMore`, the scheduled team posts (with `authorUserId`) and the channels. |
| `create_community_post` | Posts as the team: `channel` (id or name), `title`, `body`, `image_url` (https), `poll_answers` (2–6). With `publish_at` it waits and goes live then. `post_as_user_id` (owners and admins; `list_community_team_members`) writes it, or the scheduled post, as that team member. Members aren't emailed (`email_community_post` does that). |
| `update_community_post` | Edits a post (moderators, account admins, or the team member who wrote it): `title` (`""` removes it), `body`, `image_url` (`""` removes it) or `channel` (id or name, same community). Only what's passed changes; a member's uploaded image that's replaced is removed from storage. Members aren't notified. |
| `delete_scheduled_community_post` | Deletes a scheduled post before it goes out. |
| `reschedule_community_post` | Moves a scheduled post: `scheduled_id`, `publish_at` (YYYY-MM-DDTHH:MM on the account's clock). |
| `post_scheduled_community_post_now` | Posts a scheduled post right away. It keeps its author when the connected person is an owner or admin (and the author is still on the team); otherwise the connected person becomes its author. |
| `email_community_post` | "Email members": emails a live post to members with announcement emails on, as a broadcast (admins; once per post). Returns `recipients`. |
| `remove_community_post_image` | Removes a post's image and keeps the post (moderators); the uploaded file goes too. |
| `add_contacts_to_group` | Adds existing contacts (`contact_ids`, up to 500) to the main community or a group. No email. |
| `give_course_to_contacts` | Gives a course to existing contacts (up to 500; needs Courses). No email; `send_portal_link` sends a sign-in link. |
| `pin_community_post` | Pins or unpins a post. |
| `list_community_events` | Upcoming (default) or past events; a repeating event once, with `repeat`, `repeatsLabel`, `repeatUntil`, `skippedDates` and `nextStartsAt` (past: ended series too). |
| `save_community_event` | Adds an event, or changes one with `event_id` (send every field): `title`, `description`, `starts_at`, `duration_minutes`, `location` (a place or a link), `reminders` (`1d`, `1h`), `repeat` (`daily`, `weekdays`, `weekly`, `biweekly`, `monthly` or `none`; left out keeps it), `repeat_until` (last day) and `skipped_dates` (replaces the list) (docs/COMMUNITY.md "Repeating events"). |
| `delete_community_event` | Deletes it. |
| `list_community_waiting` | Members' posts held for approval and requests to join (with their answers), oldest first. |
| `decide_community_post` | `community_id`, `pending_id`, `decision` (`approve` puts it in the feed as the member's post; `decline` deletes it). A post with a picture is declined in the app, so its picture is removed from Storage too. Admins and moderators. |
| `list_community_members` | Members (newest first, up to 1,000): name, email, status, how they joined, posts; optional `status` and `query`. |
| `list_portal_members` | The portal's Members tab as members see it, team included: counts (members, admins, online), `filter` all / admins / online (`team` works as admins), `query` (name, @handle, headline, place), `sort` recent / newest / name, `limit` / `offset`; each person's full name, role, @handle, photo, headline, bio, links, location, joined, last active, online, level. |
| `get_portal_member` | One person's portal profile page by `contact_id`: their card (headline, bio and links included), the main community and groups they're in, their courses, their 10 latest posts, and post, comment and like counts. |
| `add_community_member` | `email` (and `name`): adds them (a contact is made if needed; a removed member comes back) and, unless `send_invite` is false, emails a 7-day sign-in link to the portal. `invite.status`: sent, blocked (a draft; `invite.reason`), no_access, invalid or failed. |
| `send_portal_link` | `email` and `course_id` or `community_id`: emails a fresh 24-hour sign-in link to the student portal (the portal sign-in form's email). |
| `set_community_member_status` | `member_id`, `status` (`removed` takes away access, posts stay; `active` brings them back). |
| `remove_member` | `contact_id`, `block` (default false). Removes them from every course and community in the account whatever the source, no refund; `block` keeps purchases, automations and join requests from giving access back (docs/COURSES.md "Remove a member"). Destructive. |
| `unblock_member` | `contact_id`. Unblocks; nothing is given back by itself. |
| `list_blocked_members` | Who is blocked (name, email, when, by whom). Read-only. |
| `get_community_post` | A post with its author (`authorUserId` for a team post) and its comments (replies, likes, edits, `authorUserId` for the team's) and how many members follow it. |
| `comment_on_community_post` | Comments as the team, or with `reply_to_comment_id` replies under a comment; `post_as_user_id` (owners and admins) writes it as that team member. The post's author (or the comment's, for a reply) gets the usual reply email if they want it. |
| `delete_community_comment` | Deletes a comment (moderators, or your own). |
| `decide_join_request` | `request_id`, `decision` (`approve` makes them a member; `decline`). Admins and moderators. Approving a request to the main community (from the About page) also emails them a sign-in link. |

### Post as and changing authors

Owners and admins of the account (with the Community module) write team posts, scheduled posts, comments and replies
as anyone on its team, and change who team-written items are by (docs/COMMUNITY.md "Post as and changing authors").
Everyone else posts only as themselves, and members' own posts never change author. The database enforces it. Only
the author changes (text, images, dates, pins, likes, comments and schedules stay); nobody is notified, nothing is
posted again and no points move. Every change is in the account's activity log (`get_activity_log`).

| Tool | What it does |
|---|---|
| `list_community_team_members` | Who posts can be written as: `members` (the account's own team and agency-wide staff: `userId`, `name`, `isMe`), `canPostAs` (whether the connected person may), and `writers` (everyone who has written team posts, comments or scheduled posts here, with `count` and `onTeam`). Read-only. |
| `change_community_post_author` | `kind` (`post`, `comment` for a comment or reply, `scheduled`), `id`, `to_user_id` (on the team). Returns `changed` (false when it was already theirs), `fromUserId`, `toUserId`. |
| `transfer_community_posts` | `from_user_id` (may have left the team), `to_user_id`, optional `community_id` (default: the whole account), `preview` (default true: only counts). Returns `posts`, `replies`, `scheduled`, `moved` and a `summary`; run it again with `preview: false` once the user agrees. |

## Products and checkout links

Admin-only, with the Payments module (the same as the Payments page). One product has one price: a second price
(yearly next to monthly) is a second product, linked with `plan_group` so subscribers can switch.

| Tool | What it does |
|---|---|
| `create_product` | `name`, `price` and any settings below. A product with the same name is updated instead (`created: false`). |
| `update_product` | `product_id` and only what changes. People who already bought keep what they have. |
| `delete_product` | `product_id`: deletes a product nobody has bought (a test product, a mistake). One with paid or refunded orders or a started subscription is refused: archive it with `update_product` `status: "archived"`. One that another product offers as its order bump, upsell or downsell is refused until that's changed. |
| `set_product_access` | `course_id` and/or `community_id` (null removes; left out stays). Applies to new purchases. |
| `list_products`, `list_orders` | Unchanged. |
| `list_transactions` | Payments → Transactions: sales, subscription and instalment payments, refunds and failed payments, newest first, in pages (`page`, `page_size` up to 200). Filters `q`, `from` / `to` (days in the account's time zone), `type`, `status`, `product_id`, `gateway`; `totals` per currency. Read-only. |
| `get_order` | One order with its refunds and credit notes, GST invoice, subscription, upsells / downsells, and its page's `url`. Read-only. |

Settings: `price` (in rupees, e.g. 699; per period for subscriptions, per instalment for instalments),
`currency` (default INR), `billing` (one_time / subscription / instalments), `interval` (week / month / year),
`interval_count`, `instalment_count`, `trial_days`, `end_revokes_access`, `plan_group`, `provider` (default: the
connected gateway, Razorpay first), `tags`, `success_message`, `redirect_url` (e.g. a funnel's thank-you page),
`course_id`, `community_id`, `saas_plan_id` (sells a client plan from `list_client_plans`: a paid checkout creates a
client account on it; only in the agency's own account, by people who manage client plans; null makes it a normal
product), `gst_applicable`, `gst_inclusive`, `hsn_sac`, `sales_role`, `stock_limit` (how many can
be sold in all, e.g. seats; null is unlimited; then the checkout shows Sold out), `show_stock_left` ("Only N left" on the
checkout),
`quantity_max` (one-time products: buyers pick 1 to N, 2-100, on the checkout; `list_orders` rows carry `quantity`),
`status` (archived stops new sales).

To sell on a funnel page itself, add an **Order form** section (`{"type": "checkout", "heading": …, "subheading": …,
"productId": "<id from list_products>"}`) with `update_page` or `update_section`; `list_section_types` describes it.
The visitor pays on the page with the product's own settings (order bump, coupons, GST, upsells).

Replies carry `checkoutUrl` (`/pay/<id>`): use it on pages, buttons, emails and WhatsApp messages. Razorpay
subscription plans are made at the first checkout.

### Order bumps, upsells and downsells

Set on `create_product` / `update_product` (make the offered products first). Only what's passed changes; `null`
removes it. The database checks each offered product is one of the account's, in the same currency and gateway.

- `order_bump`: `{ product_id, headline, description }`, a tick-box on this product's checkout ("Yes, add the
  workbook for ₹199").
- `upsell`: `{ product_id, headline, description }`, offered once this one-time product is paid (one click with
  Stripe, a new checkout with Razorpay). `upsell: null` also removes the downsell.
- `downsell`: `{ product_id, headline, description }`, shown when the buyer says no to the upsell; needs an upsell.

Replies carry `orderBump`, `upsell` and `downsell` (`productId`, `headline`, `description`, or null).

### Payment options

Let buyers choose how to pay on one checkout ("Pay in full" or "3 monthly payments"): each choice is another product of
the account in the same currency (make the instalment or subscription product first). See PAYMENTS.md "Payment options".

| Tool | What it does |
|---|---|
| `set_payment_options` | Admins. `product_id`, `label` (this product's own choice, optional), `options`: up to 3 `{ product_id, label? }` in order. An empty list removes them. Returns what's saved and the choices as buyers see them. |
| `get_payment_options` | `product_id`: what's saved and the choices with their prices and checkout links (`/pay/<choice>?from=<main>` keeps the list). |

### Coupons

With the Payments module; adding and archiving needs the payments permission (`payments.manage`), like the app.

| Tool | What it does |
|---|---|
| `create_coupon` | `code` (3–30 letters, numbers, - or _; stored in capitals), `kind` percent (`value` 1–100) or fixed (`value` in rupees, `currency` default INR), optional `product_ids` (only those products' lines are discounted, so a code for the course takes nothing off the bump; without products, the whole order), `max_redemptions`, `once_per_customer`, `starts_on` (first day) and `expires_on` (last day), in the account's time zone. If the code exists it's returned unchanged (`created: false`). |
| `update_coupon` | `coupon_id`, optional `status` archived (stops working at checkout) or active, and any of `code`, `kind`, `value`, `currency`, `product_ids` (`[]` for all), `max_redemptions`, `once_per_customer`, `starts_on`, `expires_on` (null clears a limit or date). Only what's passed changes; paid orders keep their discount. |
| `list_coupons` | Codes with discount, products, limits, status and paid orders that used them. |

## Payment gateway

Admin-only, with the Payments module.

| Tool | What it does |
|---|---|
| `connect_payment_gateway` | `provider` razorpay (`key_id` rzp_test_… / rzp_live_… and `key_secret`) or stripe (`key_secret` sk_… / rk_…, and `key_id` pk_…, the publishable key, so payments open on the checkout page; on a connected Stripe it can be sent alone), optional `webhook_secret`. Connecting again replaces the keys. |
| `get_payment_gateway_status` | For Razorpay and Stripe: `connected`, `mode` (test / live) and `keyLast4` only. |

The keys go through `connectPaymentAccount`, the same function as the Payments page's Connect: they are checked with
the provider (a rejected key says so), then encrypted and stored. They are write-only: no tool or reply returns
the key id, the secret or the webhook secret, and an unexpected error is logged by its name only (database errors
can carry query values). The audit log records that the payment account changed (column names, never values).

`connect_payment_gateway` also returns the `webhookUrl` to set on the provider's dashboard. One-time payments work
without it; subscriptions and instalments need the webhook secret.

## Page version history

| Tool | What it does |
|---|---|
| `list_page_versions` | `page_id`: the page's earlier versions, newest first (id, kind `save` / `publish` / `restore`, when, who, a short summary). The newest 50 are kept. |
| `get_page_version` | `version_id`: one version with its full content (sections or HTML), to compare with `get_page`. |
| `compare_page_versions` | `page_id`, `from`, `to` (version ids, `draft` (default for `to`) or `live`): what changed between them, like Version history's What changed: `added`, `removed`, `moved` (with `from` / `to`), `changed` (`keys`: settings, per device; `before` / `after`: the words), `page` (title, look, SEO, custom CSS, pop-ups), `same`; HTML pages as a whole (`html` sizes). Returns `historyUrl`, the same comparison in the app. Read-only. |
| `restore_page_version` | `page_id`, `version_id`: copies the version into the draft (the current draft is kept in the history, so it can be undone). Goes live only with `publish_page`. Tracking code isn't changed. |

## Funnels: settings and publishing

Admin-only. Funnels come from `create_funnel_from_template` (see docs/FUNNELS.md; types include `lead_gen`, an opt-in
page with an inline form and a download page, and `blank`, "Start from scratch" with no steps); these finish them
without the app. Steps: `list_funnel_steps`, `add_funnel_step` (`page_id`, or `name` / `page_type` with `start` blank,
layout or copy + `copy_page_id`, or `name` + `url`), `update_funnel_step` (name, path, url, position, or `page_id`
to put another page, such as an HTML page with `data-asr-popup` buttons, on a page step; `keep_address` default
true), `duplicate_funnel_step` and `remove_funnel_step` (`force`).

| Tool | What it does |
|---|---|
| `update_funnel` | `funnel_id`, `name`, `domain_id` (the active site domain its links use, null = automatic; portal domains are refused), `settings` (only what's passed changes: `eventStart`, `timezone`, `room`, `joinLink`, `whatsappGroupLink`, `hostName`, `offerLink`, `price`, `offerProductId`, `calendarId`, `whatsappChannel` …) and `checklist` (`[{ key, done }]`, keys from `get_funnel`). The webinar, custom values and form redirects follow. The automations are only re-pointed (a new calendar or product: their triggers and "before the call" waits; a new `whatsappChannel`: the channel on their WhatsApp steps), and edits stay (docs/FUNNELS.md "Settings and the funnel's automations"). When steps would need an OK first (QR → API, WhatsApp off, steps added or removed), nothing is saved and it answers `needsConfirmation` with `automationChanges`; call again with `confirm_automation_changes: true` once the user agrees. Replies with `automations` (`updated`, `notUpdated`). Tracking is `set_tracking`. |
| `reset_funnel_automations` | `funnel_id`, `confirm: true`: builds the funnel's automations again from its template with the current settings (admins), replacing every edit to them; automations added by hand aren't touched and old versions stay in History. Only when the user asks for it. |
| `duplicate_funnel` | `funnel_id`: a draft copy named "<name> (copy)" with its own pages (drafts at addresses based on the new name), forms (paused), automations (drafts), pipeline and webinar, every id and link swapped, like Duplicate in the app. Returns the copy's id, link and steps. |
| `copy_funnel_to_account` | `funnel_id`, `target_sub_account_id` (another client account of the same agency; admin of both): the same copy as `duplicate_funnel`, made there, keeping the name and page addresses. The offer product, calendar and Meta dataset are cleared and checkout / upsell steps lose their product; `gaps` lists what to set again. Returns the copy's id, account, link and steps. |
| `publish_funnel` | `funnel_id`, `published` (default true): pages published, forms and automations on, webinar open, like Publish in the app. Refused while pages or automation messages still have placeholder text (`[EDIT]` or the templates' `[bracket placeholders]`; the error lists them) unless `allow_placeholders` or a webinar funnel has no future date. `published: false` takes it offline. Returns the live page addresses, and `warning` while the checkout can't take payments (no gateway connected) or a Zoom / Meet webinar has no join link yet. |
| `get_funnel` (payments) | Also returns `paymentWarning`: set while the funnel's checkout can't take payments (no payment gateway connected); null when it's fine. `get_paid_vsl_funnel` has the same as `payment.warning`, and its `settings.bookAfterMinutes` is the one Book-button delay (`player.unlock_minutes` in `update_paid_vsl_funnel` sets the same value). |
| `get_preview_link` | `page_id`, or `funnel_id` + `step` (key such as `watch` / `booking`, name or id), optional `expires_hours` (1–168, default 24). A signed link to the page's saved draft that opens without signing in or paying (drafts, locked steps such as a Paid VSL watch page; section and HTML pages). A checkout step returns its public checkout link. Returns `url`, `expiresAt`, `kind`, `page`. Anyone with the link sees the draft until it expires. docs/FUNNELS.md "Preview links". |

## Page sections

Needs the Funnels module. Pages made of sections are built with `create_page` / `update_section` (see `list_section_types`).

| Tool | What it does |
|---|---|
| `update_section` | Replace a section (`section_id` + `section`), insert one (`section`, optional `position`; or `global_section_id`), or change only a section's settings (`section_id` and any of these): `tone` (its own background: `soft`, `brand`, `dark`, `light`; null = the page's), `hide_on` (`"mobile"` = computers only, `"desktop"` = phones only; null = both) and `events` (the Meta events its buttons fire, keyed by the button's path: `{ "button": "Lead" }` or `{ "button": { "name": "AddToCart", "value": 1999, "currency": "INR" } }`; null removes them; invalid entries are dropped). A replaced section keeps its global link, background, device setting and button events unless they're passed. |
| `copy_section` | `from_page_id`, `section_id` (from `get_page`), `to_page_id` (the same page makes a copy on it) and optional `position` (0 = top; default the end). The copy gets a new id and goes into the target's draft; returns `sectionId`, `type` and the target's `editorUrl`. Refused for website (HTML) pages and pages already at 40 sections (docs/FUNNELS.md "Copying a section to another page"). |

## Manual actions

The "Manual action" automation step's queue (docs/AUTOMATIONS-MCP.md "Manual actions").

| Tool | What it does |
| --- | --- |
| `list_manual_actions` | Calls, WhatsApp messages and emails waiting for the team (`view`: `pending`, `done`, `skipped`; `assignee`: `"me"`, `"unassigned"` or a user id; `contact_id`), with the contact's phone and email, the automation, who it's given to, and who finished it. |
| `finish_manual_action` | Marks up to 200 actions `done` or `skipped` with an optional `note`; their automations carry on at once. |

## Global sections

Needs the Funnels module (docs/FUNNELS.md "Global sections").

| Tool | What it does |
|---|---|
| `list_global_sections` | The account's global sections with `id`, `name`, `type`, `pageCount` (pages whose draft uses it) and the `section`; global sections made from the page builder's own parts (`make_node_global`) come with an `outline` instead and go onto pages with `insert_node` `global_id`. `update_section` with `global_section_id` (and optional `position`) adds one to a page; replacing a section that has a `globalId` changes it on every page using it (drafts now, live pages when published). `update_page` drops the links. A section's `hideOn` (`"mobile"`: computers only, `"desktop"`: phones only) stays with the page, not the global section; its `tone` (background: `soft`, `brand`, `dark`, `light`) goes with the global section. |
| `make_section_global` | `page_id`, `section_id` (a saved section, from `get_page`), `name`: makes it a global section, like **Make global** in the editor; the page's section is linked to it. Returns `globalSectionId`. |
| `rename_global_section` | `global_section_id`, `name`. |
| `delete_global_section` | `global_section_id`: deletes it; every page using it keeps its copy (draft and live) as its own. Returns `pagesKeepingTheirCopy`. |

## Funnel stats

Read-only; needs the Funnels module (the same as a funnel's Stats tab, docs/FUNNELS.md "Stats").

| Tool | What it does |
|---|---|
| `get_funnel_stats` | `funnel_id`, `days` 7, 30 (default) or 90, or `range`, or `from` and `to`. Each step in order with `views`, `uniques`, `optIns` and `optInRate` (null for steps that aren't pages), `sales` and `revenue` (rupees per currency, after refunds; for checkout steps, paid orders of the funnel's product), and the Stats tab's `url`. |
| `list_funnel_sales` | `funnel_id`, `days` 7, 30 (default) or 90, or `range`, or `from` and `to`, `limit` (default 100, up to 500). The funnel's orders, newest first (docs/FUNNELS.md "Sales"): `orderId`, `paidAt`, `status`, `productName`, `offerStep` (upsell / downsell), `amount` and `refunded` (rupees), `currency`, the buyer (`contactId`, `buyerName`, `buyerEmail`), `via` (`product`, `page` or `offer`), `stepName`, and `source`, `campaign`, `ad` from the order's tracking. `totals` (`orders`, `refunds`, `net` per currency after refunds) covers every order in the range; `more` when there are more than `limit`. Needs Payments. |
| `get_form_stats` | `form_id`, `days` 7, 30 (default) or 90, or `range`, or `from` and `to`. People who saw the form (`visitors`, and `views`), `starts`, `submissions`, `conversion` (submissions out of people who saw it), `byDay`, and for multi-step forms `steps` (people who reached each step, with its title); the Analytics page's `url` (docs/FORMS.md "Analytics"). |

## Meta tracking

The Tracking page (Funnels → Tracking) and a funnel's Tracking tab. Reading needs the Funnels module; changes are
admin-only. Head / body code also needs the custom-code permission and runs only on the client's own verified domain; the
Meta Pixel loads on the app's `/p/…` addresses too.

| Tool | What it does |
|---|---|
| `save_meta_dataset` | `pixel_id` (from Events Manager), optional `name`, `conversions_api_token`, `test_event_code` (null clears), `enabled`. The same pixel is updated (`created: false`). |
| `send_meta_test_event` | `dataset_id`: a test PageView with the token and test event code (Events Manager → Test events). Returns `ok`, `events_received` or Meta's error. |
| `get_tracking_health` | Admins: the Tracking health checklist (`checks`: default dataset, published funnels with a dataset, test event code off, token, events reaching Meta), `alerts` (rejected token, sends failing in a row), `funnels_without_dataset`, and per dataset `is_default`, `in_use`, `last_sent_at`, `last_failed_at`, `last_error`, `failures_since_sent`, `token_rejected`. Changes nothing. |
| `check_meta_token` | `dataset_id`: asks Meta for the dataset with its token (no event sent, nothing saved). `ok` with Meta's `dataset_name`, or `token_rejected` and the `error`. |
| `set_default_meta_dataset` | `dataset_id` (null: none): the default dataset for every published page (a funnel with its own keeps it). Changes only the default. |
| `get_tracking` | The site's dataset, head / body code, automatic events and own GA4 Measurement ID (`ga4_measurement_id`, null: the linked GA4 property's); with `funnel_id`, the funnel's too (`uses_site_dataset` when it has none). |
| `get_tracking_coverage` | `days` (1–90, default 14): per day (the account's time zone, newest first) and in total, the contacts added, `from_meta`, and how many carry `campaign`, `adset`, `ad`, `campaign_id`, `adset_id`, `ad_id`, `placement`, `fbc`, `fbp`, `email`, `phone` (docs/FORMS.md "Tracking"). Needs Contacts. |
| `set_tracking` | Site-wide, or one funnel with `funnel_id`: `ga4_measurement_id` (site-wide only; null or "" uses the linked GA4 property's), `meta_dataset_id` (null: none on the site, the site's for a funnel), `head_code`, `body_code`, `auto_events` (`lead`, `schedule`, `purchase`, `subscription`, `registration`, `view_content`, and `names` to send an event under another name). Only what's passed changes. A phone that signs you in with WhatsApp codes changes only in the app. |

The Conversions API token is write-only: it's stored encrypted (like the app's form) and never appears in a reply,
log or error; replies say only `has_token`. `list_meta_datasets` also lists recent events with `match_keys` and, for
sent ones, `match_hints` (event match quality: what's missing and how to add it; docs/FUNNELS.md "Matching the person").

## Google Analytics (GA4)

docs/GOOGLE_ANALYTICS.md. Connecting a Google account needs Google's consent screen, so it's done in the app
(Reporting → Google Analytics, or Agency → Google Analytics); these tools read and link. Tokens are never returned.

| Tool | What it does |
|---|---|
| `get_google_analytics_report` | Reporting: the stored daily GA4 numbers for `range` (`last_7d`, `last_30d`, `last_90d`, ending yesterday) or `since` + `until` (≤ 400 days): totals and the period before (sessions, users, engagement and bounce rate, average engagement time, key events), sessions per day, and the top `top` countries, regions, cities, sources, UTM campaigns, landing pages and devices. |
| `list_ga_properties` | The GA4 properties the account's own Google connection can see (`client`) and, for the agency's GA people, the agency's (`agency`), plus the linked one. |
| `link_ga_property` | `property_id` and `source` (`client` / `agency`): links it (it must be visible to that connection); reads its Measurement ID, whose tag then loads on the account's own domains. |
| `unlink_ga_property` | Unlinks the property (its stored numbers go). |
| `disconnect_client_ga` | Removes the account's own Google connection and its link (revoked at Google). |
| `list_ga_clients` | `agency_id`: every client account with its GA4 property and connection (Agency → Google Analytics section). |
| `disconnect_agency_ga` | `agency_id`: removes the agency's Google connection; properties assigned with it stop updating. |

Linking, unlinking and disconnecting a client account follow `app.can_client_ga`: on a self-managed account its admins,
on a managed one only the agency's owners and roles with "Connect Google Analytics and assign GA4 properties".

## Microsoft Clarity

docs/CLARITY.md. Clarity's Data Export API allows 10 requests a day per project, so the numbers are read once a day and
stored; a refresh works at most once an hour per account and 8 times a day per token. The API token is write-only.

| Tool | What it does |
|---|---|
| `get_clarity_report` | Reporting: the latest daily snapshot (the 24 hours before it was read: sessions, distinct users, pages per session, scroll depth, engagement time, dead / rage clicks, quick backs, excessive scrolling, script errors, error clicks, top pages, devices, browsers, systems, countries, referrers), the one before, `days` of history, and links to Clarity's heatmaps and recordings. |
| `set_clarity_settings` | Admins: `project_id`, optional `api_token` (left out: keeps the saved one) and `enabled` (the script on the account's published pages on its own domains). A new token is tested once. |
| `refresh_clarity` | Reporting: reads the last 24 hours now; `cooldown` or `quota` with `wait_seconds` when it's too soon. |
| `disconnect_clarity` | Admins: removes the project, token and stored numbers (the script stops loading). |

## Domains

Admin-only, with the Pages & websites module (the same as Pages & websites → Domains).

| Tool | What it does |
|---|---|
| `add_domain` | `hostname` (e.g. offers.example.com; a pasted link is fine), optional `home_page_id` or `funnel_id` for the root. `purpose: "portal"` (e.g. learn.example.com) serves the member portal at the domain instead (one per account, no home page; admins with Courses or Community; docs/COURSES.md "Portal domain"). A domain already in this account is returned and checked again (`created: false`). |
| `verify_domain` | `domain_id` or `hostname`: checks now. `status` is `pending` (waiting for DNS), `issuing_ssl` (DNS is verified and the SSL certificate is being issued, usually 1–5 minutes), `active` (DNS and HTTPS both work) or `error`; `ssl` is active once HTTPS works. `statusDetail` (also `detail`) says in plain words what's happening or what to fix, `sslAttempts` counts the certificate tries and `nextRetryAt` is the next automatic one. `force_cert_issue: true` asks for the certificate at once, like **Try again now** (at most once every 45 seconds; sooner, it only looks again and replies `triedMomentsAgo: true`). A root domain also gets `wwwSsl`: `status` (`active`, `issuing_ssl` or `not_pointed`, which is fine) and `detail` of its www. address. |
| `remove_domain` | `domain_id` or `hostname` (admins): disconnects the domain and releases it at the host; its redirects, robots.txt and site settings go with it, and pages stay at their app links. Only when the user clearly asks. |
| `attach_domain` | What opens at the root: `home_page_id` (null clears it) or `funnel_id` (its first page). Other published pages open at `https://<domain>/<slug>`. |
| `list_domains` | Every connected domain with its status, `purpose` (`site` or `portal`) and the records still needed. |
| `list_redirects` | `domain_id` or `hostname` of any connected domain, a community's (`purpose` `portal`) included: its URL redirects (`hiddenByPage` marks one that a published page, or one of the portal's own pages, at the same address overrides), its own robots.txt, what `/robots.txt` serves, and the sitemap link (both null for a portal domain). |
| `add_redirect` | Adds or updates one, on website, funnel and community (portal) domains: `path` (the old address, e.g. `/old-offer` or `/communities/groups/my-group/home`; a pasted link is cut to its address), `target` (a path on the domain, `/` for its home, or a full link), optional `permanent` (true = 301, the default for a new one; false = 302). Saving the same address again changes its target, and its type only if `permanent` is passed. Replies with `hiddenByPage`. |
| `remove_redirect` | `redirect_id` from `list_redirects`. |
| `set_page_seo` | `page_id`, optional `title`, `description`, `image_url` (https share image; null removes it) and `noindex` (hide from search engines and the sitemap). Omitted fields are kept; live once the page is published. |
| `set_page_fonts` | `page_id`, optional `heading_font` and `body_font`: any Google font name (Poppins, DM Sans, Playfair Display…), loaded on the page; null or "" goes back to Modern / Classic. Omitted fields are kept; live once the page is published. Section pages only. |
| `set_funnel_look` | `funnel_id`, optional `primary_color` (#rrggbb), `style` (light/dark), `font` (sans/serif), `heading_font`, `body_font` (Google font names; null or "" clears), and theme tokens: `background`, `surface`, `text_color`, `heading_color`, `muted_color`, `border_color`, `accent_2` (gradient buttons), `button_text` (#rrggbb), `radius`, `button_radius` (0–40 px; 40 = pill); null clears one, `clear_tokens` clears all. Sets them on every section page of the funnel (admins; drafts until `publish_funnel`) and on the funnel's forms and pop-ups unless `apply_to_forms: false`; HTML pages are skipped. With no fields it returns the current look. Replies with `updatedPages`, `skippedHtmlPages`, `updatedForms` and the look. |
| `get_funnel_look` | `funnel_id`: brand colour, light / dark, fonts and theme tokens, with how many section pages, HTML pages and forms share them. |
| `set_site_settings` | `not_found_page_id` (one of the account's pages, shown with status 404 at missing addresses; null = the standard page) and `favicon_url` (https image, e.g. from `upload_media`; null removes it). Omitted fields are kept. |
| `set_robots_txt` | `robots_txt` (empty = the default, allow everything); a `Sitemap:` line is added when the text has none. Returns what `/robots.txt` now serves. |

`dnsRecords` are exactly what to add at the registrar: `type`, `name` (relative to the registrable domain, `@` for
the domain itself), `value`, and `fqdn` (the full name). A subdomain gets a CNAME to `cname.vercel-dns.com`, a root
domain an A record to `76.76.21.21`, plus a TXT record when the host asks for proof of ownership. The domain is
registered with the hosting project for automatic HTTPS, and the jobs tick keeps checking it, so it turns active
on its own once DNS and its certificate are in place (`automaticChecks: false` means the hosting settings are missing).
A root domain's result also has `www`: its www. address, set up along with it as a redirect.

## Email sending and channels

Like **Settings → Email sending** (Conversations in the plan, admins of the account). Emails to contacts
(automations, funnels, booking messages, broadcasts) go out from `sendingFrom`: the account's own verified
domain, else the shared fallback address.

| Tool | What to pass |
| --- | --- |
| `get_email_settings` | The settings, `sendingFrom`, `usingOwnDomain`, `fallbackAddress`, and each sending domain with `status` (pending / verified / failed), `inUse`, `nextStep` and `dnsRecords`. |
| `update_email_settings` | Any of `from_local` (before the @, can be set before the domain verifies), `from_name`, `reply_to`, `physical_address`, `domain_id` (a verified domain; null = the shared address), `provider` (`builtin_ses` / `custom_smtp`). Omitted fields are kept; null or "" clears. |
| `add_email_domain` | `domain` (e.g. email.yourbusiness.in), optional `from_local`. Returns the DNS records: 3 DKIM CNAMEs (required), MAIL FROM MX and SPF TXT on `bounce.<domain>` and DMARC TXT (recommended); an MX record has its `priority` separate from `value`. Idempotent (`created: false`). |
| `verify_email_domain` | `domain_id` or `domain`: asks Amazon SES now and returns `status`, `problem`, the records, `replies` and `sendingFrom` (and checks `reply.<domain>` when replies are on). The app also checks every 10 minutes for 3 days, then daily. On the first verification the account switches to the domain unless it already sends from another verified one. |
| `set_email_domain_replies` | `domain_id` or `domain`, `on`: replies at `reply.<domain>`. On, it adds `reply.<domain>` to Amazon SES receiving and returns `replies` with the records to add (an MX, `priority` 10, to `inbound-smtp.<region>.amazonaws.com` and 3 DKIM CNAMEs, all on `reply.<domain>`); once verified, replies to emails sent from the domain come back to a signed address there and into Conversations. Off: replies use the platform's reply address again. Needs SES receiving on the platform (`SES_INBOUND_DOMAIN`). |
| `remove_email_domain` | `domain_id` or `domain` (only when the user asks): removes it here and in SES; sending falls back to the shared address. |
| `send_test_email` | `to`: one test email with the saved settings; returns the from address used. Only when the user asks. |
| `get_messaging_channels` | Email (built-in or SMTP, from address, domains), WhatsApp API (phone, setup, registration), WhatsApp (QR) numbers, mailbox (IMAP) and chat widget, each with `status` connected / needs_attention / pending / not_connected. No secrets. |
| `update_email_reply_settings` | Any of `enabled` (replies come back into Conversations), `forward_to` (an address that gets a copy of each reply; "" for none), `create_contacts` (replies from unknown senders become contacts). Returns the reply settings (`inbound` in `get_email_settings`). |

### Channels, WhatsApp numbers and templates

Like **Conversations → Channels** and **Conversations → Templates** (Conversations in the plan). Connecting a channel
needs a password, an API token or a phone scan, so it stays in the app; these tools look after what is connected.

| Tool | What to pass |
| --- | --- |
| `disconnect_channel` | `channel`: `email` (own SMTP), `whatsapp` (the API number; for admins it is released from ASR's app first, as in the app), `imap` (the mailbox) or `chat` (the widget). Past messages stay. Ask the user first. |
| `retry_whatsapp_registration` | Admins. Optional `pin` (the number's 6-digit two-step PIN). Registers the API number with Meta again; returns `registered` and Meta's `reason`. |
| `remove_whatsapp_number` | `whatsapp_number_id` (`list_whatsapp_numbers`): the number's owner or an admin. Logs the phone out and removes the number; past messages stay. |
| `set_default_whatsapp_number` | Admins. `whatsapp_number_id`: the number messages and automations send from when none is picked. |
| `set_whatsapp_number_owner` | Admins. `whatsapp_number_id`, `owner_user_id` (`list_account_people`) or null for a shared number. |
| `set_whatsapp_number_create_contacts` | `whatsapp_number_id`, `create_contacts`: the number's owner or an admin. `false` (the default): only messages from existing contacts are saved; `true`: unknown senders become contacts. |
| `list_whatsapp_groups` | `whatsapp_number_id`: the groups that linked number is in, fresh from WhatsApp, with `on` (for this number) and the group's contact. |
| `save_whatsapp_groups` | `whatsapp_number_id`, `groups` (`jid`, `name`): exactly these groups are on; the number's others are turned off. Returns `on` and `off`. |
| `turn_off_whatsapp_group` | `contact_id` of the group: nothing more is sent to it or recorded from it. |
| `update_whatsapp_template` | Admins. `template_id` and any of the `create_whatsapp_template` fields; only those change. `submit` (default true) sends it to Meta again; approved templates can't be edited at Meta. |
| `delete_whatsapp_template` | Admins. `template_id`: deleted at Meta, then here. Automations and broadcasts that send it stop working. |
| `set_whatsapp_business_account` | Admins. `waba_id`: the WhatsApp Business Account the templates live in; the connected token must open it. Returns its name. |
| `create_whatsapp_template_folder` / `update_whatsapp_template_folder` / `delete_whatsapp_template_folder` | Admins. `name`, `parent_id` (null: the top). Update renames and / or moves (with everything in it); delete moves what was in it up a level. Only in the app; nothing changes at Meta. |
| `move_whatsapp_templates` | Admins. `template_ids`, `folder_id` (null: the top level). |
| `duplicate_email_template` / `delete_email_template` | `template_id` (Conversations or Automations). Emails already made from a deleted template keep their own copy. |
| `regenerate_workflow_webhook` | `workflow_id` of an automation with the "Inbound webhook" trigger: a new URL; the old one stops at once. Keep it private. |

### Agency email sending and branded sign-in emails

Agency owners (`agency_id`; changes need the White-label branding and domains permission). See docs/ARCHITECTURE.md
"Branded sign-in emails".

| Tool | What it does |
| --- | --- |
| `get_agency_email_settings` | The agency's sending domains (status, DNS records, `usedByClientAccounts`) and `signInEmails`: `on` (the Send Email Hook is switched on), `whiteLabel` (active app domain, not the platform's agency), `platformAgency`, `appDomain`, `appDomainStatus`, `branded` (white label + verified default domain + SES ready), `look`, `from`, `linkHost`, `sendingDomain`, `note` (why). |
| `add_agency_email_domain` | `domain` (a subdomain like mail.youragency.com). Returns the DNS records. Idempotent (`created: false`). |
| `verify_agency_email_domain` | `domain_id` or `domain`: asks Amazon SES now (and checks `reply.<domain>` when replies are on); returns the domain (with `replies`), `problem`, `replyProblem` and `signInEmails`. |
| `set_agency_default_email_domain` | `domain_id` or `domain` (verified): client accounts without their own domain and sign-in emails use it (`noreply@`). Neither, or `domain_id: null`: back to the platform's. |
| `set_agency_email_domain_replies` | `domain_id` or `domain`, `on`: the same as `set_email_domain_replies` for an agency domain; replies to its client accounts' emails from that domain land in each client account's Conversations. Agency owners. |
| `remove_agency_email_domain` | `domain_id` or `domain` (only when the user asks): removes it here and in SES. |
| `send_test_sign_in_email` | `kind` magiclink / recovery / invite / email (code), optional `to` (default: your own email). A marked sample whose link and code don't work, sent the way real ones are (the agency's name, logo and colour: from its domain when white label, else from the platform's address); returns `via` (ses / resend), `from`, `look` and `ownDomain`. The smoke test for branded sign-in emails. Only when the user asks. |
| `set_platform_agency` | Super admins only: `agency_id`, `on` (default true). Marks the platform's own agency (ASR Media Pro): its sign-in emails always look like ASR Media Pro's, even with its own app domain. Marking one unmarks any other. `list_all_agencies` shows `platformAgency`. |

## Brand kit

| Tool | What it does |
|---|---|
| `get_brand_kit` | Business name (the brand kit's, else the account's name), `brandColor` (the main colour: the kit's first, else the agency's), `colors`, `font` (`sans` / `serif`), `tagline`, `voice` (tone of voice: write like this), `logoUrl`, `logoUrlDark` (the optional dark-mode logo for emails), `emailLogo` (the logo pictures emails show: `lightMode`, `gmailDarkMode`, `appleMailDarkMode`), `privacyUrl` / `termsUrl` (the business's own legal links, shown in its student portal) and the facts from custom values. Read-only; old page-only keys keep it. |
| `set_email_logo` | Sets or removes (`url: null`) the client account's logo on emails (`variant: "light"`, the default) or its dark-mode logo (`variant: "dark"`), from an https image link. Needs the account's settings permission. Returns `logoUrl`, `logoUrlDark` and the settings link. |
| `update_brand_kit` | Optional `colors` (up to 8 `#rrggbb`, main first; replaces the list), `font`, `tagline`, `voice`, `privacy_url`, `terms_url` (full https links; null clears), `business_name` (up to 120 characters, the student portal's name; null: the account's name). Only what's passed changes. Needs permission to change the account's settings. |

See docs/BRAND-KIT.md.

## Media and the Library

`upload_media` adds images and videos (up to 20 GB from a link; base64 for up to about 3 MB) to a client
account's Library and returns their public URLs for pages, emails, lessons, course covers and products.

- One file: `url` or `base64` (a `data:` prefix is fine), optional `name`, `folder` (the category pickers and
  generators use: brand, coach_images, testimonials, case_studies, product_boxes, lms_banners, image_ads, emails,
  social, other), `folder_path` (the Library folder, made if missing) and `funnel_id`.
- Up to 20 files: `files: [{ url | base64, name?, folder? }]`. One bad file doesn't stop the others; each result
  says `ok` with its `id` and `url`, or the `error`.
- Links must be public https addresses. Google Drive share links (Share → Copy link, shared as "Anyone with the
  link") and Dropbox links are turned into direct downloads. Every redirect is checked again, and private or
  internal addresses are refused.
- The type comes from the file's bytes, not its name. Files are named by their content, so the same file added
  again returns the same library item (`existing: true`).

`generate_image` makes a new picture with AI and saves it to the Library as a WebP (docs/AI-BUILDER.md "Images"):

- `prompt` (10 to 2000 characters: subject, setting, style, light, colours), `shape` (`wide` 1600 × 900 for heroes and
  banners, the default; `landscape` 1600 × 1200; `square` 1200 × 1200; `portrait` 1200 × 1600; `tall` 900 × 1600),
  optional `name` (default: the start of the prompt), `folder_path` (made if missing) and `funnel_id`.
- Uses the client account's own AI connection: its OpenAI key, else its xAI (Grok) key (its own, or the agency's
  where included; Claude and OpenRouter keys can't make images, and the tool says so). Billed to whoever owns the key
  and counted as one AI request on the plan. Takes up to a minute.
- Pictures never contain text, logos, or real or recognisable people, so they're for scenes and moods, never the
  business owner, a customer or a testimonial.
- Returns `id`, `url`, `width`, `height`, `provider` and `model`. Needs permission to add files to the Library.

The Library (docs/ONBOARDING-REVAMP.md §4) addresses folders by path from the top tab, e.g.
`05 Strategy and Copy/Landing page copy` (names compare case-insensitively):

| Tool | What it does |
|---|---|
| `list_library` | Without `path`: every folder (with `fixed` for the agency's fixed folders) and the Unfiled count. With `path` (or `Unfiled`): its folders and files. `archived: true`: deleted files. Images show `pageCopies`: the widths of the WebP copies published pages load, `pending` until made (within a minute), or `none`. |
| `pick_library_media` | "Add from Library" for media fields: the account's live images and/or videos with a public address (`kind`: image, video or media), by folder `path` or `search` (every folder), newest first, 60 at a time. Put a file's `url` in a cover, lesson video, VSL or page image / video field. Never private documents. |
| `create_library_folder` | `path`; makes missing parents too. One part = a new top tab. |
| `update_library_folder` | `path`, optional `name`, `move_to` (a path, `""` = top tab), `hidden` (agency people). Fixed folders can't move; only agency people rename or hide them. |
| `delete_library_folder` | `path` of an empty custom folder. |
| `upload_library_file` | `folder_path` (made if missing) and `url` / `base64` / `files`: any file but programs, installers and Office files with macros; up to 20 GB from a link; base64 only for up to about 3 MB in all, as Vercel refuses request bodies over 4.5 MB (docs/R2.md "Imports from a link"). |
| `start_file_upload` | Files the AI app made or has itself, up to 20 GB each: `name` and `size_bytes`, or up to 20 in `files`, and `folder_path` (made if missing) or `contact_id`. Each gets an `upload` value and a ready `command` (one PUT straight to R2), or, over 16 MB, the part size and first part addresses. The AI app's own computer must be allowed to reach `host` (`<account>.r2.cloudflarestorage.com`). |
| `get_file_upload_parts` | More addresses (`part_numbers`, 50 at a time), or, without them, the parts that arrived. |
| `finish_file_upload` | `upload`, or up to 20 in `uploads`: checks each file and adds it (safe to call again; one that's refused doesn't stop the others); `cancel: true` drops them. |
| `browse_google_drive` | The Google Drive the person connected in the Library: `where`, a `folder`, or `search`. ASR's own team only (docs/DRIVE-IMPORT.md). |
| `start_drive_import` | `sources` (Drive links or ids of files and folders) into `folder_path`. Files imported before and unchanged are skipped. Returns the import's id. |
| `get_drive_import` | `import_id`: progress, and what was copied, skipped or failed with why. Without it: the latest imports. |
| `cancel_drive_import` | Stops one; files already copied stay. |
| `get_library_file` | `file_id`: details and a link (documents: a private link for 10 minutes). |
| `get_library_file_public_link` | `file_id`: whether a private document's public link is on, and its `url` (null while off), on the client's own working domain when it has one. |
| `set_library_file_public_link` | `file_id`, `enabled`: turns it on (anyone with the link can open the file without signing in) or off (stops at once), one file at a time. The same link comes back when it's turned on again. Not for images and videos, which are public already. |
| `replace_library_file` | `file_id` and one of `url`, `base64` (with `name`) or `new_file_id`: a newer version of a document, keeping its id, name, folder and public link. The older version goes to Archived. |
| `move_library_files` | `file_ids`, `to_path` (`""` / `Unfiled` = no folder). |
| `rename_library_file` | `file_id`, `name`. |
| `delete_library_file` | `file_id` (archived), `restore: true` brings it back. |
| `get_client_delivery` | `agency_id`: the agency's Library folder template. |
| `start_client_delivery` | `agency_id`, `starter` (`coaching_funnels` or null for blank). |
| `set_library_template` | `agency_id`, `folders: [{ key?, name, files?, funnels?, responses?, children: [{ key?, name, files? }] }]`. Keep a folder's `key` when renaming it. |
| `apply_library_template` | `agency_id`: adds missing template folders to existing accounts (never removes or renames). |

Access is the Library's: `app.library_can` (the media library's modules, the Media permission, or Client
onboarding). MCP requests have no Supabase session, so after that check files are stored with the server key (a
CLAUDE.md exception) and the library row is added as the person (RLS, audit). If the row is refused, the file is
removed again. Document links are signed with the server key only after the person's own read of the row passed RLS.

## Help center

The help articles the app shows under Help (docs/SUPPORT.md). Anyone signed in searches and reads published client-account
and agency articles; ASR support staff also see drafts and super admin articles, and are the only ones who can write.

| Tool | What it does |
|---|---|
| `search_help_articles` | `query` (optional; without it, every article in help-center order), `audience` (`account`, `agency`, `admin`), `limit`. Returns `slug`, `title`, `summary`, `audience`, `area`, `published` and a `snippet`. |
| `get_help_article` | One article by `slug`, with its Markdown `content`. |
| `create_help_article` | Staff: `slug`, `title`, `content` (Markdown), optional `summary`, `audience`, `area`, `position`, `published` (default a draft). |
| `update_help_article` | Staff: by `slug`; any of the fields above, `new_slug` to change its address. |
| `delete_help_article` | Staff: deletes it for everyone (a built-in one returns at the next sync). |
| `sync_help_articles` | Staff: brings in the built-in articles: `added`, `updated` (nobody had edited them), `unchanged`, `edited` (changed by staff, left alone). |

## Support tickets

Support tickets (docs/SUPPORT.md "Who answers what"). An agency's team writes to ASR's support team; a client account's own people write to their agency. Customers raise and answer their tickets; whoever answers the ticket's desk (ASR's staff, or the agency's team on its client tickets) uses the "Staff" tools below. `ticket` is the number (`1042` or `#1042`) or id. Every check is
in the database, as in the app.

| Tool | What it does |
|---|---|
| `create_support_ticket` | `sub_account_id` (a client account) or `agency_id`, `subject`, `message`, `urgent`. Returns `id`, `number`. They reply in the app and by email. |
| `ask_support` | Ask the help assistant (`question`; a new chat needs `sub_account_id` or `agency_id`, the next questions `conversation_id`). Answers from the help articles: `answer`, `articles`, `confident`, `suggest_human`. Once a person has the chat it returns its `status` only (they answer in the app and by email). |
| `request_human_support` | Hand a chat (`conversation_id`) to a person (ASR's support team, or the agency for its client accounts); `as_ticket` turns it into a ticket. |
| `list_support_tickets` | Tickets you can see, and chats handed to a person (`sub_account_id`, `agency_id`, `status`: `open`, `pending` = support replied, `solved`, `active`). |
| `get_support_ticket` | One ticket and its messages (staff also see notes); marks it read. |
| `reply_support_ticket` | Customers: a reply, which re-opens it. Staff: a reply emailed to the customer, then `status` (default `pending`). |
| `solve_support_ticket` | Customers: mark your ticket solved (a reply re-opens it). |
| `list_support_inbox` | Staff: agencies' tickets and chats with ASR (`status`, default `open`; `assigned`: `me`, `none` or a user id; `query`), with counts. With `agency_id`: that agency's client tickets, for its team; `management` (`managed` or `self`) keeps only clients the agency manages, or only self-managed ones (`clientSelfManaged: true`). |
| `add_support_note` | Staff: a note the customer never sees, never emailed. |
| `set_support_status` | Staff: `status` and / or `priority`. |
| `assign_support_ticket` | Staff: `to` = `me`, `none` or a user id (a support staff member, or on a client ticket someone on the agency's team). |
| `list_support_staff` | Staff: the support team. |
| `set_support_staff` | Platform owner: add someone by `email` (`role` support or admin), or `remove_user_id`. |
| `list_super_admins` | Super admins: the super admins (`platform_admins` role owner) and open invitations. |
| `add_super_admin` | Super admins: add someone by `email` and `phone` (both required); with no team account yet, an emailed invitation (7 days) whose link comes back too. |
| `resend_super_admin_invite` | Super admins: email an open invitation again with a new link (`invite_id`). |
| `cancel_super_admin_invite` | Super admins: cancel an open invitation (`invite_id`). |
| `remove_super_admin` | Super admins: remove one (`user_id`); the platform always keeps at least one. |
| `ask_asr_about_client_ticket` | The agency's team, on a client's ticket (`ticket`): `question` opens a new ticket on ASR's desk about that client account, quoting the client's ticket. The client doesn't see it. |
| `mark_support_notifications_read` | Staff: mark your support notifications read. |

## Goals

Reading needs Reporting; changes are admin-only (the same as the Goals card on the Reporting page, docs/GOALS.md).

| Tool | What it does |
|---|---|
| `list_goals` | Goals with their progress this period (`include_archived` for archived ones too). |
| `create_goal` | `name`, `metric`, `target` and optional `period`, dates, currency and one filter. A goal with the same name (any case) is updated instead (`created: false`). |
| `update_goal` | `goal_id` and only what changes; `status: "archived"` hides it. |
| `delete_goal` | Deletes it for good. |

Metrics: `new_contacts`, `form_submissions` (`form_id`), `appointments_booked` / `appointments_completed`
(`calendar_id`), `orders_paid` / `revenue` (`product_id`), `deals_won` / `deal_value_won` (`pipeline_id`),
`webinar_registrations` (`webinar_id`). Money targets are in rupees (the currency's main unit). `period` is
`week`, `month` (default), `quarter`, `year` (the current one, repeating) or `custom` with `starts_on` and
`ends_on`. Each reply has the goal with `progress` (`value`, `percent`, `from`, `to`, `state`: done, on_track,
behind, not_started or ended) and `url` (Reporting).

Goals inside automations (the workflow `goal` step and exit goals) and A/B test goals are separate: they're set
with `create_workflow` / `update_workflow` and the A/B test tools.

## Lead scoring rules

"When a contact does X, add or take away N points" (docs/CONTACTS.md "Scoring rules"). Each rule is an automation in
the **Lead scoring** folder; these tools only change rules, never other automations (use `update_workflow` for those).
Changing rules needs an admin with Automations, the same as the rules page.

| Tool | What it does |
|---|---|
| `list_lead_scoring_rules` | The rules (`id`, `name`, `event`, `ref`, `points`, `on`), automations in the folder that were edited into something else (`other`), the `events` and the page `url`. |
| `save_lead_scoring_rule` | `event`, `points` (-1000 to 1000, not 0), optional `ref` (the form / calendar / product / page / trigger link / webinar / course id, or the tag for `tag_added`; empty = any) and `ref_label` (its name, for the rule's name). With `rule_id` it changes that rule. Turned on straight away. |
| `set_lead_scoring_rule_status` | `rule_id`, `on`. Points already given stay. |
| `delete_lead_scoring_rule` | Deletes the rule; points already given stay. |

## Custom field groups

Who can change custom fields (`settings.edit`, enforced by RLS) manages groups; `list_custom_fields` shows fields by
group.

| Tool | What it does |
|---|---|
| `create_custom_field` `group` | Puts the new field under that group (by name; made if missing). |
| `save_custom_field_group` | Adds a group (`name`), renames one (`group_id` + `name`; not the system groups) and / or moves it (`move` up / down). `object` contact (default) or opportunity. |
| `delete_custom_field_group` | Deletes a group; its fields move to Ungrouped with their values. |
| `move_custom_fields` | `field_keys` into `group_id` (null: Ungrouped). |

## Contact activity

| Tool | What it does |
|---|---|
| `get_contact_activity` | `contact_id`, optional `kinds` (message, call, note, task, appointment, deal, payment, form, automation), `limit` (1-200, default 50) and `before` (an item's `at`, for older items): the contact's timeline, newest first, each item with `id`, `title`, `detail`, `by`, `pinned` (notes) and its app `url` (form submissions also `form_id`, `disqualified` and `answers`: every question's `label` and `value` as submitted, drawn signatures as "Signed (drawn signature)", `files` by name), plus `has_more` and `counts` per kind (the contact page's filter chips). Each kind follows its module and RLS (docs/CONTACTS.md "Activity"). |

## Smart lists, tags, trigger links and the chat widget

Same checks as their pages: smart lists need Contacts (saving and deleting need "Edit contacts", enforced by RLS),
renaming and deleting tags is admin-only;
trigger links need Automations (creating and deleting are admin-only); the chat widget needs Conversations (changing
it is admin-only).

| Tool | What it does |
|---|---|
| `list_smart_lists` | The saved contact filters, in order, with their `filter`, how many contacts match now (`count`) and a `url` that opens the list. |
| `save_smart_list` | A new list (`name` and `filter`), or with `smart_list_id` a new name and / or filter (the filter replaces the old one). `filter` takes `query`, `tags_all` / `tags_any` / `tags_none`, `source`, `created_from` / `created_to` (YYYY-MM-DD) or `created_within_days`, `has` / `missing` (email, phone), `emailable`, `dnd`, `owner` ("none" or a user id), `field_conditions` (as in `search_contacts`), `deal` and `stages` (lifecycle stages: lead, prospect, customer, past_customer). Up to 50 per account. `move` (up / down, with `smart_list_id`) changes its place in the list. |
| `delete_smart_list` | Deletes the saved filter; the contacts stay. |
| `create_tag` | `name` (needs "Edit contacts"): adds a tag to the account's tag list before any contact has it, so it can be picked in automations, forms and smart lists. An existing tag (any case) is returned as it is with `created: false`. |
| `update_tag` | `tag`, `name` (admins): the same as `rename_tag`. |
| `get_tag_uses` | What uses a tag besides contacts (automations, smart lists, unsent broadcasts, forms, calendars, products, webinars). |
| `rename_tag` | `from`, `to` (admins): renames it on contacts and everywhere it's used; into an existing tag merges them. Returns `contacts` and `uses` changed. |
| `delete_tag` | Takes it off every contact and out of the tag list (admins); other uses stay. |
| `find_duplicate_contacts` | Groups of possible duplicates (same phone, last 10 digits; then same full name), up to 100. |
| `merge_contacts` | `keep_id` and up to 10 `merge_ids`: everything moves to the kept contact and the others are deleted (needs "Edit contacts" and "Delete contacts"; can't be undone). |
| `search_contacts` | Also takes `smart_list_id`: the list's filters, narrowed by any other filters given, and `stages` (lifecycle stages: lead, prospect, customer, past_customer; set automatically from payments and deals, docs/CONTACTS.md "Lifecycle stage"). Each contact comes with `lifecycleStage`. |
| `get_contact` | Also returns `lifecycle`: the stage and why (`basis`: payment, invoice, deal_won or deal_open, with `basisAt`; `amount` in paise, `currency` and `label` only with the Payments / Opportunities module). |
| `get_contact` (touches) | `touches.first` / `touches.latest`: `channel`, `source`, `medium`, `campaign`, `adset`, `adName` (`ad`: the ad name, else the ad set), `campaignId` (`utm_campaign_id`, else `utm_id`), `adsetId`, `adId`, `placement`, `page`, `referrer` and `at`; null fields were not tracked. |
| `list_trigger_links` | Links with `mergeTag` (e.g. `{{trigger_link.webinar}}`), destination, `clicks` and `people`. |
| `create_trigger_link` | `name`, `destination_url` (https) and optional `slug`; returns the `mergeTag` to put in emails and WhatsApp messages. Links can't be edited. |
| `delete_trigger_link` | Deletes it; links already sent stop working. |
| `get_chat_widget` | The widget's settings and `embedCode` (paste before `</body>`), or `widget: null` if it isn't set up. |
| `update_chat_widget` | Sets it up or changes it; only what's passed changes: `enabled`, `title`, `greeting`, `color` (#rrggbb), `ask_phone`, `hours` (`on`, `days`, `from`, `to` in the account's time zone), `away_message`, `position` (left / right). Returns the `embedCode`. |

## Social planner

Needs the Social planner module. Every change runs as the connected person, so the planner's rules apply (RLS and
`app.social_post_rules`; approval when the account requires it). Accounts are connected in the app, and posts go out
from the planner's publisher at their time (`retry_social_post` sends a failed one again at once).

| Tool | What it does |
|---|---|
| `list_social_accounts` | Connected Facebook Pages and Instagram accounts (`id`, `platform`, `name`, `followers`, `status`) and `requireApproval`. |
| `list_social_posts` | Posts between `from` and `to` (default: the last 7 days to 30 days ahead; at most 120 days), plus drafts without a date (`include_undated`, default true), optionally one `status`. Each has its accounts' status, link and insights. |
| `create_social_post` | `body`, `media_ids` (media library ids from `upload_media`; several images make a carousel), `format` post / reel, `first_comment`, `account_ids`, `account_texts` (account id → its own text), `scheduled_at` (ISO with offset) and `action`: `draft`, `approval` or `schedule`. Checked against Meta's limits first. |
| `update_social_post` | `post_id` and only what changes; `action` sets its new status. A failed post scheduled again retries the accounts that failed. |
| `review_social_post` | `approve` (scheduled for its time, or now) or `reject` with a `note` (back to a draft). |
| `delete_social_post` | Removes it from the planner; anything published stays on Facebook / Instagram. |
| `reschedule_social_post` | `post_id` and a new `scheduled_at`; status and approval stay (the calendar's drag and drop). |
| `retry_social_post` | A failed or partly failed post: its failed accounts are queued and published at once. |
| `refresh_social_insights` | Reads a published post's numbers now (at most every 2 minutes) and returns the post. |
| `import_social_posts` | Bulk upload: `rows` (`date`, `time` in the account's time zone, `text`, `first_comment`, `media` as Library names or links), `account_ids` and `action`. Up to 100; problem rows come back by row number and the rest are added. |
| `remove_social_account` | Disconnects a Page or Instagram account; posts queued only for it go. |
| `update_social_settings` | `require_approval`: posts must be approved before they're scheduled. |
| `turn_on_social_comments` | Comments and messages into Conversations for the accounts' Pages (`account_ids`, empty = all). Needs `social.manage`. |
| `list_social_feeds` | The RSS feeds (address, accounts, action, daily time, text, on / off, last check, error, posts made); with `feed_id`, that feed's latest items and what became of them. |
| `save_social_feed` | Adds a feed (`url`) or changes one (`feed_id`; only what you pass changes): `name`, `account_ids`, `action` (draft, approval, schedule; Instagram only gets drafts), `post_at` (HH:MM, one a day), `template` (`{{title}}`, `{{link}}`, `{{summary}}`), `active`. The address is read first. |
| `set_social_feed_status` | `active` (on / off) and / or `check_now` (read within a minute). |
| `delete_social_feed` | Removes the feed; posts it made stay. |
| `list_facebook_lead_forms` | Facebook lead forms that sent leads to this account (`id`, `name`, Page `accountId`) and `enabled` (whether `SOCIAL_META_LEADS` is on). Needs Contacts. |
| `list_facebook_leads` | Leads from Facebook Lead Ads, newest first (`form_id`, `contact_id`, `limit` up to 200): contact, form, ad, campaign, Page, every answer and time. Needs Contacts. |

## Email signature and agency menu links

Both run as the connected person: the signature is their own profile row; menu links need an agency owner
(`white_label.manage`; others are refused by RLS).

| Tool | What it does |
|---|---|
| `get_email_signature` | The person's email signature (null when none) and the page link. |
| `set_email_signature` | `signature` (plain text, up to 1,000 characters; empty removes it). Used under inbox emails only (docs/CONVERSATIONS.md "Email signature"). |
| `list_menu_links` | `agency_id`, or any of the agency's client accounts' `sub_account_id` (the four menu link tools take either): the custom menu links in client accounts' sidebars, in order (label, url, `openIn`, `subAccountIds`; null = all accounts). |
| `save_menu_link` | Adds a link (up to 20) or changes one with `link_id` (send every field): `label`, `url` (https; `{{account.id}}`, `{{account.name}}`), `open_in` (`new_tab`, `embed`), `sub_account_ids` (leave out for all). |
| `move_menu_link` | `direction` up or down. |
| `delete_menu_link` | Removes it from every client account. |

## Website audits (agency Prospecting)

For agency members (docs/PROSPECTING.md). Audits are saved for the agency team.

| Tool | What it does |
|---|---|
| `run_website_audit` | `agency_id`, `business_name`, `url`: reads the public home page, robots.txt and sitemap.xml and scores 25 checks in four areas. Returns `score`, `scores` per area, `failed` checks with `fix`, `passed` and the shareable `reportUrl`. |
| `list_website_audits` | The agency's audits, newest first. |
| `get_website_audit` | One audit in full. |

## Attribution

Read-only; needs Reporting (the same as the Attribution page, docs/REPORTING.md).

| Tool | What it does |
|---|---|
| `get_attribution_report` | New leads, paid sales, revenue and won deals by where contacts came from. `days` 7, 30 (default) or 90, or `range`, or `from` and `to`, `model` `first` (default) or `last`, `group_by` `source` (default), `source_medium`, `campaign` or `ad`. Returns `rows`, `totals`, `outcomes` (deals won, lost and abandoned, lost reasons) and `url`. Money is in rupees. |

## Appointment report

Read-only; needs Reporting, and counts only what the person can see in Calendars (docs/REPORTING.md "Appointments").

| Tool | What it does |
|---|---|
| `get_appointment_report` | Appointments by what happened to them: `upcoming`, `unmarked` (the time passed but nobody marked showed or no-show), `showed`, `noShow`, `cancelled`, with `showRate` (showed ÷ showed + no-show) and `cancelRate`. `days` 7, 30 (default) or 90, or `range`, or `from` and `to`, `date` `scheduled` (default: appointments whose time is in the range, up to today) or `booked` (made in the range), `group_by` `calendar` (default), `user` or `source`. Returns `rows`, `totals` and `url`. |

## Pipeline report

Read-only; needs Reporting, and counts only the deals the person can see (docs/REPORTING.md "Pipeline").

| Tool | What it does |
|---|---|
| `get_pipeline_report` | One pipeline (`pipeline_id`, default the first; `pipelines` lists them all) over `days` 7, 30 (default) or 90, or `range`, or `from` and `to`: per stage `reached` / `reachedValue`, `movedOn`, `conversion` (moved on ÷ reached), `avgDays` and the open deals now (`openDeals`, `openValue`, rupees), plus `won`, and the report `url`. |

## Broadcasts

The Broadcasts pages' steps (docs/CONVERSATIONS.md "Broadcasts"), with the same checks: the Conversations module, and
admins for creating, sending, cancelling and deleting (RLS). Code: `apps/web/src/lib/mcp/tools-broadcasts.ts`.

| Tool | What it does |
|---|---|
| `get_broadcast` | One broadcast: name, channel, status, subject and message (or WhatsApp `template`), `audience`, `abTest` with each version's `results`, schedule, counts and up to 50 `failed` recipients; `designed` when it uses an email design; for email `stats` (`sent`, `delivered`, `opened`, `clicked`, `bounced`, `unsubscribed`). Per-email opens and clicks: `get_email_events` with `broadcast_id`. |
| `create_broadcast` | A draft: `name`, and optionally `channel` (`email`, `whatsapp`), `subject`, `body` (plain text, merge fields), `email_template_id` (a saved design and its subject), `template` (WhatsApp: `name`, `language`, `params`, `header`, `url_buttons`), `audience` (`tags`, `exclude_tags`, and one of `smart_list_id` or `contact_ids`) and `ab_test` (`subject`, `body`, `test_percent` 10–50 or 100, `winner_by` opens / clicks, `wait_hours`). Returns `id`, `audience` (how many it would go to now) and `url`. Nothing is sent. |
| `update_broadcast` | The same fields on a draft (or scheduled one not started); only what's passed changes (`audience` and `ab_test` are replaced whole; `body` alone goes back to plain text; `email_template_id: null` drops the design). |
| `send_broadcast_test` | `to`: up to 3 addresses; merge fields filled from the first matching contact. |
| `send_broadcast` | Now, or at `scheduled_at` (ISO, in the future). Returns `recipients`. Ask the user first. |
| `cancel_broadcast` | Stops a scheduled or sending broadcast; what's sent stays sent. |
| `resend_broadcast` | A new draft for those who didn't open (`who: not_opened`) or click (`not_clicked`) a sent email broadcast. |
| `duplicate_broadcast` | A draft copy. |
| `delete_broadcast` | Deletes it; sent messages stay in the conversations. |

## Conversation and email reports

Read-only; needs Reporting, and counts only what the person can see in Conversations (docs/REPORTING.md "Conversations" and "Emails").

| Tool | What it does |
|---|---|
| `get_conversation_report` | Messages `received` and `sent`, `conversations`, `waiting` (the contact's messages that waited for a reply), `answered` and `medianReplySeconds` (to the first reply). `days` 7, 30 (default) or 90, or `range`, or `from` and `to`; `group_by` `channel` (default) or `sender` (team member, AI replies, automations, broadcasts). Returns `rows`, `totals` and `url`. |
| `get_email_report` | Emails `sent` (bounces included), `delivered`, `opened`, `clicked`, `bounced`, `failed` (never left) and `unsubscribed` (put down to the last email before it). `days` 7, 30 (default) or 90, or `range`, or `from` and `to`; `group_by` `source` (default: team inbox, AI replies, own mailbox, automations, broadcasts and other), `email` (subject, with the automation in `detail`) or `day`. Returns `rows`, `totals`, `byDay` (sent per day) and `url`. |
| `get_email_events` | Each email, newest first (docs/REPORTING.md "Email events"): `to`, `contactId`, `contactName`, `subject`, `sentAt`, `status`, `delivered`, `openedAt`, `clickedAt`, `bounced` (with `bounceReason`), `failed` (with `error`), `workflowId`, `broadcastId`. Filters: `contact_id`, `broadcast_id`, `workflow_id`, `event` (`any`, `delivered`, `opened`, `clicked`, `bounced`, `failed`), `days` 1–365 (default 30), `limit` up to 500 (default 100). `totals` count every email that matches. Needs Conversations. |

## Webinars: settings, questions, host console and the YouTube live link

The webinar editor and host console. Needs the Webinars module. Webinar ids come from `list_webinars`; registrations,
analytics and watch time are `list_webinar_registrations` and `get_webinar_analytics`.

| Tool | What it does |
|---|---|
| `get_webinar` | `webinar_id`: every setting (kind, status, video / stream and Zoom/Meet links, time zone, live start or evergreen schedule, room, `moments`, reminder emails, replay, tags, pitch time) and its links: editor, registration page `/w/<id>`, tracked join link. |
| `create_webinar` | `title`, plus any `update_webinar` setting: a draft, evergreen at 11:00 and 19:00 unless set otherwise. |
| `update_webinar` | `webinar_id` and only what changes: `title`, `description`, `kind` (`live` / `evergreen`), `status` (`published` opens registration), `video_url`, `join_url`, `duration_minutes`, `timezone`, `starts_at` (live; `"2026-12-10T19:00"` in the webinar's time zone), `daily_times`, `schedule` (`weekdays`, `specificDates`, `blackoutDates`, `justInTime`, `instantWatch`, `sessionsShown`; merged), `room` (`hostName`, `hostTitle`, `chat`, `attendees`, `reactions`, `lateJoinMinutes`; merged), `moments` (scripted chat, offers, polls, handouts, announcements; replaces the list), `reminders` (by kind; merged), `password` (`null` removes it), `replay_hours`, `tags`, `pitch_at_seconds`. The editor's checks apply. |
| `delete_webinar` | `webinar_id`: deletes it with its registrations, questions and chat. Contacts stay. |
| `copy_webinar_as_evergreen` | `webinar_id` of a live webinar whose session has ended: a draft evergreen copy that replays the live chat, offers, polls and handouts at the times they were shown. |
| `list_webinar_questions` | `webinar_id`: attendees' questions, newest first, with answers and whether hidden. |
| `answer_webinar_question` | `question_id`, `answer` (the attendee sees it in the room; `""` removes it) and/or `hidden`. |
| `get_webinar_live` | `webinar_id` of a live webinar: the host console (status, minutes in, what's showing, chat mode, viewers, registered, moments, poll votes, the latest chat messages, attendees online). |
| `webinar_host_action` | `webinar_id`, `op`: `start`, `end`, `offer` / `poll` (`id`, `null` hides), `handout` (`id`), `announce` (`text`), `chat` (`mode`), `mute` (`registration_id`, `muted`), `say` (`body`, `reply_to`, `private`), `flag` (`id`, `field`, `value`). Start and end also switch the YouTube broadcast made here (a `warning` when YouTube refuses). |
| `get_webinar_live_link` | `webinar_id`: a live webinar's YouTube live link (pasted; the app never connects to YouTube), its video id and short watch link, or null when not set. |
| `set_webinar_live_link` | Admins, `webinar_id`, `live_link` (`""` removes it): the stream's link from YouTube Studio (Create → Go live → Webcam, then Share). Takes `youtube.com/watch?v=…`, `youtube.com/live/…` or `youtu.be/…`; a channel page is refused. Live webinars only; the watch page plays it. |
| `disconnect_youtube` | Removes a YouTube sign-in saved by the old "Connect YouTube" (no longer used): deletes and revokes it, and clears every webinar's stored broadcast. |

## Payments: refunds, subscriptions, tax invoices, gateways

The rest of the Payments page. Needs the Payments module; the database checks the refund / manage-payments permissions, and gateway calls use the client's own keys as the app's trusted server step, after the person's request is recorded. Ids are checked to belong to the account. Amounts are in rupees (or the currency's main unit).

| Tool | What it does |
|---|---|
| `list_subscriptions` | Subscriptions and instalment plans, newest first (`contact_id` optional): status (pending, active, past_due, cancelled, completed), price, payments made, period end and whether it ends then, and `accessPaused` (a payment failed, so its course and community are paused until it's paid). |
| `list_payment_failures` | Failed instalments and renewals, newest first (`contact_id`, `subscription_id`, `open_only` optional): product, amount, reason, when it failed, when the pay link was emailed, and `status` `unpaid` or `paid_later`. |
| `send_payment_retry_link` | `failure_id` or `subscription_id`: emails the buyer the "Pay now" link again from the account's email (within a minute; needs permission to manage payments). Returns the link. Only when the user asks. |
| `list_refunds` | Refunds of the account or one `order_id`: amount, reason, status, error, whether access was taken away. |
| `list_tax_invoices` | GST tax invoices and credit notes (number, date, total) with links to open them in the app. |
| `refund_order` | `order_id`, `amount` (leave out: everything not refunded yet), `reason`, `revoke_access`. Sent to the gateway at once; a gateway error is the tool's error. Only when the user clearly asks. |
| `cancel_subscription` | `subscription_id`, `when` `period_end` (default) or `now`, at the gateway. |
| `pause_subscription` | `subscription_id`, `paused` (true pauses, false resumes), at the gateway, like Pause / Resume on the Payments page: no charges while paused. |
| `get_revenue_report` | Payments → Revenue: gross, net after refunds, GST, one-time vs recurring, orders, refunds, average order, the change from the previous period, by month, by product and by sales role, and subscriptions (active, MRR, expected charges). `range` (`7d`, `30d` (default), `90d`, `this_month`, `last_month`, `12m`, `this_fy`, `last_fy`) or `from` + `to` (YYYY-MM-DD, India time). Money here is in paise (the smallest unit), as `amountsIn` says. |
| `change_subscription_plan` | `subscription_id`, `product_id` (a plan in the same plan group): dearer plans start now (the gateway charges the difference), cheaper ones at the next renewal. |
| `issue_order_invoice` | `order_id`: the GST tax invoice for a paid order without one (needs the business profile's GSTIN, legal name and address, and GST on the product). Returns its link. |
| `issue_credit_note` | `refund_id`: the GST credit note for a refund that went through once the order had its invoice. Returns its link. |
| `duplicate_product` | `product_id`: a copy with its own checkout link; change it with `update_product`. |
| `disconnect_payment_gateway` | `provider` (e.g. `razorpay`): deletes the saved keys, so its checkouts, refunds and subscription changes stop until it's connected again. |
| `delete_meta_dataset` | `dataset_id` (admins): removes a Meta dataset; the site falls back to none and funnels using it stop loading the Pixel. Switching one on or off is `save_meta_dataset` `enabled`. |
## Pages and funnels: details, copies, code, deleting and split tests

The rest of what the page and funnel editors do. Needs the Funnels module; deleting a funnel is admin-only. Page ids come from `list_pages`, funnel ids from `list_funnels`.

| Tool | What it does |
|---|---|
| `update_page_details` | `page_id`, `title` and/or `slug` (lowercase letters, numbers and dashes), like Page details in the editor; a live page moves at once. A funnel step's address is refused here: use `update_funnel_step`, which keeps the old address working (308). |
| `duplicate_page` | `page_id`: a draft copy, "<title> (copy)" at "<address>-copy", with its sections or HTML, SEO and popup form; its tracking code only for people with the custom code permission. Returns the copy's id and links. |
| `set_page_popup` | A section page's pop-up form (buttons linking to `#popup`): `form_id`, or `new_form: true` to create the usual opt-in form (name, email, phone) like "Add a pop-up form" in the editor; the header (`heading`, `image_url`, `kicker`, `price`, `offer`, `subheading`; null clears one, left out keeps it) and `auto_open` / `auto_delay_seconds` / `auto_scroll_percent` / `auto_repeat`. `form_id: null` removes the pop-up. Not for HTML pages (they use `data-asr-popup`). |
| `delete_page` | `page_id`: deletes it for good. When it was a funnel step, `note` says which step is left without a page (attach another with `add_funnel_step` or remove the step). |
| `set_page_code` | `page_id`, `head_code` and/or `body_code` (only what's passed changes, `""` removes it): the page's own code after the site's and funnel's. Needs "Custom code on pages (head/body scripts)". Live after `publish_page`. |
| `delete_funnel` | `funnel_id`, `keep_pages` (admins): deletes the funnel and its step pages, live ones too (`pages_deleted`; a page that is also a step of another funnel is kept). With `keep_pages` only the funnel goes. Its forms, automations, pipeline and webinar stay; `kept` lists the pages kept, forms and automations so they can be deleted or reused. `delete_parts` also deletes its forms and automations (unpublished funnels). |
| `set_form_status` | `form_id`, `status` `active` or `paused`: a paused form stays on its pages but takes no new submissions. |
| `duplicate_form` | `form_id`: a copy with the same fields, settings and actions, "<name> (copy)". Returns its id, editor link and public link. |
| `delete_form` | `form_id`: deletes the form and its submissions for good (contacts it created stay). Pages showing it show nothing there. |
| `list_ab_tests` | `page_id`: the page's split tests, running first, with `results` per version (visitors, opt-ins, bookings, buyers, revenue) and `verdict` (conversion rates, `lift`, `confidence`, `winner` once both have 100 visitors and 95% confidence). |
| `start_ab_test` | `page_id` and either `variant_page_id` (another page of the same kind) or `copy: true` (a draft copy as B: edit and publish it; until then everyone sees A); `split_percent` (share that sees B, default 50) and `goal` `opt_in` (default), `booking` or `purchase`. One running test per page. |
| `update_ab_test` | `page_id`, `test_id`, `split_percent` and/or `goal` of the running test. Visitors already split keep their version. |
| `end_ab_test` | `page_id`, `test_id`, `winner` `a`, `b` or `none`; `promote_b` with winner `b` copies B's design into page A (draft, and live when B is live), which keeps its address, funnel step and code. |
| `get_team_report` | Per team member (docs/REPORTING.md "Team"): `sent`, `firstReplies`, `medianReplySeconds`, `appointments`, `showed`, `noShow`, `showRate`, `dealsWon`, `wonValue` (rupees), `dealsLost`, `tasksDone`, `tasksOverdue` (open and past due now). `days` 7, 30 (default) or 90, or `range`, or `from` and `to`. People who left are one row, `userId` null. Modules the person can't see count nothing. Returns `rows`, `totals` and `url`. |
| `run_custom_report` | Builds and runs a custom report (docs/REPORTING.md "Custom reports"): `source` contacts / deals / appointments / payments, `measure` count or value (deals, payments; paise), `group_by` (none, day, week, month, or per source: source, owner, tag; pipeline, stage, status, owner; calendar, status, assigned; product, provider), `filters` (`pipeline_id`, `deal_status`, `calendar_id`, `appointment_status`, `tag`, `product_id`), `days` 7 / 30 / 90 / 365, `chart`. `save_as` saves it for the team; `report_id` runs a saved one. Counted as the connected person. Returns `title`, `rows` (`label`, `value`), `total`, `report_id` and `url`. |
| `list_custom_reports` | The account's saved custom reports: `id`, `name`, `shows` (in words), `definition`, `url`. |

## Reputation

Review requests and the reviews widget (docs/REPUTATION.md), with the same permissions as the app (Reputation turned
on for the person; `reputation.send` to send, `reputation.manage` for settings and showing reviews):

- `list_review_requests`: requests, newest first (optionally for one `contact_id`), with the rating, private feedback,
  the customer's words for the website (`testimonial`), `public_ok` and `shown`; also the last 30 days' numbers, the
  settings, and the widget's `widget_url` and `embed_code`.
- `update_review_settings`: `review_url` (https), `message` (with `{{link}}`), `email_subject`; only what's passed changes.
- `send_review_request`: asks one contact now by `email`, `whatsapp_qr` or `whatsapp` (once every 7 days); the message
  lands in their conversation. Returns the request id and the delivery status.
- `set_review_shown`: shows (`true`) or hides a review in the widget; only reviews with `public_ok`.
- `send_review_requests`: asks up to 200 contacts at once (`contact_ids`, `channel`), like "Ask for a review" on the
  contacts list. Contacts asked in the last 7 days, without an email or phone, or outside WhatsApp's 24-hour window are
  skipped; returns how many were `sent`, `failed` and `skipped`.

## Appointments, deals, team invitations, webinars and course structure

| Tool | What it does |
|---|---|
| `reschedule_appointment` | Moves a booked appointment (`appointment_id`) to `starts_at` (ISO with offset), same length, like the team's **Move** on the Calendars page: not held to booking hours or notice, but a clash with another booking is refused. Reminders go out again, the contact gets a note, and the connected Google / Outlook event (and Zoom meeting) moves too. Returns `{ moved, calendar_sync }`. |
| `change_appointment_host` | Changes who a booked round robin appointment (`appointment_id`) is with (`host_user_id`, someone on the calendar's team), at the same time, like **Change who it's with** in the app (`reassignAppointment`, as the person: RLS). A time the new person already has booked on the calendar is refused; a contact note records it. The Google / Outlook event and Zoom meeting move to the new person when they were in the previous person's own calendar or Zoom (`pushAppointment` with `rehost`). Returns `{ changed, calendar_sync, link_changed, meeting_url }`; `link_changed` means the visitor needs the new link (nothing is sent). |
| `set_appointment_status` | Now also adds or removes the connected Google / Outlook event, as the app does; `calendar_sync` says how it went (`failed` never fails the tool). Optional `reason` (up to 500 characters) is saved with a cancellation; any other status clears it. `list_appointments` returns it as `cancelReason`. An appointment id it can't find (or the person can't see) is refused instead of answering `ok`. `calendar_sync: "unchanged"` on a cancellation means the booking had no event in a connected calendar. |
| `get_free_slots` | The open times on a calendar, exactly as its public booking page offers them: the page's own data (`loadBookingCalendar`: bookings, group seats, team members, busy times in connected Google / Outlook calendars, blocked time) and the widget's slot rules (`bookingPageSlots` in `@asr/core/availability`, which the booking widget uses too). `date`, or `from` / `to` (YYYY-MM-DD, at most 31 days; default the next 7), grouped by date in `timezone` (IANA; default the calendar's). Each slot has `startsAt` (ISO, pass it to `book_appointment`), `time` (HH:mm), `label` and, on group calendars, `seatsLeft`. A calendar that isn't active returns no days and a `note`. `duration_minutes` lists the times for one of the calendar's lengths to choose from (`lengths` in the result). On a round robin calendar where visitors pick who they meet, the result lists `team` (`id`, `name`) and `team_member_id` gives only that person's times. |
| `book_appointment` | Goes through the public booking path (`apps/web/src/lib/booking.ts`, shared with `/api/book/[calendarId]`): busy times in connected calendars are checked, then the booking's site is saved (the reschedule / cancel link in the confirmation and reminders), the event goes into the connected Google / Outlook calendar and the Google Meet or Zoom link is made. Returns `{ appointmentId, startsAt, manageUrl, meetingUrl, calendar_sync }`. Paid calendars are still refused. `duration_minutes` books one of the calendar's lengths to choose from (default its own length). `team_member_id` (from `get_free_slots`' `team`) books that person on a round robin calendar where visitors pick who they meet; it's refused if they aren't free then. |
| `delete_appointment` | Deletes an appointment for good (RLS: people who can see it). Its Google / Outlook event and Zoom meeting are removed first (`pushAppointment` with `removing`), a failed removal doesn't stop the delete (`calendar_sync: "failed"`). No message goes to the person and no "Appointment cancelled" automation starts: use `set_appointment_status` cancelled for that. |
| `update_opportunity` | Besides `stage_id` and `status` / `lost_reason`: `title`, `value` and `contact_id`. Only what's passed changes; returns the deal with a link that opens it on the board. |
| `delete_opportunity` | Deletes a deal (the contact stays). |
| `list_team_invitations` | Pending invitations to the client account's team (admins): email, sent, expires, expired. |
| `resend_team_invitation` | Emails a pending invitation again with a fresh link (the old one stops working) and returns the link. Only invitations of this client account. |
| `revoke_team_invitation` | Cancels a pending invitation of this client account. |
| `remove_team_member` | Removes someone from the client account's team (admins); not yourself and not the only admin. |
| `delete_course` | Deletes a course with its content, students' access and progress (admins); `delete_group` also deletes its discussion group. |
| `delete_course_content` | `kind` module or lesson and its `id` (from `get_course`); a course keeps at least one module. Returns the new outline. |
| `move_course_content` | Moves a module within its course or a lesson within its module `up` / `down` by `steps`; returns the new outline. |
| `set_course_order` | Sets the whole order at once (every module, each with all its lesson ids); a lesson listed under another module moves there. |
| `duplicate_lesson` | Copies a lesson right below it as "… (copy)" (not students' progress). |
| `create_module` | Adds one module at the end of a course: `title`, drip (`drip_days`, or a `drip_on` date) and an optional module image (`thumbnail_url`, or `thumbnail_library_file_id` from the Library). Returns its id and the course outline. |
| `update_module` | Changes one module by id: rename (`title`), drip (`drip_days`, `drip_on`; null goes back to drip days) or module image (`thumbnail_url`, `""` removes it, or `thumbnail_library_file_id`). Only what's passed changes. |
| `create_lesson` | Adds one lesson at the end of a module: `title`, video (`video_url`, or `video_library_file_id` for a Library video), text (`body`), thumbnail (`thumbnail_url` or `thumbnail_library_file_id`), `attachments`, `images`, `quiz`, `assignment`, `free_preview`. |
| `update_lesson` | Changes one lesson by id with the same fields as `create_lesson`, including a rename (`title`); `""` removes a video or thumbnail, null removes a quiz or assignment. Only what's passed changes. A Library id and a link for the same field are refused together. |
| `import_lesson` | Copies a lesson from another course in the account to the end of a module. |
| `set_bundle_courses` | Makes `bundle_id` a bundle of `course_ids` in order (replaces the list; empty makes it a normal course). Students get added courses at once and lose removed ones unless something else gives them access. |
| `set_student_access` | `revoked` takes a student's access away (progress kept), `active` gives it back; `enrollment_id` from `get_course`'s students. |

Everything runs as the signed-in person under row-level security, so module access and team permissions apply as in
the app; the calendar push after a move or status change is the same trusted step the app's actions use.

## Deleting and copying

Each runs as the person under row-level security. The item is looked up first (an id from another client account
is refused) and, where the database would quietly ignore a delete the person isn't allowed, again afterwards, so
the tool says so instead of reporting success. Ask the user before deleting.

| Tool | What it does |
|---|---|
| `delete_workflow` | Deletes an automation with its history and runs (pause it with `set_workflow_status` to stop it for now). Needs "Delete automations". |
| `delete_workflows` | Deletes several automations at once (`workflow_ids`, up to 200; all or nothing; needs "Delete automations"). Returns the ones deleted, `contacts_stopped`, `not_found` (ids not in the account) and `references`: other automations whose "Start / End another automation" step or email trigger named one (docs/AUTOMATIONS-MCP.md "Deleting automations"). |
| `duplicate_workflow` | Copies an automation as a draft ("<name> (copy)"); an incoming-webhook trigger gets a new link. Returns `id` and `url`. |
| `stop_workflow_run` | Stops one contact's run (admins); `enrollment_id` from `get_workflow`'s recent activity, which must belong to `workflow_id`. A run that already ended is left alone. |
| `delete_calendar` | Deletes a calendar (admins) with its appointments; `update_calendar` `status: "paused"` stops bookings instead. |
| `delete_custom_value` | Deletes a custom value; `{{custom_values.<key>}}` then shows nothing. |
| `delete_custom_report` | Deletes a saved custom report (its author or an admin). |
| `delete_project` | Deletes a project with its board, updates and notes. |
| `delete_team_note` | Deletes one of the client account's team notes. |

## Exports (the app's "Export CSV" buttons)

`export_csv` gives the same file an Export button downloads, built by the same code (`apps/web/src/lib/csv-tables.ts`
and the core row builders), read as the person (RLS), days and times in the account's time zone. The answer has `csv`
(header first), `filename`, `total_rows` and `next_offset`: a big export comes in slices of `limit` rows (default 500,
up to 5,000) from `offset`, each slice with the header; call again with `offset = next_offset` until it is null.

| `kind` | Needs | Filters |
|---|---|---|
| `contacts` | Contacts and Export contacts | `query`, `tag`, `smart_list_id` (its filters, with `query` / `tag` on top), or ticked `contact_ids` (up to 5,000) |
| `deals` | Opportunities and Export contacts | `pipeline_id`, `deal_status` |
| `form_submissions` | Funnels | `form_id`; each submission's contact links to the app |
| `object_records` | Contacts | `object_id`; the columns "Import CSV" reads |
| `transactions` | Payments | `q`, `from`, `to`, `type`, `status`, `product_id`, `gateway` (as `list_transactions`) |
| `appointments` | Calendars | `range` (`upcoming` default, `past`, `all`, `custom` with `from` / `to`), `calendar_ids`, `status` (comma-separated), `q` |

Contacts and deals need "Export contacts" (`contacts.export`) because each row carries email and phone, as the deals
download in the app does.

## Imports and the team's bookings

Like **Contacts → Import** and **Opportunities → Import**: the AI app maps the spreadsheet's columns and sends up to
500 rows per call (one batch of the import wizard); call again with the next rows. Bad rows come back by line
(`first_line` is the sheet line of the first row, default 2) and the rest still import. Ask the user before importing.

| Tool | What it does |
|---|---|
| `import_contacts` | `rows` of `first_name`, `last_name`, `full_name`, `email`, `phone`, `company_name`, `source`, `tags` (comma-separated), `custom` (by key). `on_duplicate` `skip` / `update` (fills in empty values and adds tags), `add_tags` on every row. Contacts in the plan. |
| `import_opportunities` | `pipeline_id`, `rows` of `title`, `stage` (by name; empty = first), `status`, `value`, `currency`, `lost_reason`, contact fields and deal `custom`. Contacts found by email then phone; `create_contacts` (needs Import contacts) adds missing ones. `on_duplicate` for a contact's deal of the same name. |
| `fix_contact_phones` | Admins. `apply: false` (default) previews how many phones without a country code become +91…; `apply: true` changes them. |
| `book_appointment_for_contact` | Needs Book and move appointments. `calendar_id`, `contact_id`, `starts_at` (ISO with offset), `duration_minutes` (5 to 480, default the calendar's length; not on group calendars), `host_user_id` (round robin), `notes`, `send_confirmation`, `repeat_every` (`week`, `2weeks`, `4weeks`, `month`) and `repeat_times` (2 to 12; all or nothing, one confirmation; returns `appointment_ids`). Not held to booking hours, notice or a paused calendar, no payment; a clash is refused. Added to the connected Google / Outlook calendar (`calendar_sync`). |
| `disconnect_calendar_sync` | `calendar_id`: removes the calendar's own Google / Outlook connection. |

## Contact extras

| Tool | What it does |
|---|---|
| `pin_contact_note` | Pins a note to the top of its contact's notes (`pinned: false` unpins). Note ids from `get_contact`. |
| `delete_contact_call` | Deletes a logged call (who logged it, or an admin). |
| `update_custom_field` | Renames a custom field (by `field_key`) or changes its choices or placeholder (admins); only what's passed changes; key and type stay. The app's own fields are refused. |
| `delete_custom_field` | Deletes a custom field and its values on every contact (or deal) (admins). |
| `list_contact_automations` | `contact_id`: the automations the contact is in (the contact page's Automations card): running runs first with `next` (`label`, `at`) and `step` of `total`, then the last 10 that finished, failed or were stopped (with `error`); each run's `id` is the `enrollment_id` for `stop_workflow_run`. Also `choices`: switched-on automations they aren't in now, for `add_contacts_to_automation`. Needs the Automations module. |
| `add_contacts_to_automation` | Starts an automation that is on for up to 5,000 contacts ("Add to automation"); ones already in it are skipped. Returns `added` and `skipped`. |
| `assign_manual_action` | Gives an open manual action to a teammate (`user_id`), `"me"`, or anyone (`null`). |
| `list_contact_files` | `contact_id`: the files on the contact (the contact page's Files card), newest first: `id`, `name`, `size_bytes`, `type`, `added_at`, `added_by` and `url` (the app's link). Needs Contacts. |
| `get_contact_file` | `file_id`: the file's details and `link`, a private link for 10 minutes (images and PDFs open, other files download). |
| `upload_contact_file` | `contact_id` and `url` (a public link; Google Drive and Dropbox share links work) or `base64`, optional `name`: any file but programs, installers and macro files, up to 20 GB from a link (25 MB without Cloudflare R2). Needs Edit contacts. |
| `delete_contact_file` | `file_id`: removes the file from the contact for good. Needs Edit contacts. Destructive. |

`update_contact` also takes `owner_user_id` (a user id, `"me"`, or `null` for nobody).

## Roles and people's access

Only this client account's own role templates (`place: "account"` in `list_roles`) are edited or deleted here; the
built-in and agency roles belong to the agency. The database functions check that the person may make the change and
never hand out keys they don't hold. Nobody changes their own access.

| Tool | What it does |
|---|---|
| `update_role` | Changes an own role's name, `data_scope` and / or full permission list (only what's passed); applies to everyone holding it. Returns `holders`. |
| `delete_role` | Deletes an own role; its people and pending invitations move to `replacement_role_id` (needed while anyone holds it). |
| `set_team_member_access` | Changes a member's role, `data_scope` or `status` (`suspended` / `active`). |
| `set_team_member_permission` | Per-person override of one permission key: `allow`, `deny`, or `null` (back to the role's). |
| `copy_team_member_permissions` | Team › Copy permissions from: `to_user_id` gets `from_user_id`'s role, records setting and overrides (admins, for people below them). |
| `list_teams` | The account's teams and who is on each (for the `team` data scope). |
| `save_team` | Creates a team (`name`) or changes one (`team_id`): its name and, with `member_ids`, exactly who is on it (people who work in the account). |
| `delete_team` | Deletes a team; nobody loses access to the account. |

## Documents: drafts, signers and payments

| Tool | What it does |
|---|---|
| `delete_document` | Deletes a draft (sent ones are voided with `void_document`). |
| `list_document_signers` | The other signers in order, whether they signed, and each one's own link once the document is sent. |
| `add_document_signer` | Adds a contact who signs on their own link (up to 5; signing on, nobody signed yet). |
| `remove_document_signer` | Takes a signer off (before anyone signed). |
| `send_document_to_signer` | Emails or WhatsApps a signer their link (after the document went to the client). |
| `remove_document_payment` | Takes back an invoice payment recorded by mistake; online payments are refunded from Payments instead. |
| `clear_document_payment` | Takes back a payment marked the old way (one amount on the invoice, no payment rows); online payments are refunded from Payments instead. |
| `refresh_document_client` | Copies the client's current details (and state, for the place of supply) from the linked contact and company onto the document. Countersigning stays in the app: it's a person's signature. |

## Community settings

| Tool | What it does |
|---|---|
| `set_community_settings` | Post approval, who can join a group (`closed`, `open`, `request` with up to 3 questions; groups without a course, and the main community, where it decides joining from the portal's About page) and member chat (main community); only what's passed changes. |
| `list_invite_links` | The invite links of the main community or a group without a course: name, `url`, `state` (`ok`, `off`, `expired`, `used_up`), joins so far, the `latest` people who joined by it, most joins and when it ends (docs/COURSES.md "Invite links"). |
| `create_invite_link` | Make an invite link (admins), optionally with a `label`, `expires_on` (last day, account time zone) and `max_uses`. Anyone with it joins, even when joining is closed or by request; removed and blocked people can't. |
| `update_invite_link` | Change a link's name, end date or most joins, or turn it `off` and on; only what's passed changes. |
| `delete_invite_link` | Delete an invite link for good; people who joined by it stay. |
| `get_portal_branding` | The member portal's Branding (Courses & Community → Branding): name, tagline, logos, app icon, cover, welcome banner, sign-in background, link preview image, colours, theme, font, member and team names, welcome message. Empty fields fall back to the brand kit. Also `portalAddress` (its /learn/<name>, or null), `portalUrl` (the link members use), the About page (`aboutPage`, `aboutText`) and `aboutStats` (last 30 days' visits, joins, requests), and onboarding (`welcomePopup`, `welcomeTitle`, `welcomeText`, `guidelines`, `guidelinesUpdatedAt`, `checklist`). |
| `list_portal_links` | The portal's share links (Courses & Community → Overview → Share links): its own link, then each published course, live group and upcoming event (with `startsAt`). Signed-out visitors sign in, then land on that page. |
| `set_portal_address` | The portal's address name (account admins; Courses & Community → Domain → Portal address): `<app>/learn/<name>` instead of the account's id, old links keep working. 3–32 lowercase letters, numbers and hyphens, unique; `""` goes back to the id. A live portal domain still comes first. |
| `set_portal_branding` | Change the portal's Branding (account admins); only what's passed changes, `""` or null clears a field. Images are https (sizes in the tool description), colours `#rrggbb`, one of the ten fonts; `theme` (`light` / `dark` / `system`) is still accepted and saved but has **no visual effect**: a portal has one custom theme (below, docs/PORTAL-THEME.md); `about_page` / `about_text` turn on and fill the signed-out About page; `welcome_popup`, `welcome_title`, `welcome_text`, `guidelines` and `checklist` set onboarding (docs/COURSES.md "Onboarding"). |
| `list_group_courses` | The courses a group gives its members, with `mode` (`included`, `after_days`, `on_date`, `level`, `paid`), `level`, `afterDays` and `opensOn`. |
| `set_group_course` | Sets how a group gives a course (`mode` `included`, `after_days` with `after_days` 1-365, `on_date` with `opens_on` YYYY-MM-DD, `level` with `level` 2-9, `paid`, or `null` to stop); group access follows membership and leaving removes only what the group gave. |
| `make_course_private` | No group gives, shows or unlocks the course and its community level is off: only people added, buyers and automations get it (docs/COURSES.md "Who gets a course"). |
| `close_community_poll` | Closes a post's poll (`closed: false` opens it again). |
| `list_community_roles` | Who was made a moderator or admin of a community or group by hand (the account owner and team members who moderate have their role without a row). |
| `set_community_role` | Makes contacts moderators (or admins) of the main community or one group, or takes the role away (`role: null`); they moderate in the member portal. |
| `delete_community` | Deletes a group (not the main community); reports a delete that wasn't allowed. |
| `delete_community_channel` | Deletes a channel with every post in it (admins); a community keeps at least one channel. |

## Community design: theme, tiers, channels, Upgrade pages, sidebar and drafts

Community Phase 1 (docs/COMMUNITY.md "Design and drafts", docs/PORTAL-THEME.md; `tools-community-structure.ts`). Every
tool takes `sub_account_id` and an optional `portal_id` (the first community when left out). Writes are for account
admins. **Structural writes are drafts**: they answer `{draft: true, unpublished_changes: [{key, what}], next: "Call
publish_community_draft to make these live, after the agency approves."}` (an agency connection) or "…after the client
admin approves." (the client account's own connection), and members see nothing until `publish_community_draft`.
Routine writes (`set_product_tier`, `set_member_tier`) apply at once. The older tools (`set_portal_branding`,
`update_community`, `delete_community_channel`, …) still change the portal directly.

| Tool | What it does |
|---|---|
| `get_portal_theme` | `live` (null, or only `menus`: drawn from the Branding colours), `draft`, `effective`, `menus` (both menus' whole look) and contrast checks of both. |
| `set_portal_theme` | The whole theme as a draft: `preset`, `colors` (`#rrggbb`; unknown keys refused), `background`, `radius`, `font`. The menu styling stays (`menus` in the theme is merged into it). Failing contrast is refused unless `accept_contrast_warnings: true` (after the admin agrees). |
| `list_portal_theme_presets` | Warm Beige, Soft Blush, Crisp White, Futuristic Dark with their full values. |
| `apply_portal_theme_preset` | Starts the theme from a preset (draft); the menu styling stays. |
| `check_portal_theme_contrast` | WCAG checks of colours; changes nothing. |
| `get_portal_menu_style` | The left and top menus' look, `live` and `draft`: `set` (only what was changed), `menus` (with defaults filled in) and contrast; plus `defaults` and `limits`. |
| `set_portal_menu_style` | Changes any of `left` / `top` (draft): `background` (on/off), `backgroundColor`, `radius` 0-24, `font`, `size` (left 13-18, top 13-17), `color`, `bold`, `italic`, `underline`, `activeBackground`, `activeColor`. Only what's passed changes; null puts a field back. Sizes out of range are moved into it (`adjusted`); `contrast_warnings` lists text below 4.5:1. |
| `reset_portal_menu_style` | `menu`: `left`, `top` or `both` (default) back to the default styling (draft); the theme's colours stay. |
| `list_portal_menu_tabs` / `set_portal_menu_tabs` | The extra top-bar tabs (up to 12: label, https:// or /page link, Lucide icon, new tab); set is a draft. |
| `list_community_tiers` | Tiers lowest first: badge, description, `group_ids`, `course_ids`, members, products; `draft` when unpublished. |
| `create_community_tier` / `update_community_tier` / `reorder_community_tiers` / `delete_community_tier` | Change the tier list (drafts). A higher tier includes the lower ones' groups and courses. |
| `set_tier_access` | The groups and courses a tier adds (draft). |
| `set_product_tier` | A product gives buyers a tier (or none); live at once. Refunds: full → the portal goes unless something else gives it; partial or downgrade → only what the higher tier alone gave. |
| `get_member_tier` / `set_member_tier` | A contact's tier and grants; set applies at once and reports `gained` and `lost` groups and courses. |
| `list_tier_members` | Members on a tier (or all tiers), `total` and `members`. |
| `list_community_channels` | Channels in order with description, icon, `posting_rule` (`all`, `tier`, `team`), `post_tier_ids`, `read_only` and note, `pinned_post_id`, and recent posts to pin. |
| `create_community_channel` / `update_community_channel` / `reorder_community_channels` | Channel changes (drafts). `delete_community_channel` still deletes at once. |
| `set_group_locked_visibility` | `show` (locked, opens its Upgrade page) or `hide` (not listed, address not found) for members without access (draft). |
| `list_upgrade_pages` / `get_upgrade_page` | The default and each group's page, live or draft, plus the groups, products and calendars a button can use. |
| `set_upgrade_page` / `delete_upgrade_page` | Structured content (hero, inside cards, video, stories, one `cta`: checkout / booking / whatsapp) and optional HTML/CSS, cleaned strictly (no scripts or external form posts); drafts. |
| `list_sidebar_links` / `set_sidebar_links` | The sidebar's links (up to 20); set is a draft. |
| `get_sidebar_promo` / `set_sidebar_promo` | The promo card (or null to remove it); set is a draft. |
| `get_community_draft` | The unpublished changes and who approves (`agency` or `client admin`). |
| `publish_community_draft` | Makes all (or the given `keys`) live together; if any fails nothing is. Call only after approval. |
| `discard_community_draft` | Drops all (or the given `keys`) without publishing. |

## Project and custom object details

| Tool | What it does |
|---|---|
| `update_project` | Changes a project's name, operator or links (Drive, assets, start video, worksheet; `""` clears); only what's passed. |
| `update_custom_object` | Renames a custom object (by id or key), its description or main field label; key, fields and records stay. |

`update_conversation` also takes `mark_read` (unread count to 0, as opening it does).

## Blocking a contact's messages

| Tool | What it does |
|---|---|
| `set_contact_messages_blocked` | Blocks (`blocked: true`) or unblocks a contact's messages: new WhatsApp, email, chat, Facebook and Instagram messages from them are dropped (docs/CONVERSATIONS.md "Blocking a contact"). Returns `changed` (false when it already was). Needs "Send messages"; team members' contacts can't be blocked. |
| `list_blocked_contacts` | The account's blocked contacts with when and by whom. `get_contact` and `get_conversation` show `messagesBlockedAt`. |

## Deleting messages and conversations

| Tool | What it does |
|---|---|
| `delete_message` | Deletes one message or note from a conversation, in this app only (never from the original email, WhatsApp, Facebook or Instagram). Returns `ok`; an unknown or already-deleted id is an error. Needs "Send messages". |
| `delete_conversations` | Deletes up to 200 conversations with all their messages and notes, in this app only; the contacts stay. Returns `deleted`, how many were deleted (ones outside your scope or another account are skipped). Needs "Send messages". |

## More deletes and pins

| Tool | What it does |
|---|---|
| `delete_team_task` | Deletes a task from a team board you can edit (yours by default). |
| `delete_website_audit` | Deletes a saved website audit of this agency (who ran it, or an admin); its report link stops working. |
| `pin_custom_report` | Shows a saved custom report on your own Dashboard (`pinned: false` takes it off). |

## Agency settings

| Tool | What it does |
|---|---|
| `get_agency_settings` | The agency's name, brand colour, logo, dark-mode logo for emails (`logoUrlDark`), `emailLogo` (the logo pictures emails show in light mode, Gmail's dark mode and Apple Mail's), Meta Business ID and onboarding welcome video. |
| `set_agency_logo` | Agency owners set or remove (`url: null`) the agency logo (`variant: "light"`, the default) or the dark-mode logo for emails (`variant: "dark"`), from an https image link. Returns the agency's settings. |
| `update_agency_settings` | Agency owners change the name, brand colour (dark enough for white text), Meta Business ID or welcome video (`""` removes those two); the rest stays. |

## Agency team, field order and community posts

| Tool | What it does |
|---|---|
| `set_team_member_phone` / `set_agency_member_phone` | Add, change or remove (empty) the phone number of someone on a client account's team (`user_id` from `list_account_people` / `list_team`; admins) or the agency's (`list_agency_team`; team managers). "Notify team" automations send WhatsApp to it. Only for people who don't also work outside that team; the three lists show `has_phone`, and `phone` when you may change it. |
| `rename_agency_member` | Agency owners change a team member's name (their sign-in email is theirs to change). |
| `set_agency_member_role` | Agency owners make someone on the team an owner or staff (at least one owner stays). |
| `remove_agency_member` | Agency owners remove someone else from the agency team. |
| `reorder_custom_fields` | Puts custom fields in the order of the keys given; other fields keep their places. |
| `delete_community_post` | Deletes a community post with its comments and uploaded image (moderators or its writer). |
| `get_activity_log` | Who changed what, newest first: the whole agency (`agency_id`), one client account (admins) or one contact's history; filters by person, action and item type, paged with `before`. |
| `get_agency_usage` | The agency's plan and this month's use of it: client accounts, seats, contacts, built-in emails, WhatsApp and AI requests. |

## Agency templates

Templates are GoHighLevel's snapshots (docs/HIERARCHY.md "Templates"). The database checks "Manage templates" for each step.

| Tool | What it does |
|---|---|
| `list_templates` | The agency's templates: what each holds, its version, accounts with copies, plans using it and its share link. |
| `create_template` | Saves a client account's setup (custom fields, custom values, pipelines, forms, pages, automations, funnels) as a template, with the calendars and products those use and the account's brand kit. |
| `load_template` | Loads a template into an existing account as drafts; nothing already there changes. Copies point at the account's own calendars and products (copied in, or its own same-named ones). |
| `refresh_template` | Captures it again from its source account as the next version. |
| `list_template_accounts` | Accounts with copies from it and the version each last got. |
| `push_template` | Pushes the current version into up to 100 accounts: untouched copies updated, new items added as drafts, nothing deleted. |
| `share_template` | Turns its share link on (a new link) or off. |
| `import_shared_template` | Imports a copy of another agency's shared template from its link. |
| `delete_template` | Deletes a template; accounts keep what they got. |

## Client plans and features

| Tool | What it does |
|---|---|
| `list_client_plans` | The agency's client plans (price in rupees, interval, template, each feature's state), every account's plan and overrides, and the feature list. |
| `save_client_plan` | Adds a plan, or changes one's name, price, interval or `storage_limit_gb` (per client on it; null: none); the rest stays. |
| `delete_client_plan` | Deletes a client plan. |
| `set_plan_feature` | A plan switches one feature on, locks it (upgrade prompt) or hides it; null follows the default. |
| `set_plan_template` | The template new accounts on the plan are set up from (or none). |
| `set_client_plan` | Puts a client account on a plan, or none. |
| `set_client_feature` | Overrides one feature for one account (null removes the override). |
| `get_agency_entitlements` | What the agency may use: each feature's state from its ASR plan, the platform owner's override and the result (members, or the platform owner for any agency). |
| `set_agency_entitlement` | Platform owner only: override one feature for one agency (null goes back to its ASR plan). |
| `list_agency_superadmin_keys` | The super-admin-only permission keys (unofficial WhatsApp, custom domains, Log in as, write tokens…) and whether each is on for the agency (members, or the platform owner). |
| `set_agency_superadmin_key` | Platform owner only: switch one of those `on` or off for an agency. |
| `request_upgrade` | From a client account: ask the agency for a locked `feature` (the upgrade prompt's button); shows in `list_upgrade_requests`. |
| `list_upgrade_requests` | Open requests from clients for locked features. |
| `resolve_upgrade_request` | Marks one handled. |
| `list_client_onboardings` | New client accounts from onboarding (by hand, template or checkout), and the duplicates or failures needing attention. |
| `dismiss_client_onboarding` | Takes one off the attention list. |

## Agency pages: AI, client billing, domain, roles, invitations, Meta and client support

The rest of the agency pages, each mirroring the app's action as the person (the database checks the agency
permission: AI settings, AI skills, client plans, team, white-label). Secrets are never taken or returned: AI and
mailbox checker keys, the Twilio account and the agency's Meta token are added in the app, and subscribing to an ASR plan (the checkout)
is done there too.

| Tool | What it does |
|---|---|
| `get_agency_ai_settings` | The agency's AI keys (provider and model only, never the key), routing per job type, prices, and each client account's agency-AI switch, monthly cap and spend this month. People with the AI settings permission. |
| `set_ai_key_model` | The model client accounts use with one of the agency's keys (`null`: the provider's default). |
| `remove_ai_key` | Removes the agency's key for one provider. |
| `set_ai_routing` | The provider and model a job type (`copy`, `page_build`, `image`, `vision_qa`) uses. |
| `set_ai_price` | The agency's own price for one model (US dollars per million tokens, per image, batch multiplier); a new version. |
| `set_ai_budget` | A client account's monthly AI cap in US dollars (`null`: none). |
| `set_client_agency_ai` | Whether a client account may use the agency's AI keys. |
| `get_ai_spend` | AI cost month to date (or `month`), per client account, person, project, model, day and costliest jobs. |
| `list_ai_skills` / `get_ai_skill` | The AI skills in force for the agency, and one skill's prompt. |
| `update_ai_skill` | Saves a new version of a skill's prompt for the agency (AI skills permission). |
| `list_client_billing` | Each client account's pause state (and a pause scheduled after a failed client-plan payment), the grace days and the products selling client plans. |
| `set_client_grace_days` | Days (0 to 60) a client account keeps working after a failed client-plan payment. |
| `set_client_paused` | Pauses a client account by hand (its own people lose access) or brings it back. |
| `get_client_plan_payment_link` | An existing client account's plan and the client plans on sale; with `product_id`, the signed checkout link that moves that account to the plan when paid (no new account). |
| `list_client_email_usage` | Built-in email per client account for a month, with its monthly limit and any automatic sending pause. |
| `get_agency_storage` | What each client account stores (Library and contacts' files), the total and each limit in GB. |
| `set_client_storage_limit` | The most one client account can store, in GB (`null`: its plan's limit, else none). |
| `set_client_email_limit` | A client account's monthly built-in email limit (`null`: none). |
| `resume_client_email` | Resumes built-in email after an automatic pause (bounces or complaints). |
| `get_agency_billing` | Agency owners: the ASR plan subscription, billing details for GST invoices and ASR's invoices. |
| `save_agency_billing_details` | Agency owners: business name, GSTIN or state, and address for the next invoices. |
| `change_agency_plan` | Agency owners switch Starter / Pro while subscribed (upgrade now, downgrade at renewal). |
| `cancel_agency_plan` | Agency owners cancel the ASR plan; it stays until the end of the paid period. |
| `set_app_domain` / `check_app_domain` / `remove_app_domain` | Agency owners run the app on their own domain: set it (returns the DNS records), check it with the host, or remove it. |
| `get_mailbox_checker` / `set_mailbox_checker` | The paid mailbox checker for form leads: provider, whether a key is saved, on or off. |
| `get_phone_checker` / `set_phone_checker` | The Twilio Lookup phone checker for form leads: whether an account is saved, on or off, and which line types it blocks. |
| `test_phone_checker` | One live lookup with the saved Twilio account (billed to it): valid, line type, carrier, accepted or blocked. |
| `get_lead_check_accounts` / `set_lead_check_accounts` | Which subaccounts use the paid email and phone checks: each check's scope (`selected` or `all`) and each subaccount's own switches. |
| `get_ai_lead_check_accounts` / `set_ai_lead_check_accounts` | Which subaccounts may use the AI answer check on their forms: selected or all, and each one's switch (agency owners, admins and people with the AI settings permission). |
| `get_ai_lead_check_agencies` / `set_agency_ai_lead_check` | Super admins: which agencies have the AI answer check on forms, and turning it on or off for one. |
| `list_form_ai_examples` / `correct_form_ai_verdict` / `update_form_ai_example` / `delete_form_ai_example` | AI qualification training: a form's corrections the AI learns from; `correct_form_ai_verdict` marks a wrong call (it doesn't change the lead). |
| `list_agency_roles` | System and custom roles at agency and client-account level, with keys, holders and `pushDefault`; a system role the agency changed has `edited`, `defaultPermissions` and `newDefaults`. |
| `create_agency_role` | A custom role cloned from another. |
| `update_agency_role` | Renames a custom role and / or sets its full permission list. On a system role it saves the agency's own version (`dismiss_new` marks new built-in keys as seen). |
| `reset_agency_role` | Reset to default: a changed system role goes back to its built-in keys for the agency. |
| `delete_agency_role` | Deletes a custom role; holders move to `replacement_role_id` (same level). |
| `set_agency_role_default` | Copies a custom client-account role into every client account (or stops adding it to new ones). |
| `list_agency_staff_access` / `set_staff_access` | Where each agency team member works: an agency-wide role or assigned client accounts with a role each. |
| `invite_agency_member` | Agency owners add someone as staff or owner by `email` and `phone` (both required) and optional `name`. They're on the team at once and get a welcome email (`status: active`, `whatsappSignIn`: `linked`, `taken` or `unconfirmed`); `status: invited` with a `link` only when their account couldn't be made. |
| `list_agency_invitations` / `resend_agency_invitation` / `revoke_agency_invitation` | Pending agency invitations: list, fresh link (emailed unless `email: false`), cancel. |
| `list_agency_meta_ad_accounts` | Ad accounts the agency's Meta connection can see. |
| `link_client_meta_ad_account` / `unlink_client_meta_ad_account` | Links one to a client account with the agency's connection, or unlinks it. |
| `disconnect_agency_meta` | Removes the agency's Meta connection. |
| `disconnect_client_meta` | Removes a client account's own Meta connection (and unlinks the ad accounts read with it), e.g. to take over an account the agency manages. Agency owners and roles with "Connect Meta and link ad accounts". |
| `get_agency_support_settings` / `update_agency_support_settings` | Client tickets on or off, where they're emailed, the client help chat and which accounts get it. |
| `ask_asr_about_ticket` | From a client's ticket on the agency's desk, opens a ticket with ASR support about it. |

## Your notifications

Your own phone and desktop notifications (docs/PUSH.md). Turning them on needs the browser, so that's done in the app
at `/account/notifications`.

| Tool | What it does |
|---|---|
| `list_my_push_devices` | Your devices that get notifications: `id`, `label`, `added_at`, `last_notified_at`, plus `enabled_on_server` (whether push is set up) and `settings_url`. Read-only. |
| `remove_my_push_device` | Stops notifications on one of your devices (`device_id`). |
| `send_test_push_notification` | Sends a test notification to all your devices; returns `devices` and how many it `reached`. |
| `get_my_notification_settings` | What you're notified about, by `type`: `push`, `email`, `in_app`, whether you `changed` it, and `depends_on_account` when your accounts differ. Read-only. |
| `set_my_notification_settings` | `changes` (`type` plus any of `push`, `email`, `in_app`) and / or `reset: true` to follow your account's defaults again. Your choices win everywhere. For `sale`, `sound` switches the phone app's cha-ching off or on. |
| `get_notification_defaults` | A client account's defaults by type at `level` `account` (its own) or `agency` (what the agency set). Read-only. |
| `set_notification_defaults` | Changes or resets them: `account` needs "Edit settings" there, `agency` is for agency owners. |

## My profile, alerts and connections

Your own pages under My profile (`/account`), as you (only your own rows). Connecting a calendar, Zoom or an AI app
needs the browser, and your password and two-step sign-in are changed in the app.

| Tool | What it does |
|---|---|
| `get_my_profile` | Your name, sign-in email, phone, time zone and `theme`, and `pendingEmail` / `pendingEmailSentAt` while an email change waits for confirmation. Read-only. |
| `update_my_profile` | Any of `full_name`, `phone`, `time_zone` (IANA, e.g. `Asia/Kolkata`; `""` clears phone or time zone). Only what's passed changes. A phone number that signs you in with WhatsApp codes changes only in the app. |
| `request_email_change` | `new_email`. Changes your **own** sign-in email: emails a confirmation link to the new address and one to your current address (both must be opened; needs Supabase's "Secure email change"). Refused when another account uses the address, or within a minute of the last email. Same user id, memberships and roles. There is no tool to change someone else's email. |
| `cancel_email_change` | Cancels your own pending email change; the links stop working. |
| `set_my_theme` | `light`, `dark` or `system`; follows you to every device. |
| `list_account_switcher` | Your account switcher: `pinned` and `recent` client accounts (id, name, address, agency, link); with `search`, the accounts whose name, address or agency contains it (any case), pinned first (`limit`, default 50). Read-only. |
| `pin_account` | `sub_account_id`, `pinned` (default true): pins a client account to the top of your switcher, or unpins it. Up to 100; only accounts you can open. |
| `list_my_connections` | Your calendar (direct Google / Outlook, or a Google Calendar connected earlier through Composio, used until a reconnect) with account and error, Zoom, and the AI apps connected to your sign-in (`id`, name, last used). Read-only. |
| `disconnect_my_calendar` | `which`: `google_or_outlook` (default) or `google_via_composio`. Refused when that one isn't connected. Ask first. |
| `disconnect_my_zoom` | Disconnects your Zoom. Ask first. |
| `disconnect_my_ai_app` | Disconnects an AI app (`app_id` from `list_my_connections`); it loses access at once. Ask first. |
| `list_my_alerts` | Your unread alerts in a client account (the banners at the top of every page). Read-only. |
| `dismiss_my_alert` | Marks one alert read (`alert_id`). |

## Account settings: GST and AI

| Tool | What it does |
|---|---|
| `get_tax_profile` | Settings → GST: `gstin`, `legalName`, `address`, `hsnSac`, `gstRate`, `invoicePrefix`, `emailBuyers`, `complete` and the next invoice number. Read-only. |
| `update_tax_profile` | Any of those fields; only what's passed changes (null clears GSTIN, legal name, address or HSN/SAC). A GSTIN needs the legal name and address; the prefix is 1 to 3 letters or numbers. |
| `get_ai_settings` | Settings → AI (admins): providers with the account's own key (provider, model, when saved), the agency's AI, which one is used now, each provider's models, and the AI app connection links (name, owner, last used). Never a key or a link. Read-only. |
| `set_ai_model` | Changes the model used with a saved key (`provider`, `model`). Keys are pasted in the app. |
| `delete_ai_key` | Removes the account's key for a `provider`. Ask first. |
| `revoke_ai_connection_link` | Turns off an AI app connection link (`link_id`). New links are made in the app. Ask first. |

## Client onboarding form and project templates

The client's own side (Client onboarding turned on for the person) and the agency team's side (Projects, never the
client side), with the same checks as the app.

| Tool | What it does |
|---|---|
| `get_onboarding_form` | Every section that applies with its questions (`key`, label, kind, options or table columns, required) and the current answers, status, completion and uploaded files (with ids). Logins and secret keys are listed without a value. Read-only. |
| `save_onboarding_answers` | Saves answers in one section (`section_key`, `answers` by question key); only the questions passed change. GST details also go to the GST profile when they can. Steps the answers complete are ticked. Logins are entered in the app. |
| `submit_onboarding_form` | Marks the form done (answers can still change). With every required step done, onboarding is complete (`onboardingComplete`; a locked account opens: `appUnlocked`). Ask first. |
| `remove_onboarding_file` | Takes a file back out (`file_id`); it's archived in the Library. |
| `set_onboarding_step` | Ticks or unticks one of the client's own onboarding steps (`task_id` from `get_project`). The last required one after the form is submitted completes onboarding (`onboardingComplete`, `appUnlocked`). |
| `apply_intake_gst_details` | Team: copies the client's GST details from the form into the GST profile. |
| `connect_intake_razorpay` | Team: connects Razorpay with the keys the client shared (checked with Razorpay first; the shared secret is then removed and never shown). Ask first. |
| `send_onboarding_form_link` | Team: emails one of the client's own people (`user_id`) a one-time sign-in link to the form. Ask first. |
| `apply_project_template` | Team: adds a funnel type's phases and tasks to a project (`template`); `replace: true` deletes the current ones first. |

## Meta Ads settings

Meta Ads → Settings (admins with Meta Ads) and deleting drafts (the "Create and activate Meta ad campaigns"
permission). Connecting Meta itself (Facebook Login or a token) stays in the app.

| Tool | What it does |
|---|---|
| `list_linkable_meta_ad_accounts` | Ad accounts the account's own connection (`source: client`) or, for agency members, the agency's (`source: agency`) can see, with `linked`. Read-only. |
| `link_meta_ad_account` | Links one more (`ad_account_id`, `source`); the connection must see it. |
| `unlink_meta_ad_account` | Unlinks one (`ad_account_id`); nothing changes in Meta. Ask first. |
| `list_meta_custom_conversions` | A linked ad account's custom conversions, each with its `resultEvent` (`cc:<id>`). Read-only. |
| `update_meta_ad_account_settings` | What counts as a result: `result_type` (`auto`, `purchase`, `schedule`), `result_events` (`standard`, `cc:<id>`), `campaign_filter`. Only what's passed changes. |
| `set_meta_ad_identity` | The Page (`page_id`) and optional Instagram account (`instagram_user_id`) ads run as; checked against the ad account's own Pages. |
| `delete_meta_campaign_draft` | Deletes a launcher campaign that was never created in Meta (`launch_id`). Ask first. |

## Project Studio documents

Documents in Project Studio (Project Studio turned on for the person; the database checks each permission).

| Tool | What it does |
|---|---|
| `list_studio_documents` | Documents, newest first, with status and whether one is approved. Read-only. |
| `get_studio_document` | Title and text, the current review (status, message, the copy under review) with comments, guest review links (never the link itself) and saved versions. Read-only. |
| `create_studio_document` | A draft with `title` and optional `text` (a blank line starts a paragraph; a line that's only an image link becomes an image). |
| `update_studio_document` | New `title` and/or `text`; only what's passed changes. The earlier text is kept as a version. |
| `delete_studio_document` | Deletes a document for good, with its versions (people who can edit Project Studio); its review links stop working first. |
| `restore_studio_version` | Brings back a `version`; the current text is kept too. |
| `comment_on_studio_review` | A general comment on a document in review. |
| `edit_studio_review_copy` | Replaces the copy under review (`text`). |
| `create_studio_review_link` | A 14-day guest link to review without signing in (links with a password are made in the app). |
| `revoke_studio_review_link` | Turns off a guest link (`link_id`). |

## Build with AI (docs/AI-BUILDER.md)

The app's Build with AI chat builds funnels, websites and pages with the same tools listed in this file, so an outside AI
can do the same build. These read its chats and go back to their versions (Funnels module).

| Tool | What it does |
|---|---|
| `list_ai_build_sessions` | Build with AI chats, newest first: title, target (funnel / website / page and id), newest version, link to open it. `target_id` narrows to one target. Read-only. |
| `get_page_ai_chat` | A page's own AI chat, as the page editor's AI panel shows it: the newest chat about `page_id`, its recent messages (`limit`, default 30), and after each change `undoToVersion` for `restore_ai_checkpoint`. `null` when the page has no chat. Read-only. |
| `get_ai_build_session` | One chat: its thread (messages, the tools the AI called with a short result; `full_results` for everything) and its versions (pages held, records created). Read-only. |
| `restore_ai_checkpoint` | Puts every page the build touched back as it was at `version` (0: before the build). Current drafts are kept in each page's own history; live pages change on publish. Records made later are listed, not deleted: see `list_ai_build_later_records`. |
| `list_ai_build_later_records` | The funnels, websites, pages, forms, calendars and products a Build with AI chat made after `version` (0: all of them) that still exist, each with `uses` (e.g. "3 submissions", "2 bookings", "1 sales", "live", or null when unused). Read-only. |
| `delete_ai_build_records` | Deletes picked `records` (`kind`, `id`, up to 50) from that list, as the person through each record's own delete. Records in use are kept unless `confirm_in_use: true`; ask the person first and name them. Returns `removed` and `kept` with the reason. |

## Forms, pop-ups, calendars and order forms on pages

Made and placed on a section page in one go, without leaving the page (docs/FUNNELS.md "Pop-ups" and "Create in
place"; `packages/core/src/page-embeds.ts`, `page-popups.ts`). The same functions as the page builder's "Create new
form / calendar / order form" drawers and "Build with AI". They change the page's draft; `publish_page` makes it live.

| Tool | What it does |
|---|---|
| `create_form_from_spec` | Creates a form from fields by kind and label (`full_name`, `email`, `phone` as WhatsApp, questions, hidden link fields such as `utm_campaign`), button text, tags and `submit_action` (`next_step`, the default on a funnel page, which adds the form to the funnel so it follows the steps; `message`; or `redirect`). With `embed` (`inline`, `popup`, `cta`) it also puts it on `page_id`. Returns `form_id`, where it sends people, input names and the editor link. |
| `embed_form` | Puts an existing form on a page: `inline` (a form section), `popup`, or `cta` (a pop-up the page's buttons open: `buttons` `"all"` or `[{section_id, path}]`; on a page tree a button element is `{section_id: <node id>, path: "href"}`). `"all"` (the default) only takes over free buttons: ones with no link yet (empty or `#`), already opening this pop-up, or opening a pop-up the page doesn't have. Buttons that go somewhere else (a page, a section, another pop-up, a checkout) are left alone and listed in `skippedButtons`; name them in `buttons` to take them over. Pop-up options: name, header (heading, image, kicker, price, offer), `trigger` (`click`, `delay`, `scroll`, `exit`), `frequency`, `size` and `position`. Idempotent: `changed` is `"created"` or `"updated"`, `updated` is `true` when it was already on the page, and `changes` lists what was done in words. |
| `list_page_popups` | A page's pop-ups with their `href` (`#popup` for the first ("main"), `#popup:<id>` for the others) and `kind` (`form`, `calendar`, `order_form` or `message`). `opens` is false, with `problem` saying why, when one can't open on the live page: its form, calendar or product can't be found (deleted, or not visible to this person), its product is archived, or a message pop-up has no text; `note` flags a paused calendar. With `with_numbers` (and `days`, 1 to 90, default 30) every pop-up gets `page_numbers`, its own numbers on the live page (docs/FUNNELS.md "Pop-up numbers"): `opens`, `visitors` (people it opened for) and `conversions` (people who sent its form or booked; 0 for order form and message pop-ups). Each form pop-up also gets `numbers`: `views`, `visitors` and `submissions`, the form's numbers wherever it shows. Read-only. |
| `list_page_buttons` | Every button on a section page (draft) and what it does when clicked, as the builder's **When clicked** shows it: `section_id` and `path` (a section's `ctaHref`, `secondaryCtaHref`, `plans.<n>.ctaHref`; on a page tree a button element's node id with `href`), `label`, `where`, `href` and `action`: `none`, `popup` (`popup_id`, `popup_name`, `popup_kind`, `on_page`), `scroll` (`to`), `step` (`step_name`, `page_id`) or `link` (`url`). Read-only. |
| `set_button_action` | Sets what the named `buttons` (`[{section_id, path}]` from `list_page_buttons`) do when clicked, on the draft: `popup` (`popup_id`, default the main one), `scroll` (`to`: a section type the page has, or `contact`), `step` (a page step of the page's funnel by name, page id or `"next"`), `link` (`url`: https, a `/path`, `tel:` or `mailto:`) or `none`. Refuses targets the page or funnel doesn't have, naming what it has. Returns `href`, `action` and `buttons`. |
| `set_page_popups` | Replaces a page's pop-ups (up to 10; keep ids to keep them; one left out is removed). A pop-up shows a form (`form_id`), a booking calendar (`calendar_id`, a "Book a call" pop-up), a product's order form (`product_id`, a "Buy now" pop-up the buyer pays from) or, without any of those, a message (heading, text, image and a button). The main pop-up (`#popup`, the page's original one) is kept when it's left out; `remove_main: true` removes it. |
| `get_page` (pop-ups) | Besides `content`, also returns `popup` (the main pop-up as stored) and `popups` (every pop-up with its `href`, as `list_page_popups` gives) at the top level. |
| `create_form_from_spec` (file questions) | `kind: "file"` adds a File upload question; `max_mb` sets its largest file (default 10, at most 25), `max_files` how many the person may attach (default 1, at most 5), `file_types` the kinds it takes (`pdf`, `word`, `excel`, `powerpoint`, `image`; default all). |
| `create_form` / `update_form` (Meta event) | `settings.purpose` is the form type: `optin` (Lead), `application` (assessment or survey: SubmitApplication), `registration` (CompleteRegistration), `contact` (Contact) or `other`; without `meta_event` it sets the event to that default. `meta_event` takes any standard or custom name. In a funnel only the person's first Lead form in 24 hours sends Lead (server and Pixel); `get_form` returns both. |
| `get_form_file` | A file someone attached to a form's "File upload" question (docs/FORMS.md "File upload"): `form_id`, `submission_id` and the answer's `file.path` (or one of its `files[].path` when the question takes several) from `list_form_submissions`. Returns its `name`, `size`, `type` and a private `link` that works for 10 minutes, only after the person's own read of the response (RLS) listed the file. Read-only. |
| `create_calendar_quick` | A booking calendar in one step (name, length, hours, location, confirmation); reuses one with the same name. With `page_id` it's also put on the page. |
| `embed_calendar` | Puts a calendar on a page: `mode` `inline` (the default; a booking section), `popup` (a "Book a call" pop-up showing the calendar, large by default; `popup_id`, `popup`) or `cta` (that pop-up, opened by the page's free buttons, or the `buttons` named, as in `embed_form`). Idempotent: the pop-up already showing the calendar is updated. On a funnel page a booking goes on to the next step. |
| `embed_order_form` | Puts an order form (checkout) on a page, for an existing product or a new one-time product (`product`: name, price), with an optional order bump and upsell: `mode` `inline` (the default; an order form section), `popup` (a "Buy now" pop-up showing it; `popup_id`, `popup`) or `cta` (that pop-up, opened by the page's free buttons, or the `buttons` named, as in `embed_form`). Idempotent: the section or pop-up already showing the product is updated. Charges nothing itself. |

## Folders and websites

Anyone with Pages & funnels reads; people who can edit pages (`funnels.edit`) change folders and websites; moving
funnels between folders is admin-only (docs/FUNNELS.md "Folders" and "Websites"). `list_funnels` takes `status`
(live / draft), `folder_id` ("none" = in no folder), `search` (name, a step page's name or slug, or the domain) and
`sort` (updated, name, visitors, sales, created), and returns each funnel's folder, steps, domain and 30-day visitors,
opt-ins, opt-in rate, sales and revenue.

| Tool | What it does |
|---|---|
| `list_folders` | `kind` funnel, website, or page (with `website_id`): the folders in order with how many items each holds. |
| `create_folder` | `kind`, `name` (unique per list), `website_id` for page folders. Returns its id. |
| `rename_folder` | `folder_id`, `name`. |
| `delete_folder` | `folder_id`: the folder goes; what was in it stays, in no folder (`itemsKept`). Ask first. |
| `move_to_folder` | `kind`, `ids`, `folder_id` (null = out of any folder). Pages move between folders of their own website only. |
| `list_websites` | Websites with status, domain, page counts (live, with unpublished changes) and 30-day views; `search`, `folder_id`. |
| `get_website` | A website's pages (folder, status, `inMenu`, `isHome`, views, live and editor links), page folders, `nav`, `footer`, `theme`, domain, and `menuOrFooterChangedSincePublish`. |
| `create_website` | `name`, optional `domain_id`, `folder_id` and `page_ids` (added to the site and its menu; the first is the home page). |
| `update_website` | `name`, `domain_id` (null disconnects; the domain's root opens the site's home page), `home_page_id`, `nav` (replaces the menu: `items` [{`label`, `page_id` or `href`, `children`}], one level of sub-items, and `cta`), `footer` (`text`, `links`, `show_menu`), `theme` (`primary_color`, `style`, `logo_url`, `font`), `folder_id`. Menu, footer and look are drafts until `publish_website`. |
| `add_page_to_website` | `website_id`, `page_ids`, optional `folder_id`, `in_menu` (default true) and `menu_parent_id` (a menu item id from `get_website`, for a sub-item). |
| `remove_page_from_website` | Takes a page out of the site and its menu; the page stays. |
| `set_page_in_menu` | `website_id`, `page_id`, `in_menu`, optional `parent_item_id` and `label`. |
| `set_page_folder` | `page_id`, `folder_id` (a page folder of its website; null = top level). |
| `publish_website` | Menu, footer and look go live on every page of the site, and its pages with unpublished changes are published (`pages: false` skips them). `unpublish: true` takes the menu and footer off. Ask first. |
| `rename_funnel` | `funnel_id`, `name` (admins): renames a funnel, as Rename on the Funnels list and the funnel's page. Unique per client account, ignoring case; a linked webinar without its own event title follows. |
| `delete_funnels` | `funnel_ids`, `keep_pages`: deletes several funnels at once (admins) with their step pages (`pages_deleted`, `kept_pages`), or only the funnels with `keep_pages`; forms and automations stay. Ask first. |
| `publish_websites` / `delete_websites` | Publish or delete several websites at once (all or none); `delete_pages` deletes their pages too (funnel steps are kept). Ask first. |
| `delete_website` | Deletes the site; its pages stay (in no website), or with `delete_pages` are deleted too (funnel steps are kept). Ask first. |
| `duplicate_website` | A draft copy: "<name> (copy)" (or `name`) with a draft copy of each page ("<address>-copy"), its page folders, and its menu, footer and look pointing at the copies. No domain, not published; up to 100 pages. Returns `id`, `name`, `pages`, `url`. |
| `delete_pages` | `page_ids` (up to 200): deletes them for good, like Delete on All pages. Pages that are a funnel step are skipped and listed in `skipped`; a page in a website leaves its menu first. Returns `deleted`, `skipped`. |
| `unpublish_pages` | `page_ids` (up to 200): takes live pages offline, like Unpublish on All pages or a website's Pages tab (drafts kept). Steps of a live funnel are skipped and listed in `skipped` (unpublish the funnel instead); pages already offline are left alone. Returns `unpublished`, `skipped`. Ask first. |
| `copy_website_to_account` | `website_id`, `target_sub_account_id` (another client account of the same agency; admin of both, Pages & websites on there): a draft copy there with its pages (same addresses where free), page folders, menu, footer, look and the forms its pages show. Booking calendars and products are cleared, menu links to pages outside the site left out, and page code left out without the custom code permission there; `gaps` lists them. Returns `id`, `name`, `pages`, `forms`, `gaps`, `url`. |
| `create_page_in_website` | A new blank draft page (brand kit colour and font) in a website: `title`, optional `slug`, `folder_id`, `in_menu` (default true), `menu_parent_id` (a sub-item). |
| `update_page_settings` | A page's quick settings (the gear on a website's page rows): `title`, `slug` (the old address 308-redirects; funnel steps use `update_funnel_step_settings`), `seo_title`, `seo_description`, `seo_image`, `noindex`, `head_code` / `body_code` (custom code permission). Returns what changed. |
| `get_website_stats` | Views and unique visitors of a website's pages over `days` (default 30): totals, per day and per page. |

Funnel steps' quick actions (the step cards and step panel on a funnel's Steps tab; admins change, everyone with Pages &
funnels reads). Renaming, the address and reordering also work through `update_funnel_step`; duplicate with
`duplicate_funnel_step`; remove a step but keep its page with `remove_funnel_step`.

| Tool | What it does |
|---|---|
| `get_funnel_step` | One step: status (draft, published, unpublished_changes), `liveUrl` (connected domain first), `appUrl`, `previewUrl`, `editUrl`, 30-day views, uniques, opt-ins, sales and revenue, search and share details, whether it has its own head / body code, the forms on the page, `nextStep` and its A/B test. |
| `update_funnel_step_settings` | The settings drawer in one save: `name`, `slug` (the old address 308-redirects, the funnel's forms follow), `seo_title`, `seo_description`, `share_image`, `noindex`, `head_code`, `body_code` (custom code permission). Live once the page is published. |
| `copy_funnel_step_to_funnel` | `to_funnel_id`: a copy of the step (same name; a page step gets a new draft page with the same content at its own address) becomes the other funnel's last step; the original stays. The other funnel's forms are re-pointed. |
| `move_funnel_step_to_funnel` | `to_funnel_id` and optional `position` (1 = first): the step leaves this funnel with its page, address and stats; both funnels' forms are re-pointed. |
| `delete_funnel_step` | Removes the step and deletes its page (the address stops working). `force` after the user saw what still points at it. Ask first. |

## Page builder (page tree)

Pages built with the page builder store a tree of nodes (content version 2, docs/FUNNELS.md "Page builder"):
section › row › column › element, plus every section type as a "block" element. These tools change one node at a time,
as the person (row-level security applies); writes need the Pages & websites module. Older pages are upgraded to a tree
on their first change, and `update_page` / `update_section` keep working on tree pages (a section edit lands on its
block).

| Tool | What it does |
|---|---|
| `list_element_types` | The element library (`key`, name, category), every node type's props as JSON schema, the shared `style` and `advanced` props, which node goes inside which, and the devices. With `type`, just that element or node type (a section type gives its block props). Read-only. |
| `get_page_tree` | The page's tree (`root`), or one node with `node_id`, or a short `outline` (id, type, label, depth, hidden devices). Says whether the page was upgraded from sections, and where it lives (`place`: its funnel, with the step showing it and the funnel's pages in step order, or its website with its pages; null for neither). Read-only. |
| `set_page_look` | One section page's look, like the builder's Theme panel: `primary_color`, `style`, `font`, `heading_font`, `body_font` and the theme tokens of `set_funnel_look` (`background`, `surface`, `text_color`, `heading_color`, `muted_color`, `border_color`, `accent_2`, `button_text`, `radius`, `button_radius`; null clears one, `clear_tokens` all) and `custom_css`, the page's own CSS (a part's class is `.n-<node id>`; at most 20,000 characters; no `url()`, `@import`, `@font-face`, `<` or backslashes; `""` or null removes it). Omitted fields are kept; changes the draft. With only `page_id` it reads the look and its CSS. Drawn after the theme styles on the builder's canvas, previews and the live page alike, whether the page is stored as v1 or v2, and inside custom code sections' frames too. Never needs the custom code permission (that's only head / body code: `set_page_code`, `set_tracking`). |
| `insert_node` | Adds an element from the library (`element`, e.g. `columns-2`, `headline`, `button`, `image`, `form`, `block:hero`) or a raw `node`, or a saved section (`template_id`, copied with new ids), or a global section made from the builder's own parts (`global_id`, a linked copy), under `parent_id` (none = the page) at `index`, with optional `props`. A bare element at page level gets a section, row and column around it; one inside a row gets a column; one straight in a `tab_group` (the Tabs element, `element: "tabs"`) or an `accordion` (`element: "accordion"`; items have `title` and `open`) gets a new tab or item (at most 8 tabs, 20 items). Returns `nodeId`, the new ids `inside` it and the outline. |
| `update_node` | Changes a node's `props` (merged; null removes a key; `replace` swaps them all). With `device` (`tablet` or `mobile`) the change applies to that screen size only. An `animation` prop (`entrance`, `duration`, `delay`, `easing`, `scale`, `loop`; docs/FUNNELS.md "Animations") animates any native part; a button's `hover` (`effect`, `duration`, `color`) sets its hover effect; `style.textShadow` (none, soft, strong, glow) `style.rotate` (degrees) and `style.skewX` / `style.skewY` (slant, −45 to 45) work like other style keys; a video's `autoplay`, `loop`, `controls`, `cover` (https image) and `sticky` set its player options; a video's `border` and `glow` (true) draw a ring and a soft glow around the player in `borderColor` (#hex; unset or `"brand"` = the page's brand colour) with `borderWidth` (1–12 px, default 2), following its corner radius (the Video and Locked video blocks and sections take the same fields); `style.backgroundFixed` (true) keeps a background image still while scrolling (parallax; phones scroll it), and a picture's `zoom` (true) opens it full screen on click; a paragraph's `html` may colour words with `<span style="color:#hex">` and highlight them with `<mark style="background-color:#hex">`; a heading's `html` takes the same inline formatting (plus `<strong>`, `<em>`, `<u>`, `<s>`, `<br>`; no links or lists) and sets `text` to its plain words, and a `text` change without `html` drops the formatting; an icon element's `icon`, a list's `marker` and a button's `icon` take any of about 230 icon names (`list_element_types` with `type: "icon"` lists them); a section's, row's or column's `backgroundVideo` (https .mp4 or .webm) plays behind it. A button's `toggle` (`show`, `hide`: lists of node ids) hides and shows those parts on click instead of following its link (a part to show starts hidden). A booking block's `look` (scrollbar width / thumb / thumb on hover / track / radius, time buttons, days and the chosen day, card background / border / radius / padding / shadow, font, steps, buttons and inputs; `list_element_types` → `bookingLook` has the schema and its `.asr-bk-*` classes) styles the calendar, per device too; unset keys keep the theme-matched defaults (a thin, rounded accent-coloured scrollbar on a clear track). `css` sets the node's own CSS, nested in `.n-<id>{…}` (e.g. `& .asr-bk-times::-webkit-scrollbar-thumb { background: #b2f64d }`; at most 5,000 characters, the same safety rules as `custom_css`; `""` or null removes it), returned by `get_page_tree` as the node's `css`. Also `hidden` per device, `name` (the Layers label) and `clear_overrides` (e.g. `["style.fontSize"]` or `["look.accent"]` for that device). `detach: true` makes a copy of a global section (a node with a `globalId`, shown in `get_page_tree`'s outline) the page's own, like Detach in the builder. `hide_until_video_unlocks` (true / false; also on `insert_node` and `update_section`) keeps a part off the live page until the page's locked video unlocks for the visitor (docs/FUNNELS.md "Hide until the video unlocks"); `get_page_tree` / `get_page` show it as `hideUntilVideoUnlocks`. A Locked video block's `unlockButtonHtml` is its own Book button (HTML and CSS with `{href}`; docs/FUNNELS.md "Your own Book button"), also `update_paid_vsl_funnel`'s `player.unlock_button_html`. |
| `move_node` | Moves a node to `parent_id` (none = the page) at `index`. `node_ids` instead: moves several together in page order, like dragging the builder's selection (`index` counted without them). |
| `duplicate_node` | Copies a node and everything inside it right after itself, with new ids. `node_ids` (up to 50) copies several at once, like the builder's selection (one change; a part inside another listed one is copied with it); returns `copies` (each id → its copy's id). |
| `copy_node_style` | Copy style / Paste style: `from_node_id`'s look (its `style` and its tablet and mobile style changes) onto `to_node_ids` (up to 50) of `page_id`; their words, links and other settings stay, and style keys a target can't use are left out. `from_page_id` takes the look from a part on another page of the account. Changes the draft. Returns `look` and the changed nodes. |
| `remove_node` | Removes a node and everything inside it. `node_ids` (up to 50) removes several at once (one change, like deleting the builder's selection). |
| `list_section_templates` | The account's saved sections (templates): id, name, node type and a short outline. Read-only. |
| `save_section_template` | Saves one node of a page (`node_id`: a section, row, column, element or block) under `name` as a saved section, to copy onto pages with `insert_node` `template_id`. The page doesn't change; links to global sections inside it are dropped. Rename or delete one with `rename_section_template` / `delete_section_template`. |
| `make_node_global` | `page_id`, `node_id`, `name`: makes one node (a section, row, column, element or block) a global section, like Make global in the builder; the page's node becomes a linked copy. Copies on other pages (`insert_node` `global_id`; blocks: `update_section` `global_section_id`) stay the same: editing one and saving changes the others' drafts, and their live pages when each is published. Rename or delete with `rename_global_section` / `delete_global_section` (each page keeps its copy, unlinked). |
| `rename_section_template` | `template_id`, `name`. |
| `delete_section_template` | `template_id`: deletes the saved section. Pages it was added to keep their copies (they were never linked). Only when the user asks. |

Styles take hex colours (`#16a34a`) or `brand` (the page's main colour), sizes in px, and padding / margin as
`[top, right, bottom, left]`.

## Custom pages (docs/CUSTOM-PAGES.md "Forms from your HTML")

One call saves a whole HTML page and the forms written in it, for any AI building outside the app (Funnels module).

| Tool | What it does |
|---|---|
| `get_custom_page_guide` | How to build a custom page for ASR: forms in your own design (`data-asr-form="auto"`), steps, scores and outcomes, pop-ups, booking and checkout links, funnels, tracking, publishing. `topic` returns one part. Read-only. |
| `save_custom_page` | Creates (title, slug) or updates (`page_id`) a website / custom HTML page. Its `<form data-asr-form>` forms are created or updated from their inputs (`forms` in the reply: each input's field and contact field, warnings); `funnel_id` (+ `step_name`, `position`) adds a new page to a funnel (admins); `publish: true` makes it live (only when the person asked). Returns a 24-hour preview link, the editor and live addresses. |
| `get_page_html` | A custom HTML page's draft: its outline (sections and headings) and the whole HTML (outline only over 60,000 characters), or with `search` each place a text occurs with the HTML `around` it. Read-only. |
| `edit_page_html` | Changes part of a custom HTML page's draft with exact `find` / `replace` edits (`all` for every occurrence), in order and all or none, instead of resending the whole page. Forms in it are synced as on `save_custom_page` (`forms` in the reply). The live page changes when it's published. |
| `get_calendar_slots` | A calendar's open times by date (`time_zone`, `days`, `duration_minutes` for one of its lengths to choose from) and its booking questions with each one's `input_name`, as booking.js forms see them. Read-only. |
| `get_booking_form_snippet` | A starting `<form data-asr-booking>` for a calendar (time picker, contact inputs, its questions) and the booking.js tag, plus the plain embed address. Read-only. |

`create_website_page` and `update_website_page` sync forms the same way and return `forms` when the page has any.

## Bulk actions (Contacts, Deals, the Inbox and Members & access)

The same core functions and module checks as the bulk bars in the app, as the person (RLS). Contact tools take
`contact_ids` (up to 5,000) or a `tag` and / or `smart_list_id` (every matching contact, like "Select all matching"),
not both.

| Tool | What it does |
|---|---|
| `bulk_set_contact_owner` | `user_id` (someone on the account's team) or null to clear. Returns `matched` and `changed`. |
| `bulk_set_contact_field` | `field` (`company_name`, `source` or a custom field key) to `value`, or null to clear; checked like the contact form. |
| `bulk_set_contact_dnd` | Do not disturb `on` / off for `channels` (email, whatsapp); each change is noted on the contact. |
| `bulk_add_contacts_to_pipeline` | A new open deal in `stage_id` per contact; contacts with an open deal in that pipeline are skipped. Needs Opportunities. |
| `bulk_delete_contacts` | Deletes the contacts with their history. Admins only; destructive. |
| `create_broadcast_for_contacts` | A draft broadcast to exactly these contacts; nothing is sent. Returns its id and link. Needs Conversations. |
| `bulk_update_deals` | Up to 500 `deal_ids`: `stage_id` and / or `status` (with `lost_reason`). |
| `bulk_assign_deal_owner` / `bulk_tag_deal_contacts` / `bulk_add_deal_contacts_to_automation` | Owner (or null), a tag on the deals' contacts (`remove` to take it off), or an automation for them (each contact once). |
| `bulk_delete_deals` | Deletes the deals; the contacts stay. Destructive. |
| `bulk_update_conversations` | Up to 200 `conversation_ids`: `read`, `unread`, `close`, `reopen`, `star`, `unstar` or `assign` (with `user_id`, null for nobody). |
| `add_people_to_portal` | Courses & Community › Members & access › Add people: up to 500 `people` (`email`, `name`) given a `course_id` and / or `community_id`; new contacts are added. `send_links` emails sign-in links (at most 100). Needs Courses or Community for what's given. |

## Super admin panel

The super admin panel (`/admin`) as tools. Super admins (platform staff) and, where it says so, only the platform owner. Every
call runs as you; the database checks the role again.

| Tool | What it does |
|---|---|
| `list_all_agencies` | Every agency with its size (already listed under Agency email sending). |
| `get_platform_agency` | One agency: plan and limits, size, branding, deleted (`restorableUntil`) or paused by billing, built-in emails this month. The owner also gets its `clientAccounts` and which ones a visit covers. |
| `create_agency` | `name`, `slug` (optional), `owner_email`, `owner_phone` (both required): and `owner_name` (optional): creates the agency without you joining it, with its owner on it at once (`owner`, as `invite_agency_member` returns it). |
| `set_agency_plan` | `agency_id`, `plan`. Its limits change at once; nothing is charged. |
| `admin_update_agency` | `agency_id` and any of `name`, `logo_url`, `primary_color` (empty clears). The URL name never changes. |
| `delete_agency` / `restore_agency` | `confirm_name` must be the agency's exact name. Restorable for 7 days, then removed for good. |
| `list_owner_visits` | Your open support grants and owner visits, with when each ends. |
| `open_agency_as_owner` / `close_owner_visit` | Platform owner: open an agency (or one client account, `sub_account_id`) for 4 hours without a grant, with a `reason`; logged with you as the actor. Close one early with `visit_id`. |
| `get_platform_gst` / `save_platform_gst` | Platform owner: ASR's GST details for invoices to agencies (`gstin`, `legal_name`, `address`, `hsn_sac`, `gst_rate`, `invoice_prefix`; fields left out stay). |
| `list_agency_invoices` | Platform owner: every GST invoice ASR issued to agencies, newest first (paise). |
| `get_platform_revenue` | Platform owner: ASR's income from agencies (`range` preset, or `from` + `to`), as on super admin › Revenue. |
| `get_platform_email_usage` | Built-in emails per agency in a `month` (YYYY-MM, default this month), busiest first. |
| `send_platform_test_email` | Sends a platform email test to your own address. |
| `get_support_ai` / `set_support_ai` / `clear_support_ai` | The help chat's AI on ASR's desk: provider, model and the key's last 4 characters (never the key). Without `api_key`, `set_support_ai` changes the model only. |

## Support access

| Tool | What it does |
|---|---|
| `list_support_access` | An agency's support grants and the platform owner's visits (status active, expired or revoked), and the ASR staff it can give access to (`staff`). |
| `grant_support_access` | Agency owners and admins: `staff_user_id`, `hours` (1 to 720, default 24), optional `sub_account_id` (one client account only) and `reason`. |
| `extend_support_access` / `revoke_support_access` | `grant_id`: more `hours` from now, or end it now (also ends an owner visit). |

## Invoices, old versions and learning analytics (reads)

| Tool | What it does |
|---|---|
| `get_tax_invoice` / `get_credit_note` | One GST invoice or credit note in full (seller, buyer, place of supply, lines, taxes). Ids from `list_tax_invoices`. Needs Payments. |
| `get_agency_invoice` | One invoice from ASR to an agency: `agency_id` for your own agency (ids from `get_agency_billing`); the platform owner leaves it out. |
| `get_doc_version` / `get_sheet_version` | An old version in full (Markdown or HTML for docs; tabs and cells for sheets). Ids from `list_doc_versions` / `list_sheet_versions`. |
| `get_learning_analytics` | Courses & Community › Analytics › Overview: members, activity, average completion, 12 weeks of posts, comments and visitors, and the weekday × hour heatmap on the account's clock. |
| `get_webinar_watch_report` | A webinar's Analytics › watch time: each watcher's seconds watched, furthest point, % of the session, reached the pitch / left early, rejoins and skips, grouped into buckets, with totals. |
| `list_share_links` | The inbox's "Insert a link" list as full addresses (checkouts, booking pages, forms, published pages and webinars, trigger links); with `contact_id`, trigger links are that contact's own tracked copy. |

## Onboarding lock

A managed client account can keep its client's own logins on the Onboarding tab, Team Chat and the Library until onboarding is complete
(docs/ONBOARDING-REVAMP.md "Onboarding lock"). While it's locked, a client's own connector sees Client onboarding only
(the database refuses the rest); the agency team always sees everything.

| Tool | What it does |
|---|---|
| `get_onboarding_lock` | `lock` (`open` or `locked`), whether the account can be locked (`lockable`: managed client accounts), `lockedForClient` and when the client finished onboarding (`onboardingCompletedAt`). |
| `set_onboarding_lock` | `lock: "locked"` keeps the client on the Onboarding tab, Team Chat and the Library (needs "Edit client accounts" or "Create client accounts" at the agency); `lock: "open"` unlocks it by hand (also the team's people who edit projects there). It opens by itself once the client submits the form with every required step done. Ask first. |
| `get_onboarding_video` | An agency's onboarding video (`videoUrl`, null for none): it plays over the app the first time a client of a locked account signs in, with "Continue to onboarding" under it. Also `posterUrl` (the still before a video file plays) and `posterShown` (only video files show it), and whether client delivery is set up. |
| `set_onboarding_video` | Sets it (`video_url`: a YouTube, Vimeo, Loom or Bunny link, a public Google Drive video, or a Library video's `url` from the agency's own account via `pick_library_media`) or removes it (null or empty). Optional `poster_url`: an https image (e.g. a Library image's `url`) shown before a video file plays; left out keeps it, null or empty removes it (YouTube, Vimeo, Loom and Bunny show their own thumbnail). Needs "Client delivery setup" and client delivery started. |

## Task timing and order

Task templates in a funnel type can give each task a start day, a length and an earlier task it waits for
(docs/ONBOARDING-REVAMP.md "Task timing and order"). Launched projects keep them, and a waiting task can't be ticked
done before the task it waits for.

| Tool | What it does |
|---|---|
| `get_agency_funnel_type` | Each task also has `start_days` (0 = the day work starts), `duration_days` and `depends_on` (the name of an earlier task, or null). |
| `update_agency_funnel_type` | Takes the same three per task: `start_days` 0 to 365, `duration_days` 1 to 365, `depends_on` the name of an earlier task no other task shares. Anything else is refused with the reason. |
| `edit_project_board` | `setDone` on a task that waits for an unfinished task is refused: "Finish "X" first: this task waits for it." |

## Onboarding form: file questions and conditions

The agency's own questions in the onboarding form can take files and can be shown only for some answers
(docs/ONBOARDING-REVAMP.md "Onboarding form: file questions and conditions").

| Tool | What it does |
|---|---|
| `update_intake_form` | Own questions also take kind `file` with `accept` (`images`, `media`, `documents` or `any`) and `maxFiles` (1 to 20), and `showIf` {`field`: the key or label of a choice or tick-box question above it in the same section, `equals`: its choices (values or labels), or `true` / `false` for a tick box}. `get_intake_form` returns them. |
| `get_onboarding_form` | File questions show `accept` and `maxFiles`; their files are in `questionFiles` (id, section_key, question_key, name, mime). |
| `attach_onboarding_file` | Puts a file already in the account's Library (`upload_media` for images and videos, `upload_library_file` for documents) on a file question: `file_id`, `section_key`, `question_key`. Checks the type and the room left; the completion and steps catch up. `remove_onboarding_file` takes it off again. |

## Intake submitted alert

When a client submits their onboarding form, the team's bell rings and the agency's own address plus its alert emails
are emailed (docs/ONBOARDING-REVAMP.md "Intake submitted alert").

| Tool | What it does |
|---|---|
| `get_agency_alert_emails` | An agency's alert emails (`emails`), who always gets them too (`alwaysSentTo`: the support email, else the owners), the limit and the settings page. |
| `set_agency_alert_emails` | Agency owners: `emails` replaces the list, `add` / `remove` change single addresses (at most 10; trimmed, lower-cased, repeats dropped, invalid addresses refused). |
| `list_my_alerts` | Shows the `intake_submitted` alert ("… submitted their onboarding form", linking to the responses) to the people it was for. |

## Forms filled in from the link

A form's link can carry answers (docs/FORMS.md "Fill in from the link"), like GoHighLevel's query-string prefill:
`/f/<id>?first_name=Asha&email=asha@example.com` opens with them typed in, on the hosted link, on pages, in pop-ups
and embeds (which take the parameters of the page they are on). `packages/core/src/form-prefill.ts`.

| Tool | What it does |
|---|---|
| `get_form_prefill_link` | `link`: the form's link with the contact's merge tags (`{{contact.first_name}}`, `{{contact.email}}`, `{{contact.<custom field key>}}`) for every field the contact has a value for, to paste in an email, WhatsApp message, broadcast or automation. `fields`: each question's `param` (the link parameter that fills it; null for consent, signature, file, hidden and text blocks) and `merge_tag`. With `values` (`{param: value}`, arrays for multiple choice), also `filled_link` (those values, URL-encoded), `filled` (what the form takes) and `ignored` (values that don't fit a field: a choice it doesn't have, a date not YYYY-MM-DD, an unknown parameter). Read-only. |

## Find and delete form submissions

The form Submissions page's search and delete (docs/FORMS.md "Find and delete submissions";
`packages/core/src/form-submission-list.ts`). Read and deleted as the person (RLS).

| Tool | What it does |
|---|---|
| `find_form_submissions` | A form's responses, newest first: `q` (any answer, any case; 5+ digits also match phone numbers however they were written), `from` / `to` (`YYYY-MM-DD`, inclusive, in the account's time zone), `disqualified`, `limit` (1 to 200, default 50) and `offset`. Returns `total` and `responses` with `id`, `created_at`, `contact_id`, `disqualified` and `answers`. Read-only. |
| `delete_form_submissions` | Deletes responses of one form by `submission_ids` (up to 500) for good. Admins only ("Only the account's admins can delete responses."). Contacts stay; ids of other forms are left alone. Returns `deleted`. Ask the user first. |

## Community Phase 2: tags, rich posts, reports

docs/COMMUNITY.md "Rich posts", "Tags", "Reports" (`tools-community-feed.ts`). As the person (RLS): the Community module
reads; account admins or staff with "Moderate the community" change tags, posting rules, reports and hiding. Pass
`portal_id` for another community of the account. Members' saved posts are private: no tool.

| Tool | What it does |
|---|---|
| `list_community_tags` | A community's tags in order (`name`, `slug`, `color`, `posts`). Read-only. |
| `create_community_tag` | Adds a tag (`name`, `color`: primary, secondary, success, warning, danger, link, muted; up to 50). Idempotent by name. |
| `update_community_tag` | Renames a tag or changes its colour. |
| `delete_community_tag` | Deletes a tag; it comes off every post. Destructive. |
| `reorder_community_tags` | Puts tags in the order of `tag_ids`. |
| `set_post_tags` | Replaces a post's tags (up to 3, of its own community). |
| `create_rich_community_post` | A team post with up to 10 `images` (https), `tags` (ids or names), a `poll` (`answers`, `multiple`, `closes_at`) and a link card for the first non-video link (`link_preview: false` skips it). `post_as_user_id` (owners and admins; `list_community_team_members`) writes it as that team member. |
| `get_post_reactions` | Counts of each reaction and the total. Read-only. |
| `list_post_media` | A post's images (links) and files (name, type, size, storage path). Read-only. |
| `list_community_reports` | Reports (`status`: open, resolved, dismissed, all) with reason, note, reporter, target and whether it's hidden. Read-only. |
| `resolve_community_report` | Closes a report as `resolved` or `dismissed`. |
| `hide_community_post` / `unhide_community_post` | Hides a post from members, or shows it again. Moderators still see it. |
| `hide_community_comment` | Hides a comment (`hidden: false` shows it again). |
| `search_portal_content` | Posts and comments matching `q` and/or `tag`, optionally in one `community_id`. Read-only. |
| `get_member_poll_settings` | `memberPolls` and `blockedWords` for a community. Read-only. |
| `set_member_poll_settings` | Changes `member_polls` and/or `blocked_words` (replaces the list, up to 200). |

`delete_community_post` also removes the post's Phase 2 images and files.

## Member chat

Messages in the member portal (docs/COMMUNITY.md "Messages"; `apps/web/src/lib/mcp/tools-community-messages.ts`): the
team's side only, as the signed-in person (RLS), with the Community module. **No tool reads or sends members' private
messages.** `portal_id` (optional, from `list_member_portals`) picks the community; left out, the first.

| Tool | What it does |
|---|---|
| `get_member_chat_settings` | `enabled` (members can message each other) and `group_mode` (`everyone`, `team` or `off`: who can start group chats), and the settings page. Read-only. |
| `set_member_chat_settings` | Account admins: `enabled` and / or `group_mode`. Existing conversations and groups stay. Ask the user before turning it off. |
| `get_member_chat_stats` | Counts only: `conversations`, `groups`, `messages_7d`, `messages_30d`, `active_members_7d`, `open_reports` (one community, or all without `portal_id`). Read-only. |
| `list_member_chat_reports` | Members' reports, newest first (`status` open by default, or resolved, dismissed, all; `limit` up to 200): reason, note, who reported whom, `shared_message` only when the member chose to share it, status and resolution. Read-only. |
| `resolve_member_chat_report` | `status` resolved, dismissed or open again, with an optional `note`. Needs "Moderate the community" or account admin. |

## Client Hub

The agency's Client Hub and the client's Team Chat (docs/COMM-HUB.md; `apps/web/src/lib/mcp/tools-comm-hub.ts`).
Agency section "chat". Everything runs as the person: who may read, post, add topics, move messages and make groups is
decided by the `app.comm_*` functions. Files, edits, deletes, DMs and group changes stay in the app.

| Tool | What it does |
|---|---|
| `comm_hub_list_conversations` | `clients` (the chat of each client account the agency manages: `conversation_id`, `sub_account_id`, `name`, `mine`, `unread`, `last`), `internal_team`, `groups` and `direct_messages` (teammates, `online`, their DM's `conversation_id` once there is one), newest first. Self-managed clients aren't listed: they have no chat with the agency, so the tools below refuse them (support tickets instead: `list_support_inbox` with `management: self`). Read-only. |
| `comm_hub_list_topics` | A conversation's `topics` (`id`, `name`, `general`, `archived`, `unread`, `last_at`), its current `people` and whether you `can_post` / `can_manage_topics`. Pass `conversation_id`, or `sub_account_id` for a client's chat. Read-only. |
| `comm_hub_read_messages` | Messages of one topic (`topic_id`, default General), oldest first, up to `limit` (1–100, default 50); `before` (ISO time) for earlier ones (`more_earlier`); `thread_id` for a thread's `root` and `replies`. Each message has `author`, `text`, `at`, `replies`, `files` (with an app link) and, for the team, `moved_from` / `moved`. A finished call is a line with `call` (`from`, `to`, `status`, `seconds`). Doesn't change your unread counts. Read-only. |
| `comm_hub_post_message` | Posts `message` in a topic (default General), or as a thread reply with `parent_id` (`also_in_topic` to show it in the topic too). `@Full Name` mentions people in the conversation; `*bold*`, `_italic_`, `__underline__` and `~strike~` are shown as formatting. In a client's chat the client sees it: only when the user asks. |
| `comm_hub_create_topic` | Adds a topic (`name`, up to 40 characters). In a client's chat only the agency's team can, and the client sees it. |
| `comm_hub_move_message` | Moves `message_id` (and its thread) to `to_topic_id` in the same conversation. The team sees a note of the move; the client doesn't. |
| `comm_hub_list_groups` | The agency's private team groups: `name`, `member_user_ids`, `you_are_member`, `archived`. Read-only. |
| `comm_hub_create_group` | Agency owners: a private group (`name`, `member_user_ids` from `list_agency_team`; you're added). Clients never see it. |
| `list_call_recordings` | Recorded client calls (docs/COMM-HUB.md "Call recordings"), newest first: `id`, `sub_account_id`, `started_at`, `duration_seconds`, `participants`, `transcript_status` (`waiting`, `pending`, `processing`, `ready`, `failed`) and a `snippet`. Filters: `sub_account_id`, `from`, `to`, `search` (words said, or a name), `limit` (1–100, default 25). The agency's team on that client only. Read-only. |
| `get_call_recording_transcript` | One recording (`recording_id`) with its whole `transcript`, its `segments` (`start`, `end` in seconds, `speaker`, `text`) and participants. `transcript` is null until it's ready. Read-only. |
| `list_team_chat_webhooks` | Your Team Chat webhooks (docs/COMM-HUB.md "Webhooks") and, for agency owners, the agency's: address, filters, on or off, last delivery (`last_status_code`, `last_error`). The signing secret shows only its last 4 characters. Read-only. |
| `create_team_chat_webhook` | Sends new chat messages to `url` (public https). `scope` `personal` (default: chats you can read, never your own messages) or `agency` (owners). Filters: `client_filter_mode` `all` with `excluded_sub_account_ids`, or `selected` with `included_sub_account_ids`; `chat_types` (`client`, `internal_team`, `group`, `dm`; default `client`); `skip_own_messages`. Returns `signing_secret` once, with `signature_header` (`X-ASR-Signature`). |
| `update_team_chat_webhook` | Changes only what's passed: `enabled`, `name`, `url` and the filters above. |
| `rotate_team_chat_webhook_secret` | A new `signing_secret`, returned once; the old one stops working at once. |
| `test_team_chat_webhook` | Sends a signed `team_chat.webhook.test` ping now and returns `delivered`, `status` and `error`. Works while it's off. |
| `delete_team_chat_webhook` | Deletes it. Nothing more is sent. |

## Community engagement (docs/COMMUNITY.md "Engagement")

`apps/web/src/lib/mcp/tools-community-engagement.ts`. Every tool takes `sub_account_id` and, with several portals,
`portal_id` (the portal in view otherwise). Reads need the Community module; changes need "Moderate the community" or
managing the account, and are recorded in the activity log.

| Tool | What it does |
|---|---|
| `get_community_points_rules` / `set_community_points_rules` | What each activity earns, its daily cap and whether it's on (also `intro_post`, `module_completed`, `course_completed`, `replay_watched`); changes apply from now on (nothing is recounted). |
| `get_community_effort_only` / `set_community_effort_only` | Effort-only privacy mode, the wins channel and the notice members see. Turning it on is refused while a level step counts health numbers or money results. |
| `list_community_channel_points` / `set_community_channel_points` / `delete_community_channel_points` | Points for a post in one channel (in place of the usual post points), its daily cap, and whether that post counts as the day's check-in. |
| `list_community_point_actions` / `create_community_point_action` / `update_community_point_action` / `delete_community_point_action` / `award_community_point_action` | Custom point actions ("Shared a win", "Filled the weekly sheet") the team gives to a member, with a daily cap; `effort` marks it as effort (not a result). |
| `list_community_level_steps` / `create_community_level_step` / `update_community_level_step` / `delete_community_level_step` | Steps a member must finish to reach a level whose unlock mode is steps or both (modules, courses, lessons, channel posts, streaks, events attended, challenges, custom actions, app events). |
| `get_member_points_log` / `adjust_member_points` | A member's total and dated points log; add or take away points with a note the member sees. |
| `list_community_levels` / `create_community_level` / `update_community_level` / `delete_community_level` | The portal's levels, up to 20 (the default nine until changed; `levels` replaces them all at once), each with `unlock_mode` (points, steps or both) and an optional `required_tier_id`, and how it looks: `icon`, `badge` (one of 20 ready-made), `badge_image_url`, `description` and `reward` (left out: kept; null: cleared). Deleting a level moves later levels down one, with their steps. |
| `list_community_badges` / `create_community_badge` / `update_community_badge` / `delete_community_badge` | Badges with their criteria and threshold, and how many members hold each. A change keeps the description, icon, colour and picture it leaves out; `null` clears one. |
| `award_community_badge` / `revoke_community_badge` / `list_member_badges` | Give or take a badge; a member's badges. |
| `list_community_teams` / `create_community_team` / `update_community_team` / `delete_community_team` / `set_team_members` | Teams (houses, cohorts) and who is on them (one team per member). |
| `get_community_leaderboard` | The ranking members see: `period` week / month / all on the account's clock, `filter` group / tier / badge / team. |
| `update_community_event_live` | An event's cover, join type (link, YouTube live, place), RSVPs and limit, replay link and channel (posted once), series name. |
| `list_event_rsvps` / `list_event_attendance` | Who RSVP'd (per date) and who attended: watched the live room (2 minutes), clicked Join on a Zoom or Meet event, or was marked by the team (`source`, `marked_by`, `note`). |
| `list_event_dates` / `mark_event_attendance` / `unmark_event_attendance` | An event's past dates; mark several members as attended on one date after a call (with a note), or take a mark the team made away. |
| `list_community_challenges` / `create_community_challenge` / `update_community_challenge` / `delete_community_challenge` | Challenges (draft, published, archived); publishing needs at least one task. |
| `set_challenge_tasks` / `list_challenge_progress` | A challenge's daily tasks (ids keep members' ticks) and each member's progress. |
| `list_community_apps` / `get_community_app` | A portal's mini apps (status, placements, tiers, members and events), and one app with its code and tiers. |
| `create_community_app` / `update_community_app` / `delete_community_app` | Write a mini app (a draft; `use_starter` fills the daily check-in example): name, address, icon, HTML, CSS, JS, allowed events, placements. Changing the code bumps its version. |
| `publish_community_app` / `set_community_app_status` | Publish (needs HTML or JS), archive or back to draft. |
| `set_community_app_tiers` | Which tiers open the app (a tier or higher; none: everyone with access). |
| `list_community_app_state` / `list_community_app_events` | Members' saved state, and events with totals (filter by member, event, dates). Read-only. |
| `get_community_feed_widgets` / `set_community_feed_widgets` | The boxes on the right side of the feed, always listed in order as `right_rail` (`about`, `leaderboard`, `learning`, `groups`, `events`, `checklist`); set with `right_rail: { show: [], hide: [], order: [] }`, which leaves boxes you don't name as they are. Also the hero banner, live countdown, events carousel, the replay channel, the Recordings page and daily check-ins. The older `widgets.rail` (the whole list) still works. |
| `get_community_engagement_analytics` / `get_upgrade_funnel_analytics` | Engagement over the last days, and the upgrade funnel (locked content → Upgrade page → checkout → bought) by tier. |
| `list_community_moderation_queue` | Posts waiting for approval and open reports, oldest first. |

## Points rewards, locks and the member journey (docs/COMMUNITY.md "Points rewards", "Channel read locks", "Lesson reward locks", "Member journey")

`apps/web/src/lib/mcp/tools-community-rewards.ts`. Same arguments and rights as the engagement tools (lesson locks need
Courses edit).

| Tool | What it does |
|---|---|
| `list_point_rewards` / `create_point_reward` / `update_point_reward` / `delete_point_reward` | What a member gets at a points mark (badge, `unlock_channel`, `unlock_lesson`, `notify_team`). New rewards are given from now on; `give_to_earlier_members` also gives them, once, to members already past the mark. |
| `grant_point_reward_retroactively` | The one-time grant to every member already past a reward's mark. |
| `grant_point_reward` / `revoke_point_reward` / `list_point_reward_grants` | Give or take a reward by hand; who earned what, and how. |
| `list_content_locks` / `set_channel_read_lock` / `set_lesson_reward_lock` | Channels readable by everyone, by tiers or by a reward; lessons closed until their reward is earned. |
| `list_journey_steps` / `create_journey_step` / `update_journey_step` / `delete_journey_step` / `reorder_journey_steps` | The journey's phases and steps (automatic by a step rule, or ticked). With effort-only mode on, steps can only track effort. |
| `get_journey_progress` / `sync_journey_progress` / `mark_journey_step` / `unmark_journey_step` | Members' progress, recording newly met automatic steps, and ticking or unticking steps for a member. |

## AI agents' training

The voice Account Manager (`agency_id`) and a client account's Assistant (`sub_account_id`); docs/AI-BRAIN.md. Voice keys and who may use them are in the app only.

| Tool | What it does |
|---|---|
| `get_ai_agent_training` | What the agent is trained on, its documents, and whether it's turned on |
| `update_ai_agent_training` | Changes the fields given; `faqs` replaces the whole list |
| `add_ai_agent_document` | Adds a document as plain text (up to 100,000 characters) |
| `remove_ai_agent_document` | Takes a document out |
| `list_ai_agent_actions` | What the agents did, newest first; filter by `product` (`voice`, `assistant`, `autopilot`) |
| `list_voice_agent_calls` | Clients' calls with the Account Manager (summary, to-dos, decisions, recording) and this month's minutes per account; the agency's team only (docs/VOICE-AGENT.md) |
