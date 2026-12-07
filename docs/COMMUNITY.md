# Community and courses (member portal)

Members (contacts) use one portal per client account, at `/learn/<sub-account>`, that blends the
community and the courses, Skool-style. This page describes how it fits together.

## Spaces

- **Main community** (`communities.kind = 'general'`): one per client account, made the first time
  it's needed (the first course, an admin opening Community, or a member opening the portal). Its
  channels start as Announcements (team only), General and Wins. **Everyone with access to anything**
  (a published course or a published group) can open it. Products can also grant it directly. It
  can't be deleted or tied to a course; set it to Draft to hide it.
- **Groups** (`kind = 'group'`): any number. A group can belong to a course (`course_id`, at most one
  group per course).

## Courses and their groups

- **Every new course gets its own group** (database trigger `course_group`): same name and cover, one
  "Discussion" channel, published. Renaming the course renames the group unless the team renamed it.
- **Course access drives group access** (trigger `course_group_member` on `course_enrollments`):
  every way of granting or taking away a course (payments, order bumps, refunds with access removal,
  subscriptions and instalments ending, plan changes, automations, the team) goes through the
  enrollment, so the group follows. People the team added to a group by hand (`source = 'manual'`)
  keep it when their course access ends.
- **Linking**: in a group's Settings, pick a course (its current students join) or "No course"
  (members stay). A course without a group gets one from its Settings → Discussion group. Deleting a
  course keeps its group, unlinked.
- **Drafts**: a course's group opens with the course. While the course is a draft, its group doesn't
  show in the portal and doesn't count for signing in or for the main community.

## Locked items

`app.student_space(sub, contact)` returns the main community, every group and every course with
`access`, and for locked ones `offers`: the account's active products that grant it (the course's
products for a course and its group; products granting the group itself), cheapest first, only when
the product's payment provider is connected.

## Portal tabs

Signing in lands on the **Community** tab. The tabs are (`apps/web/src/app/learn/[subAccountId]`):

| Tab | Path | What it shows |
| --- | --- | --- |
| Community | `/learn/<sub>` | The main community's feed (channels, post box, posts), plus "Continue learning" and "Your groups". Someone with nothing open sees a pointer to Learning. |
| Groups | `/learn/<sub>/groups[/<id>]` | Every group down the side (chips on phones); open groups show their feed, locked ones the lock message and Pay buttons. |
| Learning | `/learn/<sub>/learning` | Every course as a thumbnail: open ones with progress, locked ones with a lock and the lowest price. A locked course (`/c/<id>`) shows its card, the lock message and Pay buttons. |
| Calendar | `/learn/<sub>/calendar` | Upcoming live events from the community and every group the member can open, by day on the account's clock: Join (highlighted 15 minutes before and while live), Add to Google Calendar and an `.ics` download (`/calendar/<event>/ics`). |
| Members | `/learn/<sub>/members` | Everyone in the main community, most active first: name, level, points, bio and link; search by name. With member chat on, a **Message** button by each name. |
| Chats | `/learn/<sub>/chats[/<contact>]` | Only with member chat on (below): your conversations with other members, newest first, with a count of unread ones on the tab. |
| Leaderboard | `/learn/<sub>/leaderboard?p=7d\|30d\|all` | Your level and progress, the top 20 for the period, and how many members are at each level. |
| Profile | `/learn/<sub>/account` | Your level, bio, link and email settings; subscriptions and payment plans (cancel, change plan). |

Posts open at `/learn/<sub>/community/<communityId>/p/<postId>`; the older `/community/<id>` links
redirect to the Community tab or the group. The shared pieces are in `_ui/` (`PortalShell`, `Feed`,
`Locked`, and `requirePortal`, which loads the member's home and space once per page).

## Paying from the portal

1. A Pay button links to `/learn/<sub>/buy/<product>?from=<portal path>`: the normal checkout card,
   with the member's name and email filled in (the email is fixed, so access goes to this account).
2. The checkout sends `back` with the order. `portalReturnPath` accepts only `/learn/<the product's
   own account>/...` paths (no other accounts or sites). Razorpay / Stripe come back to
   `/pay/return?order=…&back=…` (subscriptions: `?subscription=…`, and the Razorpay callback keeps
   `back`); cancelling goes straight back to the portal page.
3. `/pay/return` confirms the payment with the provider first (that grants the course, which grants
   its group), then sends the member to `back?paid=1`, which shows "Payment received".

## Polls

A team post can carry a poll (GHL Communities' polls): open **Add a poll** under the post box and type 2 to 6 answers,
one per line (up to 80 characters each, all different). Answers can't be changed after posting.

- **Members** see the answers as buttons in the feed and on the post. Picking one records their vote and shows the
  results (a bar and a percentage per answer, their own vote ticked, the number of votes). While the poll is open they
  can pick another answer or **Take back my vote**.
- **The team** sees each answer's votes and percentage on the post, and admins and moderators can **Close poll**
  (no more votes; results stay for everyone) or **Reopen poll**.
- Database: `community_posts.poll_options` (text array, set only on team posts, checked and kept as posted by the
  `poll_check` trigger) and `poll_closed_at` (the one poll column the team can change), and `community_poll_votes`
  (one row per member and post; the team reads it through RLS on the community module, nobody writes it directly).
  The portal votes and reads results only through `app.community_poll_vote(sub, contact, post, choice)` and
  `app.community_polls(sub, contact, post_ids)` (`withService` after the signed student session; members of the
  post's community only). Migrations 0384/0385. Code: `packages/core/src/community-polls.ts`.

## Member chat

Members can message each other one to one, as in GHL's and Skool's community chat. It's **off** until the team
turns on **Let members message each other** in the main community's Settings (`communities.member_chat`, the main
community only). Then members get a **Chats** tab (with an unread count) and a **Message** button by each name on the
Members page.

- Anyone who can open the main community can message anyone else who can. Losing access ends it: old conversations
  stay listed but can't be answered.
- Chats are private between the two members. **The team can't read them**: the three tables
  (`member_chats`, `member_chat_messages`, `member_blocks`) have row-level security with no policies, so only the
  server's portal functions use them, after checking the signed student session.
- **Block**: either member can block the other from the conversation. Neither can then message the other until it's
  undone (Unblock).
- Limits: messages up to 2,000 characters; 30 messages in 10 minutes and 20 new conversations a day per member.
- **Email**: when a message arrives, the other member gets "X sent you a message" from the account's own email with a
  link to the conversation. Never the message text (emails are recorded in the team's conversation with the contact).
  Not while they read the conversation in the last 10 minutes, at most one every 6 hours per conversation, and not
  when they unsubscribed or turned reply emails off.
- The page refreshes itself every few seconds while it's open.
- Audit: who started a conversation with whom and blocks (ids only, never text); messages only when deleted.

Functions (`withService`): `student_chats`, `student_chat` (opens one and marks it read), `student_send_chat`,
`student_block_member`, `student_chat_unread` (NULL while chat is off), `member_chat_notice`.

## Points and levels

Points are worked out from activity (no stored totals), so deleting a post, unliking or unticking a
lesson takes its points away (`app.community_points(sub, since)`):

| Activity | Points |
| --- | --- |
| A post | 2 |
| A comment | 1 |
| A like on your post (not your own) | 1 |
| A finished lesson | 1 |

The team's own posts and comments don't score. Levels 1 to 9 start at 0, 5, 20, 65, 155, 515, 2015,
8015 and 33015 all-time points (`app.community_level`, `LEVEL_POINTS` in core). The leaderboard and
Members only list current members (`app.portal_members`: anyone with access to a published course or
group).

## Profiles and emails

`member_profiles` holds a member's bio, link and email settings, written only through the portal
(`student_save_profile`); the team can read it (community module). Other members see the name shown
on posts (first name and last initial), level, points, bio and link, never email addresses.

**Reply emails:** when someone (a member or the team) comments on a member's post, the author gets an
email from the account's own email channel with a link to the post. Not for their own comments, not
when they turned replies off, and at most one every 30 minutes (`community_reply_notice`, then
`queue_system_email`). A failed email never fails the comment. The "announcements" setting is used by
the team's announcement emails (below).

## Notifications

A bell in the portal header shows how many notifications are new; it opens `/learn/<sub>/notifications`, and opening
that page marks them all as seen. Notifications come from the last 30 days (newest 30):

- someone commented on your post (not your own comments);
- someone (a member or the team) replied under your question on a lesson;
- the team posted in a community or group you're in;
- a new event was added in a space you're in (until it ends);
- the team approved your assignment answer or asked for changes (docs/COURSES.md "Assignments");
- someone mentioned you: `@` and your community name (first name and last initial, as shown on posts, any letter
  case) in a post or comment in a space you're in. Comments on your own posts already come as "commented on your
  post", and team posts as "posted in…", so they aren't repeated as mentions. Whole words only, so `@Priya Sx` or
  `email@Priya S.com` don't count; two members with the same shown name both get it.

They're worked out from activity, so nothing is stored per notification: a deleted comment disappears, and losing
access to a space or course removes what came from it. `member_profiles.notifications_seen_at` records when the member
last opened the list (not audited). Functions: `app.student_notifications` and `app.student_mark_notifications_read`
(withService). Reply emails (below) still go out as before.

## Events

Live calls, Q&As and meet-ups, in the main community or a group: the space's **Events** tab on the team side. People
with "Moderate the community" add, edit and delete them; everyone with the community module sees them.

- An event has a name, a start (entered on the account's clock, `sub_accounts.timezone`), a length (5 minutes to 24
  hours), an optional meeting link or place, and a description.
- Members see the events of every live space they can open, from those still running to 90 days ahead (up to 50), on the
  portal's **Calendar** tab. A link opens straight from the event; a place is shown as text. Draft spaces hide their
  events. Past events stay on the team's Events tab.
- **Reminder emails** (optional, per event): "A day before" and / or "An hour before". See "Event reminders" below.

How it works: `community_events` (tenant table, audited, `updated_at`; RLS: read with the community module, write with
`community.moderate`). The portal reads `app.student_events` (withService), which returns the account's time zone and
the events, gated by `app.community_is_member`.

### Event reminders

Ticking "A day before" or "An hour before" on an event emails the space's members a reminder (GHL community event
reminders). They go to the same people as announcement emails: members of that space (the main community: everyone
with portal access; a group or a course's group: its members or students) with an email, who haven't unsubscribed or
turned announcement emails off in their profile. Draft spaces and unpublished courses send nothing.

- "A day before" goes out between 24 and 3 hours before the start (an event added at short notice gets only the hour
  reminder); "An hour before" in the last hour. The jobs tick checks every few minutes.
- Sent from the client's own email (like webinar reminders, through `app.queue_system_email`), so it shows in the
  member's conversation. The email has the name, space, time on the account's clock, the meeting link or place, and a
  link to the portal calendar.
- Each member gets each reminder once (`community_event_reminders`, keyed by event, contact and kind). Moving an event
  to another time clears that record, so members are reminded again for the new time. Other edits don't.
- The event card on the team's Events tab shows which reminders are on.

How it works: `community_events.reminders` (`'1d'`, `'1h'`) and `origin` (the app address the event was saved from, for
the calendar link). `community_event_reminders` is a tenant table (audited on delete; RLS: read with the community
module, nobody writes it directly). The tick calls `app.community_event_reminders_due` and
`app.community_event_mark_reminder` (withService only); the `community_event_moved` trigger clears records when
`starts_at` changes.

## Admin tools (team side, `/s/<sub>/community`)

- **Community page:** the main community and every group, plus **Recent activity**: the latest 15
  posts and comments across every space (`recentCommunityActivity`), each linking to its post, with
  Delete for admins.
- **A group's Feed:** post as the team (optionally **"Also email it to members"**), and on each post Pin,
  Delete and, for the team's own posts, **Email members**. Posts that went out show "Emailed".
- **Images on team posts:** a team post can carry one image, picked from the media library (**Library**)
  or pasted as an `https://` link, with a preview before posting. It shows under the text in the team
  feed, the portal feed and the post page. Only plain `https` links are stored (`community_posts.image_url`,
  checked in the app and by a database check); the announcement email stays text only.
- **Images on member posts:** portal members can attach one image to a post (**Add image** under the post box)
  and it shows straight away; text is optional when there's an image.
  - Images only (JPG, PNG, WebP, GIF, HEIC/AVIF where the browser can read it), **up to 5 MB**; bigger files are
    refused in the browser and again on the server.
  - The browser shrinks the image first (at most 1600 px), so uploads stay well under Vercel's 4.5 MB request
    limit. The server then checks it really is an image (sharp), re-encodes it as WebP (at most 1600 px,
    orientation fixed, metadata such as GPS location removed) and stores it in the public `media` bucket at
    `<account>/community/<contact>/<random>.webp`.
  - Portal members have no Supabase session, so the server stores the file with `SUPABASE_SECRET_KEY` after
    checking the signed student session (the documented exception in CLAUDE.md). `app.community_create_post`
    (6 arguments) only accepts an image under that account's `community/` folder.
  - **Moderation:** agency staff, client-account admins and staff with **Moderate the community**
    (`community.moderate`) can delete any post or comment (feed, post page, Recent activity) and **Remove
    image** from a post (the text stays). The file is deleted from Storage when its post or image is removed,
    including when members delete their own post (`app.community_delete_own_post` returns the image address).

- **A group's Settings:** details and visibility, the course link (groups), **Who gets access** (the
  products that give it directly, which admins can remove or add, and products that give it through
  its course), channels, and Delete group.
- **Payments → a product's Access:** what buying it gives: a course (which brings its group) and/or a
  community or group (`setProductAccess`; only this account's courses and communities). The product
  list shows "Gives: …". A product gives at most one community or group directly; changes apply to new
  buyers, and people who already bought keep what they have.

**Announcement emails** (`app.community_announce(post, origin)`, admins only, once per post, team posts
only, the community must be live): the post goes out as an email **broadcast** (it shows under
Broadcasts with its delivery counts and is sent by the broadcasts runner, so the unsubscribe link,
skipping unsubscribed contacts and the plan's email limits all apply). The subject is the post's title
(or "<community>: a new announcement") and the body ends with a link to the post in the portal. It
goes to `app.community_audience(community)`: the main community's members (`portal_members`), or a
group's active members and its course's students, who have an email address, haven't unsubscribed and
haven't turned announcement emails off. `community_posts.broadcast_id` records the broadcast.

## Database functions (portal, `withService` after the signed session)

`student_space`, `student_communities` (what the member can open), `student_leaderboard`,
`student_members`, `student_events`, `student_chats`, `student_chat`, `student_send_chat`, `student_block_member`, `student_chat_unread`, `member_chat_notice`, `student_notifications`, `student_mark_notifications_read`, `student_profile`, `student_save_profile`, `community_reply_notice` (also called by
the team's comment action after the RLS insert), `community_feed` / `community_post`
/ `community_create_post` / `community_add_comment` / `community_toggle_like` / `community_delete_own`
(all gated by `community_is_member`), `ensure_general_community`. Staff use the tables under RLS
(`community` module; admins manage).
