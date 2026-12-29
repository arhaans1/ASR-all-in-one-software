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

## Publishing

A new space is a Draft. The page header's **Publish** / **Unpublish** button (admins; `setCommunityStatus`,
`publishCommunityAction`) is the only place that changes it, so a section's own save (**Save details**, **Save course
link**, **Save joining**, **Save post approval**, **Save member chat**) never touches the status: `updateCommunity` only
sets `status` when it's passed (MCP `update_community` still takes `status`). Before, the status sat in Details next to
four other Save buttons and was only saved by Details' own, so publishing from another section silently stayed Draft.

## Member counts

The team's own portal access (`community_members.source = 'team'`, docs/COURSES.md "Team in the portal") isn't a
member. Admin lists count members without the team and show the team apart (`listCommunities` returns `members` and
`team`; the Community tab shows "3 members · 2 team", and a group's Members tab notes how many of the team can open it,
`communityTeamCount`). The portal's count (`app.community_member_count`) is everyone who can open the space, team
included. A course's students are synced into its group's members (source `course`), so both sides count them.

## Members tab

The portal's Members tab lists the team too, like Skool (1157): everyone who can open the main community, students and
the team's own portal access (`community_members` / `course_enrollments` source `team`, or a contact linked to someone
on the team, `contacts.team_user_id`), the team with the **Team** badge (`RoleBadge`, in the portal's own word for the
team: Branding → "What you call your team", `portalWords().TeamBadge`). `app.portal_people(sub)` is that one list, with a
`team` flag; the tab, its search, the header search's people (`app.student_search`, `members[].team`) and the main
community's count (`app.community_member_count`: the About card's members and `student_space`) all read it, so the Members
tab's count and the About card always agree. The team's Community tab shows the same people split ("3 members · 2 team").

### The directory (1158, 1159, 1161, 1162)

Laid out like Skool's (`apps/web/src/app/learn/[subAccountId]/members/page.tsx`, `PortalShell wide`): one column of
member rows, about 60% of the page (`max-w-[1100px]`), with the About card (360px) on its right; on phones the rows
fill the screen, one under another, with the About card below them:

- **Chips** above the list: **Members N** (everyone), **Admins N** (owners, admins, moderators and the team's portal
  access; the team's own word from Branding when the account set one) and **Online N** (a portal page in the last 5
  minutes); the active chip is filled in the brand colour. On phones they scroll sideways (`ScrollRow`, with its swipe
  hint). `?f=admins|online` (`?f=team` from older links still works).
- **Search** (name, @handle, headline or location; `?q=`) and **Sort**: Recently active (default), Newest (joined) or A–Z (`?sort=`).
  30 a page with Previous / Next (`?page=`).
- **A list of rows** in one white box (12px radius) with hairline dividers between rows, never a grid. Each row: 44px
  avatar (their **photo**, else initials) with a green dot when online and their level (members
  only: the team earns no points); the **full name** in bold ("Google Reviewer") with a role pill (**Owner**, **Admin**,
  **Moderator** outlined; the team is **Admin** unless the account named its team) and "(you)"; the grey **@handle**;
  their **headline** and bio (one line each; the bio takes two on phones); then stacked rows with icons: **Online now**
  or **Active 2h ago**, **Joined 14 Dec 2026** and their **location** (only when they gave one). **Chat** sits at the top
  right of the row (**Edit profile** on your own), at its own width, so its label is never cut short
  (`MemberRowAction`). The photo and the name open their profile (the name's link covers the whole row). With member chat off, Chat still shows and says "Chat isn't turned on in this
  community yet" when tapped (`ChatButton`, `_ui/member-actions.tsx`). For the team (their own portal profile, or
  Preview as member) the note adds **Turn on member chat**, a link to Courses & Community → Settings → Member chat
  (`/s/<sub>/learning/settings#member-chat`; on the account's own portal domain, at the app's address), and stays open
  while hovered; members only see the note (`chatSettingsHref`, `lib/learn.ts`).
- **Profile page** `/learn/<sub>/members/<contact>` (`members/[contactId]/page.tsx`): 96px photo, full name and role,
  @handle, **Chat** (filled, or **Edit profile** on your own), their **headline**, last active, joined and location; a row
  of numbers (level and points for members, posts, comments, likes received); an **About** section with their bio and
  **links** (each opens in a new tab), shown only when one of them is filled (on your own page, empty, it says where to
  add them); **Recent posts** (the 10 latest, each opening
  the post); and on the right **Communities** (the main community and groups) and **Courses**. A member sees only the
  groups and courses they're in too, and posts in communities they can open; their own page shows all of theirs.
- **About card** on the right on wide screens, below the list on phones (`CommunityAboutCard`, shared with the Community
  tab): the main community's cover, the **business name the header shows** with the business address under it
  (Settings → Account; nothing without one), the description, and **Members / Online / Admins**, the same numbers as
  the chips.
- **Headline and links** (1162): My profile → **Headline** (one line, up to 80 characters) and **Links** (up to 5 web
  addresses; "instagram.com/me" gets https://, anything else is refused with its own message, repeats are dropped).
  `app.student_save_about` (`saveStudentAbout`) keeps only http(s) addresses up to 300 characters and also sets the old
  single `link` to the first; a profile saved before 1162 reads its `link` as its one link (`app.member_links`).
- **Search** (`members/search.tsx`) filters as they type (after a 300 ms pause) or on Enter, keeping the chip and sort and going
  back to page 1 (`?q=`); while searching, the page heading counts the matches.
- Empty states: "No members yet", "No one is online right now", "No one matches "…"" with **Clear search**.
- **Photos**: My profile → **Photo** → Upload / Change / Remove. Members have no Supabase session, so the server checks
  the signed session, then the file (images only, up to 5 MB), crops it to a 400px WebP square (`compressAvatarImage`)
  and keeps it in the public `media` bucket under `<account>/community/<contact>/avatar-<id>.webp` with the server key
  (the same exception as community images, CLAUDE.md); `app.student_save_avatar` only takes an address in that person's
  own folder, and returns the photo it replaced, which the server removes (as it removes the new file if saving fails).

Names: the Members tab and profile pages show `app.member_full_name` (the team's name from their app login, a member's
first and last name). Posts, comments, the leaderboard and chats keep the short `app.member_display_name` ("Google R").

Data: `app.member_directory` (internal) over `app.portal_directory(sub)`: each person's role (`app.community_role` in the
main community, else `team` for the team), full name, @handle (the full name in lower case with dashes and 4 characters
of the contact id), points, bio, link, `member_profiles.headline` and `links`, `member_profiles.location`, `member_profiles.avatar_url`, joined (first active
enrollment or community membership) and last active (the newer of `member_profiles.last_active_at` and
`portal_visits.last_at`). Counts: `members`, `admins` (and `team`, the same number, for older callers), `online`.
`app.student_portal_visit` stamps `last_active_at` on every portal page (at most once a minute), the team included;
`portal_visits` stays members-only. The portal calls `app.student_member_directory` and `app.student_member` (the card
plus `app.member_profile_details`: shared communities and courses, recent posts, post / comment / like counts) with
`app_service` after the signed session (`studentMemberDirectory`, `studentMember`); members set their location on My
profile (`app.student_save_location`, `saveStudentLocation`; up to 80 characters), their headline and links
(`app.student_save_about`, `saveStudentAbout`) and their photo
(`app.student_save_avatar`, `saveAvatarAction`). The team reads the same list with `app.team_member_directory` and one
profile with `app.team_member` (Courses or Community; MCP `list_portal_members` and `get_portal_member`, which shows every
group, course and post of theirs).

Students only, on purpose (`app.portal_members`, which leaves out source `team`, unchanged):

- the leaderboard and its "how many at each level" (`app.student_leaderboard`), so the team never ranks;
- announcement emails (`app.community_audience`);
- "Reached a community level" automations (`app.run_level_reached_triggers`);
- the public About page's member count (`app.portal_about`, which also leaves out contacts linked to the team): what a
  signed-out visitor sees is customers, not staff;
- analytics, the Members table and Progress (docs/COURSES.md "Team in the portal").

Tests: `packages/db/test/team-portal.test.ts`, e2e `apps/e2e/tests/248-portal-members-team.spec.ts` and
`252-portal-members-directory.spec.ts` (chips, counts, search, sort, profile, Chat, screenshots at 1440 and 390).

## Banner

Every space can have a cover image (`communities.cover_image_url`, an https link; a course's group starts with the course's
cover). Settings → Details has **Cover image** (formerly "Banner image"; saved with **Save details**) with **Upload** (into
the Library's "LMS banners" folder, as the person) and **Add from Library**; `updateCommunity` takes `coverImageUrl` (""
removes it, left out keeps it). The portal shows it across the top of the main community (`app.community_feed` returns
`community.cover_image_url`, 0943) and of a group (the groups list already had it), cropped to its middle band, and on
the main community's About card at 16:9 (docs/COURSES.md "Community cover image"); nothing shows across the top without
one, and the About card falls back to the brand gradient. Recommended size 1600 × 900. MCP: `cover_image_url` on
`create_community` and `update_community`; `list_communities` and both tools return `coverImageUrl`.

## Group icon

The main community and every group can have a square icon too (`communities.icon_url`, 0952: https, at most 1,000
characters, checked by the table). Settings → Details has **Icon** under the cover image (Upload, Add from Library or a link;
**Save details**). The portal shows it beside the group's name at the top of the group, and as the group's small image in
the groups list and "Your groups" (else the banner, else the coloured square with the people icon). `app.community_feed`
returns `community.icon_url` and `app.student_space` returns each group's and the main community's `icon_url` (0953).
`updateCommunity` takes `iconUrl` ("" removes it, left out keeps it). About 280 × 280 works best. MCP: `icon_url` on
`create_community` / `update_community`; both return `iconUrl`, as does `list_communities`.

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
- **Courses in a group**: a group can also give other courses to its members (everyone in it, at a level, or
  shown with its price); group access follows membership. See docs/COURSES.md "Courses in a group".
- **Drafts**: a course's group opens with the course. While the course is a draft, its group doesn't
  show in the portal and doesn't count for signing in or for the main community.

## Adding members

Adding a member by email (Members tab, or MCP `add_community_member`) emails them a 7-day sign-in link to the portal
unless "Send them a sign-in link" is unticked; **Send sign-in link** in the list (MCP `send_portal_link`) sends a
fresh one. Nothing is sent while the community, or a group's course, is a draft. See docs/COURSES.md "Inviting
students".

## Locked items

`app.student_space(sub, contact)` returns the main community, every group and every course with
`access`, and for locked ones `offers`: the account's active products that grant it (the course's
products for a course and its group; products granting the group itself), cheapest first, only when
the product's payment provider is connected.

## Portal shell

The portal's frame (`_ui/shell.tsx`, `shell-client.tsx`), desktop and phones built together. URLs are unchanged.

**Desktop (1024 px and up):** a sticky top bar with the logo (40–48 px; `logo_dark_url` only on a dark theme) and name,
the tabs **Feed** (`/`), **Courses** (`/learning`), **Events** (`/calendar`), **Leaderboard** (`/leaderboard`) and the
admin's menu tabs (two shown when they fit, the rest under **More**), the active tab a `primary-soft` pill, then search, the bell with
its count and the avatar menu (My profile, Install app, Sign out). Under it three columns:

- **Left sidebar** (a card, 254 px, collapsible; remembered in `localStorage` `asr_portal_sidebar`; both menus can be
  styled: docs/PORTAL-THEME.md "Menu styling"): Create post, Feed with the
  main community's channels, Messages (with unread), Members, the **Groups** (the open group expands to its channels with
  unread counts; locked groups shown with a lock that opens their Upgrade page), the sidebar links and the promo card.
- **Centre** (680 px): the page.
- **Right rail** (300 px, streamed): see "Right rail" below. Pages that don't pass `rail` use the full width.
- **Preview as member** (the eye, for the team only): docs/COURSES.md "Preview as member".

**Phones and tablets (below 1024 px):** a top bar (menu button, logo 32 px+, bell, avatar), bottom tabs (Feed, Courses,
Events, Leaderboard, More) above the safe area, and a drawer from the left holding the sidebar (focus trapped, Escape
closes). The rail's widgets stack under the page; on the feed the leaderboard is a short card near the top instead
(`_ui/phone-leaderboard.tsx`: this week's top three and View all). Tap targets are 44 px.

Paths: `/learn/<sub>` (Feed, `?c=<channel>` opens a channel; the older `?ch=` still works), `/groups/<id>` and
`/groups/<id>?c=<channel>` or `/groups/<id>/c/<channel>`, `/learning`, `/calendar`, `/members`, `/chats`,
`/leaderboard`, `/account`, `/search`. Posts open at `/community/<communityId>/p/<postId>`.

### Right rail

The boxes, in their default order: `about` (About this community), `leaderboard`, `learning` (Continue learning),
`groups` (Your groups), `events` (Upcoming events) and `checklist` (Getting started). The team puts them in its own order
and hides any in **Engagement → Feed widgets → Right rail** (over MCP: `get_community_feed_widgets` lists them as `right_rail`, and
`set_community_feed_widgets` takes `right_rail: { show, hide, order }`, changing only the boxes named); it's saved as
`community_engagement_settings.widgets.rail` (`[{ key, show }]`) and read by `railItems` (`packages/core/src/community-rail.ts`),
which adds boxes that aren't in the saved list at the end, shown. A box with nothing in it (no groups yet) doesn't show.
Pages other than the feed have only the leaderboard and events, in the same order. The leaderboard box shows the top 10
for all time, this month or this week with photos, level badges, points and medals, and the member's own place under it
when they aren't in it.

## Tiers

Ordered levels of membership per portal (`community_tiers`, rank 1 lowest). A tier adds groups
(`community_tier_groups`) and courses (`community_tier_courses`); **a higher tier includes every lower tier's**. A
member's tiers are `community_member_tiers` rows (source `purchase`, `subscription` or `manual`); their tier is the
highest active one. A product gives a tier with `product_tier_access`.

One decision point: `app.tier_access(portal, contact)` returns the groups and courses the member's tier gives;
`app.sync_member_tier` makes them real memberships and enrollments with source `tier` and removes the `tier` ones the
tier no longer gives. Nothing another purchase, enrollment or the team gave is touched.

- A purchase of a tier product grants the tier (trigger on `orders`); a subscription's status keeps it or ends it.
- **Downgrade or partial refund:** the member keeps the lower tier and loses only what the higher tier alone gave.
- **Full refund:** the tier grant ends and the member loses the whole portal community, unless another valid purchase or
  enrollment gives it. Their posts stay. Refunds of products without a tier behave as before.
- The team, admins and moderators see everything.

Badges (`app.student_tier_badges`) show on post cards, comments, the members directory and profiles, the leaderboard
and chats. Admin: Design → Tiers (drag to reorder, badge preview, groups and courses, products, Change a member's tier).

## Channels

A channel can have one emoji (`community_channels.emoji`, 0952: 1 to 16 characters in the table; `channelEmoji` in core
accepts exactly one emoji, with skin tones and joined emoji). The portal shows it instead of the `#` before the
channel's name in the channel pills and on posts. Settings → Channels has an emoji box before each name (empty shows `#`);
`saveChannel` takes `emoji` ("" removes it, left out keeps it). New communities' channels start without one. MCP: each
channel in `create_community` / `update_community` takes `emoji`; the tools return it.

Phase 1 adds (1441): `description` (up to 300), `icon` (a Lucide name, shown before the emoji), `posting_rule`
(`all`, `tier` with `post_tier_ids`, or `team`; `team_only` is kept in step), `read_only` with `read_only_note` (nobody
posts or comments, the team included) and `pinned_post_id` (one of its own posts, shown at its top). The database
refuses posts and comments that break the rule (`app.check_channel_post`: "This channel is read-only." / "You can't
post in this channel.").

**Unread** = posts by others after the member's last read (`community_channel_reads`); opening a channel (or the All
view) marks it read. Muted channels (`community_channel_mutes`) show no count. The channel header has the icon, name and
description, Mute, and an Info panel (description, member count and people).

## Locked groups

`communities.locked_visibility`: `show` (default) lists a group the member can't open with a lock; it opens the group's
Upgrade page, never its posts, channels or members. `hide` leaves it out of every list and its address is not found for
that member. This is enforced in the database functions (`app.student_space`, `app.community_feed_page`,
`app.space_channels`, `app.student_upgrade_page`), not only the UI.

## Upgrade pages

`community_upgrade_pages`: one per group, plus a default (no group). Content (`parseUpgradeContent` in
`packages/core/src/upgrade-page.ts`): hero (eyebrow, title, subtitle, image), what's-inside cards (Lucide icon, title,
text), a video (YouTube, Vimeo or Bunny), member stories and **one** button: `checkout` →
`/learn/<portal>/buy/<product>?from=…` (a product on sale in the account), `booking` → the calendar's public booking
page, or `whatsapp` → `https://wa.me/<n>?text=…`. Optional HTML and CSS replace the cards and stories, cleaned strictly
(`upgrade-page-html.ts`: no scripts, forms, iframes, event handlers, outside styles or fixed positioning) and shown in a
shadow root. A group without a page uses the default one, or one made from the group (name, description, courses and
the cheapest offer). Made by AI through MCP or Design → Upgrade pages, not the page builder.

## Design and drafts

Courses & Community → **Design** (account admins): theme and menu styling (docs/PORTAL-THEME.md), menu tabs, sidebar links and promo
card, tiers, channels, locked groups and Upgrade pages. Every one of these is **structural**: saving keeps it in
`portal_drafts` (one row per item key: `theme`, `menu_tabs`, `sidebar_links`, `sidebar_promo`, `tiers`,
`channels:<community>`, `group:<community>`, `upgrade:<community|default>`), and members see only the published state.
The tab shows **Draft — unpublished changes** with each change, Publish / Discard for each or all, and the theme preview.
Publishing (`publishCommunityDraft`) applies them in one transaction (tiers first), deletes the drafts and re-syncs
tier access; the audit trigger logs publish and discard with whoever did it.

MCP structural writes answer `{draft: true, unpublished_changes: [...], next: "Call publish_community_draft to make these
live, after the <agency|client admin> approves."}`: on an agency connection the agency approves and publishes; on the
client account's own connection the client admin approves through their AI tool. Routine items apply at once: scheduled
posts, a product's tier, a member's tier. The older tools and forms (Branding, Settings → Channels,
`set_portal_branding`, `update_community`) still change the portal directly, and community Publish / Unpublish works as
before.

## Paying from the portal

1. A Pay button links to `/learn/<sub>/buy/<product>?from=<portal path>`: the normal checkout card,
   with the member's name and email filled in (the email is fixed, so access goes to this account).
2. The checkout sends `back` with the order. `portalReturnPath` accepts only `/learn/<the product's
   own account>/...` paths (no other accounts or sites). Razorpay / Stripe come back to
   `/pay/return?order=…&back=…` (subscriptions: `?subscription=…`, and the Razorpay callback keeps
   `back`); cancelling goes straight back to the portal page.
3. `/pay/return` confirms the payment with the provider first (that grants the course, which grants
   its group), then sends the member to `back?paid=1`, which shows "Payment received".

## Scheduled posts

The team can write a post now and have it go live later (GHL's scheduled community posts). In a space's Feed, open
**Post later** under the post box and pick the date and time on the account's clock; **Post as team** then saves it
instead of posting.

- It waits in `community_scheduled_posts` (migrations 0601 / 0602), which only the team sees: the Community module,
  like posts. Members see nothing until its time, so none of the portal's functions change.
- The jobs tick (every minute) turns each due one into a normal team post by its author, with its title, image and
  poll (`app.community_publish_due`, for the jobs runner only). Bells, mentions and feeds pick it up from then.
- While the account's Community feature is locked or hidden, scheduled posts wait, and post once it's back on
  (docs/HIERARCHY.md). Event reminders wait too.
- The Feed lists them under **Scheduled**, soonest first, with **Move** (a new time), **Post now** (posts it at once:
  owners and admins keep its author, anyone else becomes it) and **Delete**. Authors manage their own; admins and
  moderators manage anyone's. Only owners and admins can change who it's by (see "Post as and changing authors").
- A time has to be at least a minute ahead and within a year.
- Scheduling doesn't email anyone. To email it, use **Email members** on the post once it's live.

Since 0603, posts, comments, likes and poll votes must belong to the same account as their community (or post). Before
that, the database only checked the account written on the row.

## Post as and changing authors

Owners and admins of a client account (`app.can_manage_sub_account`: the account's owners and admins, the agency's
owners, admins and managers, and support access) with the Community module can write as anyone on the account's team,
and change who team posts are by (migration 1496). Moderators and the rest of the team always post as themselves;
members never can.

- **Post as**: the Feed's post box, comments and replies on a post's page, and scheduled posts get a **Post as**
  picker (default: you). The post shows that team member's name, avatar and Team badge in the portal, as if they had
  written it (the same avatar and badge as any team post); posts with images or polls, scheduled posts, comments and replies all work. Everything else (bells,
  emails, mentions) is as for any team post. The database's extra insert policies (`community_posts_insert_as`,
  `community_comments_insert_as`, `community_scheduled_posts_insert_as`) allow another author only through
  `app.community_can_post_as` (the person can manage the account, has Community, and the author is on its team:
  `app.is_account_person`). A scheduled post's author changes only the same way (`author_guard` trigger).
- **Change author**: a team post's or comment's menu (and each scheduled post) has **Change author**
  (`app.community_change_author`). Only the author changes: text, images, date, pin and its channel, likes, comments
  and replies, and the schedule stay. Members' own posts and comments can't change author.
- **Transfer posts** (community Settings → Transfer posts; `app.community_transfer_posts`): pick **From** (anyone who
  wrote something, people who left the team included) and **To** (on the team), the whole account or one community or
  group, and **Preview** for the exact number of posts, comments and replies, and scheduled posts; **Transfer posts**
  then moves them all in one go.
- **New owner prompt**: when the account gets a new owner (in the last 30 days, and someone else on the team has
  written something), owners and admins see "Move posts written by your team to <name>?" on the Community pages. It
  opens Transfer posts with them as **To**; **Not now** hides it on that device.
- An author change never notifies anyone, posts nothing again, and gives or takes no points or level progress (team
  authors earn no points; points and notifications only follow new posts and comments).
- Every change is in the account's activity log: one entry per post, comment or scheduled post ("Author: A → B"),
  and one per transfer ("A → B: 3 posts, 2 comments and replies, 1 scheduled post (whole account)"), with who did it
  and when.
- MCP: `post_as_user_id` on `create_community_post`, `create_rich_community_post` and `comment_on_community_post`;
  `list_community_team_members`, `change_community_post_author` and `transfer_community_posts` (preview by default)
  (docs/MCP-TOOLS.md "Post as and changing authors").

## Joining groups

A group without a course can let portal members in by themselves (GHL / Skool "membership questions"). In the group's
Settings → **Joining**, pick who can join:

- **Only people you add, or who buy it** (the default, as before).
- **Any member: they join with one click.** The locked group in the portal's Groups shows **Join group**.
- **Any member can ask; you approve.** Up to 3 questions (one per line, each under 200 characters); the portal shows
  them with **Ask to join**, and every answer is needed (up to 1000 characters). While it waits they see "Request
  sent" with **Cancel my request**. The group's Members tab lists **Asking to join (N)** with the answers, and admins
  and moderators **Approve** (`app.community_approve_join`: they become a member, source `join`) or **Decline** (they
  can ask again).

Details:

- "Members" here means people signed in to the portal, so with access to at least one published course or group.
- Someone the team removed from the group can't come back this way (they see the usual locked page).
- With joining on, the join panel replaces the group's Pay buttons in the portal.
- A course's group comes with the course, so it can't be opened; tying a group to a course closes it again and
  clears waiting requests. The main community already includes everyone with access; its own Joining setting is for
  people who aren't members yet, from the portal's About page (see "About page" in docs/COURSES.md).
- Requests live in `community_join_requests` (migrations 0606 / 0607), written only by the portal's server functions
  (`app.student_join_info`, `app.student_join_group`, `app.student_cancel_join`, all `app_service`). The team reads them
  under RLS (the Community module) and declines with a delete under RLS (admins and moderators). The questions are
  saved with each request, so later edits don't change what someone answered.

## Post approval

A community or group can check members' posts before anyone sees them (GHL / Skool "post approval"). Turn on
**Check members' posts before they go up** in the space's Settings (admins). Each space has its own switch.

- A member's new post then waits in `community_pending_posts` (migrations 0604 / 0605) instead of going up. The portal
  says "Sent. The team checks posts here first…", shows a note under the post box, and lists the member's own waiting
  posts above the feed as **Waiting for approval**, each with **Delete**. Nobody else in the portal sees them.
- The team's Feed shows **Waiting for approval (N)**, oldest first. Admins and moderators (`community.moderate`)
  **Approve** (`app.community_approve_post`: it goes up as the member's post, dated when it's approved, so it lands at
  the top) or **Decline** (deleted; the member isn't told). A member's image goes with a declined or deleted post.
- Only approved posts are real posts, so feeds, points, mentions and the bell are unchanged: they see a post only
  once it's approved.
- Approving fails, with a note to decline instead, when the member can't post there any more (they lost access, or
  the channel is team only now).
- Comments and the team's own posts aren't checked. A member can have up to 20 posts waiting per space.
- Turning it off lets new posts straight through; posts already waiting stay until someone approves or declines them.
- Writes come only from the portal's server functions (`app.community_submit_post`, `app.student_pending_posts`,
  `app.community_delete_own_pending`, all `app_service`); the older `app.community_create_post` refuses in a space
  that checks posts. The team reads pending posts under RLS (the Community module) and declines them as a delete
  under RLS (admins and moderators); nobody signed in can add or change them.

## Editing your posts and comments

Members fix their own posts and comments in the portal (GHL / Skool "edit post").

- On a post's page, the author's own post has **Edit my post**: the title and text turn into a form (**Save** /
  **Cancel**). The image stays as it is; to change it, delete the post and post again. The same limits as posting
  apply: title up to 200 characters, text up to 10,000, and the text may be empty only when the post has an image.
- Their own comments have **Edit** next to **Delete** (up to 5,000 characters, not empty).
- Once the title or text really changes, the post or comment shows **· Edited** next to its time, in the feed and on
  the post's page (`edited_at` on `community_posts` and `community_comments`, migration 1151). Saving the same text
  doesn't mark it. Likes, comments and pins don't count as edits, and the post keeps its place in the feed.
- Editing is off in a space that checks members' posts first ("Post approval"): an edit would skip that check, so the
  button isn't shown and the server refuses ("Delete it and post again instead"). It's also off once the member can't
  see the space any more, or the post's channel became team only.
- Edits don't send notifications, points or mention alerts again.
- Writes come only from the portal's server functions after the signed session (`app.community_edit_own_post`,
  `app.community_edit_own_comment`, both `app_service`; each checks the author and `community_is_member`).
  `app.community_post` also returns `can_edit` for the post page. The team edits nothing of members' (moderators can
  still delete).

## Links and videos in posts

Web addresses that members and the team write become links (GHL / Skool "links in posts"), and a post's video link
plays right under it.

- `http://`, `https://` and `www.` addresses in posts, comments and replies, lesson comments, member chat and event
  descriptions open in a new tab. `www.` addresses get `https://`. Sentence punctuation after an address (a full stop,
  comma, closing quote, or a bracket the address didn't open) stays outside the link. Other schemes (`mailto:`,
  `javascript:`) and hosts without a dot stay plain text. Links carry `rel="noopener noreferrer nofollow ugc"`.
- The text is stored exactly as written; links are drawn when the page shows it (`textParts` in
  `packages/core/src/post-links.ts`, `LinkedText` in `apps/web/src/components/linked-text.tsx`). Nothing is fetched
  from the linked site (no link previews), so posting a link sends no request anywhere.
- **Videos:** the first YouTube, Vimeo, Loom or Bunny link in a post plays under it on the post's page, in the same
  player as course lessons (`firstVideoLink`, `PostVideo`). In the feed the card shows YouTube's thumbnail (a dark
  frame for the others) with a play button; the card opens the post. A post with an image shows the image in the feed
  instead. Video files and Google Drive links stay plain links.
- In the feed, a post's text stays plain (the whole card is a link to the post); its links work on the post's page.
  The team's feed and post page show links too, and the team's post page plays the video under the post as well.

## Likes on comments

Members like comments as well as posts (GHL / Skool "like a comment"). Under each comment on a post's page there's a
heart: **Like** while nobody has liked it, then the number of likes; it turns red for the member who liked it, and a
second tap takes the like back.

- A like on your comment is a point, like a like on your post (not your own; taking it back takes the point away).
- `community_comment_likes` (migration 1152) holds one like per member and comment, and `community_comments.like_count`
  is kept in step by a trigger. Likes go with the comment when it's deleted, and move to the kept contact when contacts
  are merged.
- Writes come only from the portal's `app.community_toggle_comment_like` (`app_service`, after the signed session;
  checks `community_is_member`). The team reads likes under RLS (the Community module); nobody signed in adds or
  removes them. `app.community_post` returns `like_count` and `liked` for each comment.

## Replies to comments

Members and the team reply under a comment, not only on the post (GHL / Skool threaded comments). Each comment on a
post's page in the portal has **Reply**, which opens a box under that comment's thread; replies show indented under
it, oldest first. Threads are one level deep: replying to a reply adds to the same thread, and the box starts with
`@Name ` so the person answered still gets a notification. On the team's post page each comment has a **Reply** box
too, and the MCP tool `comment_on_community_post` takes `reply_to_comment_id`.

- A reply is a comment with `community_comments.parent_id` (migration 1153): it counts as a comment everywhere (the
  post's comment count, points, likes, editing, deleting). Deleting a comment removes its replies (the foreign key),
  so a member deleting their comment is asked to confirm that.
- The `thread` trigger (`app.community_comment_thread`, before insert) keeps a reply on the answered comment's post
  and account and moves a reply to a reply up to the top-level comment, whoever writes it (members or the team).
- Members reply only through `app.community_reply_comment` (`app_service`, after the signed session; checks
  `community_is_member`); the team inserts under RLS as for any comment. `app.community_post` returns each comment's
  `parent_id`.
- **Emails:** a reply emails the member whose comment was answered ("… replied to your comment"); when they wrote the
  reply themselves, or a team member wrote the comment, it goes to the post's author as for any comment.
- **Bell:** "replied to your comment", for replies under a member's comment on someone else's post (on their own
  post it already comes as "commented on your post"), and not repeated as a mention.

## Following posts

Members follow posts to hear about new comments (Skool's "Follow"). On a post's page in the portal, under the post,
**Follow** turns it on and **Unfollow** off. Commenting on a post follows it too, from that comment on, unless the
member chose Unfollow there. Their own posts need no button: comments there already come as "commented on your post".

- The bell shows one item per followed post: the latest comment and how many came in ("Asha I and 2 others commented
  on …"), from the last 30 days and only after the member started following. Replies under their comment and mentions
  of them come as their own items, not again here. No emails (the reply email is unchanged).
- `community_post_follows` (migration 1154) holds a member's choice per post (`following`, and `since` when they last
  changed it); following because they commented needs no row. Follows go with the post when it's deleted and move to
  the kept contact when contacts are merged.
- Writes come only from the portal's `app.community_follow_post` (`app_service`, after the signed session; checks
  `community_is_member`); the team reads follows under RLS (the Community module). `app.community_post` returns
  `following`.
- The team's post page shows how many members follow it (`postFollowerCount`: the author, members who chose Follow,
  and members who commented and didn't choose Unfollow), next to the likes, with **Edited** and each comment's likes
  under the comments. MCP `get_community_post` returns the same (`followers`, comments' `likeCount`, `editedAt`).

## Sorting and older posts

Members sort a feed (the Community tab and each group) and page back through older posts (Skool's sort and pages).
**Sort** above the posts has **New** (pinned first, then newest; the default), **Active** (pinned first, then the
latest post or comment, with "Last comment <time>" on each post) and **Top** (most likes, then most comments, then
newest; pinned posts aren't lifted). The feed shows 30 posts a page; **Older posts** / **Newer posts** (**More posts** /
**Previous** for Active and Top) move between pages. Channel, sort and page are in the address (`?ch=…&sort=…&page=…`),
so the channel pills keep the sort and a sort link goes back to the first page. Posts waiting for approval show on the
first page only.

- `app.community_feed_page` (migration 1156; `app_service`, after the signed session; checks `community_is_member`)
  takes the sort, an offset (up to 10,000) and a page size (1 to 100) and returns the feed with `sort`, `offset`,
  `has_more` and each post's `active_at` (Active only). Posts with the same sort values keep a fixed order (newest, then
  id), so pages don't overlap. `app.community_feed` (same signature as before) now calls it with New and the first page.
- `feedView` (packages/core) reads `?sort=` and `?page=` (unknown values are New, page 1; at most page 300).
- The team's Feed tab (`/s/<sub>/learning/community/<id>`) has the same Sort and 30-post pages, read under RLS by `listPosts`
  (sort, offset, limit; each post's `activeAt`). MCP `list_community_posts` takes `sort` and `offset` (100 posts a call)
  and returns `hasMore` and each post's `activeAt`.

## Roles and moderation

Three roles moderate a community or group, in the team app and right inside the member portal (Courses & Community
Phase 1b, migrations 0937 / 0938):

- **Owner**: the account's owner (membership role `sub_owner`) or the agency's owner (`agency_owner`), in the main
  community and every group.
- **Admin**: every other team member whose access includes "Moderate the community" (`app.user_can(..., 'community.moderate')`),
  in the main community and every group.
- **Moderator**: a contact the team chooses, for the main community or one group.

Owners and admins come from the team's own portal contact (`contacts.team_user_id`, docs/COURSES.md "Team in the
portal"); there is nothing to set. `community_roles` (community, contact, role `owner` | `admin` | `moderator`; tenant
table, audited; RLS: read with the Community module, write for admins and `community.moderate`) holds the roles given
by hand, and a row overrides what the team access would give for that community. `app.community_role(community,
contact)` returns the role (`team` for a team contact without moderation, null for a member).

- **Team side**: **Make moderator** / **Remove moderator** on a space's Members tab, and the **Roles** card listing who
  has a role there; **Make moderator** / **Remove as moderator** as bulk actions in Members & access (pick the main
  community or a group), with a **Moderators** role filter and the role in the Role column. Core:
  `packages/core/src/community-roles.ts` (`setCommunityRole`, `listCommunityRoles`). MCP: `list_community_roles`,
  `set_community_role`.
- **Portal**: owners, admins and moderators who are members of the space get **Waiting for a moderator** above the feed
  (waiting posts and join requests, with Approve / Decline), a **…** menu on each post (Pin to the top / Unpin, Close
  the poll / open it again, Delete post) and **Remove** under comments. Moderators can't remove the team's posts or
  comments (written in the app, or by an owner, admin or other team contact); owners and admins can remove anything.
  A member's image goes with a deleted or declined post. Posts and comments show **Team** (owners, admins, the team)
  or **Moderator** badges.
  Their own posts skip post approval (0938 replaces `app.community_submit_post`).
- Portal functions (`app_service`, after the signed student session; each checks the viewer's role and membership in
  that space itself): `app.student_community_roles` (the viewer's role and the badges), `app.student_mod_pin`,
  `app.student_mod_delete_post` (returns the image address to remove), `app.student_mod_delete_comment`,
  `app.student_mod_close_poll`, `app.student_mod_queue`, `app.student_mod_decide_post` (as
  `app.community_approve_post`) and `app.student_mod_decide_join` (as `app.community_approve_join`).

Editing a post (`updatePost`; MCP `update_community_post`): its title, text, image or channel (same community), only
what's passed. The posts update policy allows it for account admins, staff with "Moderate the community" and the team
member who wrote it. A member's uploaded image that the edit replaces is removed from storage, as when a post is deleted.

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
  post's community only). Migrations 0420/0421. Code: `packages/core/src/community-polls.ts`.

## Member chat

Since 1446-1448 member chat is **Messages** (next section): one-to-one and group conversations at `/messages`, on new
tables. What follows is still true of switching it on, limits, blocks and emails; the old `/chats` links redirect.

Members can message each other one to one, as in GHL's and Skool's community chat. It's **off** until the team
turns on **Let members message each other** in the main community's Settings, or Courses & Community → Settings →
Member chat (`communities.member_chat`, the main community only). While it's off, the team sees a **Turn on member chat**
link when they tap Chat in the portal (see "The directory"). Then members get a **Chats** tab (with an unread count) and a **Message** button by each name on the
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

## Messages

Members' private messages (1446-1448; `packages/core/src/member-messages.ts`, `member-message-files.ts`,
`member-messages-view.ts`). Turned on with member chat (above), per community (main community of each portal).

- **Where**: `/learn/<portal>/messages` (and `/messages` on a portal domain): the conversation list, with search and
  All / Unread / Groups (archived ones under **Archived**); `/messages/<thread>` one conversation; `/messages/new` to
  pick a member (or `?to=<member>`, the first message to them) or start a group. `/chats` redirects to `/messages`
  (keeping the query) and `/chats/<member>` to that conversation (or a new one), so old links, emails and the Members
  tab's Message buttons keep working. The sidebar's **Messages** row (and its icon when collapsed) opens it, with the
  unread count (muted conversations aren't counted).
- **Layout**: desktop, the list (about 320 px) beside the open conversation in a centre about 1000 px wide, no right
  rail; phones, the list full screen and a conversation full screen over the header and bottom tabs, with a back
  button and the box pinned above the keyboard and home bar. Theme tokens only (docs/PORTAL-THEME.md).
- **Conversations**: one-to-one (one per pair per portal, `member_threads.kind = 'dm'`, started by the first message)
  and groups (`'group'`: a name up to 80 characters, an optional photo, the starter and 2 to 49 others from the
  portal's members). Who can start groups: **Everyone**, **Only the team** (the team's own portal profiles) or **No
  group chats** (`communities.member_group_chat_mode`, Settings → Member chat or `set_member_chat_settings`); groups
  already started keep working. In a group the owner and admins rename it, change its photo and add or remove people;
  the owner makes admins; anyone can leave (the oldest admin, else member, becomes owner when the owner leaves). A
  group's realtime topic changes whenever someone leaves or is removed, so they stop getting its pings.
- **Messages**: text up to 2,000 characters with links, emoji, replies (quoted), photos, files and voice notes. Edit
  your own within 15 minutes ("edited"); delete your own ("Message deleted" for everyone, its files removed). Day
  separators and times; in groups the sender's name and face. **Seen** under your last message in a one-to-one once
  they've read it, **Seen by N** (or by everyone) in a group, from each member's `last_read_at`.
- **Files**: photos (JPG, PNG, WebP, GIF, HEIC, up to 10 MB; re-encoded to WebP, 2400 px at most; GIFs kept), PDF,
  Word, Excel and PowerPoint (no macros) and audio (up to 25 MB), voice notes (recorded in the browser, up to 5
  minutes); up to 10 per message. The browser uploads to a one-time address in the private `member-messages` bucket
  under `<account>/<member>/`; on send the server reads each file back and checks it by its bytes (as Library
  documents), then the database checks the keys are the sender's own and unused. They're served only through
  `/messages/file/<id>` (and a group's photo through `/messages/photo/<thread>`) after the signed session and
  `app.student_message_file` / `app.student_message_photo` (the viewer is in the conversation), as a 5-minute signed
  link; photos and audio open in the page (a lightbox for photos), documents download. Files never sent and replaced
  group photos are swept by the jobs tick after a day (`app.orphan_storage_files`).
- **Live**: the database sends a content-free ping (`realtime.send`) on the thread's topic (`mt-…`) and on each
  member's inbox topic (`mi-…`, `member_inboxes`) when a message is sent, edited or deleted and when someone reads;
  the page then fetches what changed through the server. The browser uses Supabase Realtime with the public key (loaded
  only on these pages); nothing private goes over it. A poll covers missed pings: every 30 s while connected, every
  6 s when not, paused while the tab is hidden. **Typing**: a broadcast with an opaque per-member key, shown for about
  4 seconds. **Presence**: "Online" (active in the last 3 minutes) or "Active 5m ago", from `member_profiles.last_active_at`.
- **Mute** (no emails, not in the unread count), **Pin** (to the top), **Archive** (until a new message), per member.
  **Block** from a one-to-one's info (as before: neither can message the other; in groups a blocked member's
  messages are folded away). **Report** a conversation or one message (spam, harassment, inappropriate, scam, other,
  an optional note; the message's text goes to the team only if the member ticks "Share this message's text"), 10 a
  day. Limits as member chat's, across groups too: 30 messages in 10 minutes, 20 new conversations a day.
- **Lost access**: a member who no longer has access to the portal can still read their conversations but not send;
  a one-to-one with someone who left says so.
- **Privacy**: the team can't read messages. `member_threads`, `member_thread_members`, `member_thread_messages`,
  `member_message_attachments` and `member_inboxes` have row-level security with no policies (and nothing granted to
  `anon` or `authenticated`); only the `app.student_message_*` functions (`app_service`, after the signed session)
  use them. A team member's "Preview as member" reads but never marks read or sends. `member_message_reports` is
  readable by the team with the Community module (RLS); resolving needs "Moderate the community".
- **Emails**: as member chat: "X sent you a message" or "X wrote in <group>", a link to the conversation, never the
  text; not while they're reading, at most one every 6 hours per conversation, never for muted ones
  (`app.member_message_notices`). There's no bell entry for messages yet (the sidebar count is the signal) and no Web
  Push, since portal members can't subscribe to push.
- **Team side**: Courses & Community → Settings → **Member chat**: on or off, who can start groups, counts (never
  content: conversations, groups, messages in 7 days, active members) and **Reports** (resolve, dismiss, reopen, with
  a note). MCP: `get_member_chat_settings`, `set_member_chat_settings`, `get_member_chat_stats`,
  `list_member_chat_reports`, `resolve_member_chat_report` (docs/MCP-TOOLS.md "Member chat"); no tool reads or sends
  members' messages.
- **Moving from member chat**: 1447 copied `member_chats` and their messages into the new tables (same ids) and
  redefined `student_chats`, `student_chat`, `student_send_chat`, `student_chat_unread` and `member_chat_notice` on
  them with the same signatures, so the old pages kept working until the new ones deployed. The old tables stay,
  unused.

Functions (`withService`): `student_message_inbox`, `student_message_thread`, `student_message_read`,
`student_message_dm`, `student_message_person`, `student_message_people`, `student_message_send`,
`student_message_send_dm`, `student_message_edit`, `student_message_delete`, `student_message_flag`,
`student_message_create_group`, `student_message_group_update`, `student_message_group_add`,
`student_message_group_leave`, `student_message_group_role`, `student_message_file`, `student_message_photo`,
`student_message_report`, `member_message_notices`. Team (as the person): `member_chat_reports`,
`resolve_member_chat_report`, `member_chat_stats`.

## Points and levels

> Since Phase 4 (1449–1452) points come from a stored ledger with per-portal rules: see "Engagement: points" below.
> What follows is the original live count, kept only so courses unlocked by level stay unlocked.

Points are worked out from activity (no stored totals), so deleting a post, unliking or unticking a
lesson takes its points away (`app.community_points(sub, since)`):

| Activity | Points |
| --- | --- |
| A post | 2 |
| A comment | 1 |
| A like on your post or comment (not your own) | 1 |
| A finished lesson | 1 |

The team's own posts and comments don't score. Levels 1 to 9 start at 0, 5, 20, 65, 155, 515, 2015,
8015 and 33015 all-time points (`app.community_level`, `LEVEL_POINTS` in core). The leaderboard only lists
current members (`app.portal_members`: anyone with access to a published course or group, never the team's own access);
the Members tab lists the team too ("Members tab").

## Profiles and emails

`member_profiles` holds a member's bio, link and email settings, written only through the portal
(`student_save_profile`); the team can read it (community module). Other members see the name shown
on posts (first name and last initial), level, points, bio and link, never email addresses.

**Reply emails:** when someone (a member or the team) comments on a member's post, the author gets an
email (for a reply under a comment, the comment's author does instead; "Replies to comments") from the account's own email channel with a link to the post, in the portal's look (name, logo and colour;
docs/COURSES.md "Portal branding"). Not for their own comments, not
when they turned replies off, and at most one every 30 minutes (`community_reply_notice`, then
`queue_system_email`). A failed email never fails the comment. The "announcements" setting is used by
the team's announcement emails (below).

## Notifications

A bell in the portal header shows how many notifications are new; it opens `/learn/<sub>/notifications`, and opening
that page marks them all as seen. Nobody is told about their own posts or events: a team member's portal profile (a
contact with their user id) gets no "posted in" or new-event item for what they wrote or made (1464). Notifications
come from the last 30 days (newest 30):

- someone commented on your post (not your own comments);
- someone replied under your comment on another member's post ("Replies to comments");
- new comments on a post you follow, one item per post ("Following posts");
- someone (a member or the team) replied under your question on a lesson;
- the team posted in a community or group you're in;
- a new event was added in a space you're in (until it ends);
- the team approved your assignment answer or asked for changes (docs/COURSES.md "Assignments");
- a module of your course opened by drip (docs/COURSES.md "When a module opens");
- someone mentioned you: `@` and your community name (first name and last initial, as shown on posts, any letter
  case) in a post or comment in a space you're in. Comments on your own posts already come as "commented on your
  post", replies under your comment as "replied to your comment", and team posts as "posted in…", so they aren't
  repeated as mentions. Whole words only, so `@Priya Sx` or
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
- Members see the events of every live space they can open, from those still running to 90 days ahead (up to 100 dates; a repeating event once per date), on the
  portal's **Calendar** tab. A link opens straight from the event; a place is shown as text. Draft spaces hide their
  events. Past events stay on the team's Events tab.
- **Reminder emails** (optional, per event): "A day before" and / or "An hour before". See "Event reminders" below.
- **Repeats** (optional): every day, every weekday, every week, every 2 weeks or every month. See "Repeating events".

How it works: `community_events` (tenant table, audited, `updated_at`; RLS: read with the community module, write with
`community.moderate`). The portal reads `app.student_events` (withService), which returns the account's time zone and
the events, gated by `app.community_is_member`.

### Repeating events

A weekly live call is one event with a repeat rule (GHL recurring community events), not a copy per week:

- **Repeats**: "Doesn't repeat", **Every day**, **Every weekday (Monday to Friday)**, **Every week**, **Every 2 weeks** or
  **Every month** (the same date; the 31st falls on the month's last day), counted from its start on the account's clock,
  so a 7 pm call stays at 7 pm through daylight-saving changes. **Until** (optional) is the last day it can fall on.
- **Skipped days**: the event card on the team's Events tab lists its **Next dates** (8) with **Skip** / **Bring back**
  (with "Moderate the community"). Skipped days are left out everywhere (portal, reminders, calendar files); days more
  than a day past are dropped from the list when another is skipped, and at most 100 are kept.
- **Editing** changes every date. Setting "Doesn't repeat" turns it back into its first date (and clears skipped days).
- **The team's Events tab** lists a repeating event once, by its next date ("Next: …" and "Every week on Tuesday,
  until 31 Mar 2027"); it moves to **Past events** once its last date is over.
- **Members**: the portal's Calendar lists each date (up to 100 dates across all events, 90 days ahead) with the rule
  under the time; the event's share link (`?e=<event>`) highlights its next date. The About page shows the next date
  with "Every week". The bell's "new event" notice stays on its first date.
- **Add to calendar** adds the series from that date: the calendar file has `RRULE` (and `EXDATE` for skipped days;
  UTC times in zones without daylight saving such as India, else `TZID` wall-clock times), Google Calendar gets `recur`
  and `ctz` (skipped days aren't left out there). Outlook on the web has no repeat option, so it adds that date only.
- **Reminders**: each date is reminded once per member and kind (`community_event_reminders.occurs_at` keeps the date
  it was sent for; a later date is due again). "A day before" a daily event goes out soon after the previous call.
- **AI connector**: `save_community_event` takes `repeat`, `repeat_until` and `skipped_dates`; `list_community_events`
  returns them with `nextStartsAt` and `repeatsLabel`.

How it works (migration 1163): `community_events.repeat` (`daily`, `weekdays`, `weekly`, `biweekly`, `monthly`),
`repeat_until` (date) and `skipped_dates` (date[]). Nothing is stored per date: `app.event_occurrences(starts_at,
duration, repeat, until, skipped, tz, from, to)` works out the starts still running at `from` or starting before `to`
(at most 1,000 a call) and is used by `app.student_events`, `app.community_event_reminders_due` (its next start within a
day), `app.portal_about` and the team's list (`listCommunityEvents`, `eventDates`). `app.community_event_mark_reminder`
has a 4-argument form that records the date (withService only; the 3-argument one stays for single events).
`setEventDateSkipped` and the Events tab's **Skip** / **Bring back** go through RLS like other edits. Core:
`packages/core/src/community-events.ts` (`repeatLabel`, `eventRecurrence`). e2e: `apps/e2e/tests/258-portal-repeating-events.spec.ts`.

### Add to calendar

Every event on the portal's Calendar has one **Add to calendar** button (`AddToCalendar` in
`apps/web/src/app/learn/[subAccountId]/_ui/add-to-calendar.tsx`). It opens a small menu (Radix dropdown, kept on screen at
375px):

- **Google Calendar**: Google's new-event page, filled in (`googleCalendarLink`), in a new tab.
- **Apple Calendar**: the event's calendar file (`/calendar/<event>/ics`, `eventIcs`), served inline as `text/calendar`,
  so iPhone, iPad and Mac open Calendar's Add Event sheet.
- **Outlook**: Outlook on the web's new-event page, filled in (`outlookCalendarLink`), in a new tab.
- **Outlook app or another calendar**: the same file with `?download=1` (`content-disposition: attachment`), for the
  Outlook desktop app or any other calendar that imports it.

Nothing a member sees says ".ics". The file is only for members who can open the event's community (the signed student
session and `studentEvents`), as before. Event reminder emails link to the event on the portal's calendar
(`/calendar?e=<event>`, which highlights it), where the button is: "Add it to your calendar, or see it on the community
calendar". e2e: `apps/e2e/tests/250-portal-add-to-calendar.spec.ts`.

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

For big communities (migration 1533) the first function finds the events with a reminder due now before it reads anyone (with none due it
stops there), then reads each one's people once (`app.community_audience`) until its limit. An event with nobody left to remind is noted in
`community_event_reminder_checks` and looked at again after 10 minutes, so someone who joins or RSVPs after everyone was reminded gets
theirs within about 10 minutes. Moving the event starts it again at once. Only one run works at a time (an advisory lock for its
transaction): another gets nothing instead of waiting.

## Admin tools (team side, `/s/<sub>/learning/community`)

- **Community page:** the main community and every group, plus **Recent activity**: the latest 15
  posts and comments across every space (`recentCommunityActivity`), each linking to its post, with
  Delete for admins.
- **A group's Feed:** post as the team now or later ("Scheduled posts" above; optionally **"Also email it to members"**),
  approve or decline members' waiting posts ("Post approval" above), and on each post Pin,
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
  its course), channels (deleting one deletes its posts, scheduled posts and waiting posts with it; the confirm says so),
  and Delete group.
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

The AI connector can read and write team posts (now or scheduled), pin posts, manage events and members, read and
write comments (`get_community_post`, `comment_on_community_post`, `delete_community_comment`), and approve or decline
members' waiting posts and join requests (`list_community_waiting`, `decide_community_post`, `decide_join_request`; a
waiting post with a picture is declined in the app so the picture is removed too): docs/MCP-TOOLS.md "Community posts
and events".

## Database functions (portal, `withService` after the signed session)

`student_space`, `student_communities` (what the member can open), `student_leaderboard`,
`student_members`, `student_events`, `student_chats`, `student_chat`, `student_send_chat`, `student_block_member`, `student_chat_unread`, `member_chat_notice`, `student_notifications`, `student_mark_notifications_read`, `student_profile`, `student_save_profile`, `community_reply_notice` (also called by
the team's comment action after the RLS insert), `community_feed` / `community_feed_page` / `community_post`
/ `community_create_post` / `community_add_comment` / `community_toggle_like` / `community_delete_own`
/ `community_edit_own_post` / `community_edit_own_comment` / `community_toggle_comment_like` / `community_reply_comment` / `community_follow_post`
(all gated by `community_is_member`), `ensure_general_community`, and moderation: `student_community_roles` and `student_mod_*` (see "Roles and moderation"). Staff use the tables under RLS
(`community` module; admins manage).

## Rich posts (Community Phase 2)

Migrations 1443–1445; `packages/core/src/community-feed*.ts`, `community-reactions.ts`, `community-tags.ts`,
`community-reports.ts`; portal UI in `apps/web/src/app/learn/[subAccountId]/_ui/feed/`. Everything is in side tables
keyed by the post (no new columns on `community_posts`), so older code keeps reading posts as before.

- **Composer.** Title, text with @mention suggestions (the Members directory; picking writes "@Name "), channel, up to
  3 tags, and a toolbar: images (up to 10, shrunk to 1600 px WebP in the browser and sent one at a time, re-encoded on
  the server like Phase 1 images), a video link, files (PDF, Word, Excel, PowerPoint; up to 5, 25 MB each), a poll and
  emoji. Files go straight to the private `community-files` bucket through one-time upload addresses under
  `<account>/<contact>/`, are read back and checked by their bytes (no macros) when posting, and removed if the post is
  refused. What's typed is kept in the browser per channel (`localStorage`, `asr-draft:<account>:<community>:<channel>`)
  until it's posted. Voice notes: the table takes `kind = 'audio'`, but the portal has no recorder yet.
- **Media.** `community_post_media` (image: an https link; file/audio: a storage path, never public). The first image
  is also the post's `image_url`, so older readers show it. Cards show 1–4 tiles with "+N" and a full-screen viewer
  (arrow keys, Escape). A file opens through a 10-minute signed link after the member's own read of the post
  (`app.student_post_file`).
- **Link cards.** The first non-video link's Open Graph card is fetched once when posting (`fetchLinkPreview`: http/https
  only, ports 80/443, every resolved address checked against private ranges, each redirect re-checked, 3 s, 512 KB, HTML
  only; images https only). If anything fails the post keeps the plain link. Stored in `community_post_links`.
- **Member polls.** On by default per portal (`community_feed_settings.member_polls`); 2–6 answers, optional closing
  time and "several answers" (`community_poll_settings`; choices in `community_poll_choices`, single answers stay in
  `community_poll_votes`). `app.community_polls` returns `multiple`, `closes_at` and `mine_list`; a poll past its closing
  time is closed.
- **Cards.** Role and tier badges, tags, text cut at 6 lines with "See more", media, files, link card, poll, reactions,
  comments, views (`community_post_stats`, counted once per browser session when the post's page opens), share
  (the device's share sheet, else copy link), bookmark and "…" (save, copy link, hide for me, report). Pinned posts stay
  first.

## Reactions

Like (heart), love, celebrate, laugh, insightful and support; one per member per post or comment
(`community_reactions`). The heart is the old like: triggers keep `community_likes` / `community_comment_likes` (and
their counts) in step both ways, and 1444 copied existing likes in. Tap = heart on or off; hold (or hover on a computer,
or arrow keys) = the six; the top three and the total show, and tapping the total lists who reacted
(`app.community_reactors`). `app.community_react` returns the new summary.

## Comments

Reactions on comments, Oldest / Newest / Top (`?sort=`), the first 2 replies under a comment with "View N more
replies", @mention suggestions in comment and reply boxes, "Edited" on edited ones. A read-only channel shows no comment
box to members (the database refuses them anyway).

## Tags

Per portal (`community_tags`: name, slug, a theme colour, order; up to 50), up to 3 per post (`community_post_tags`,
checked by a trigger: same portal, at most 3). Managed by account admins and moderators on **Courses & Community →
Reports & tags** (`/s/<sub>/learning/reports`) or the MCP tools.

## Filters

The feed takes `?tag=<slug>&type=text|image|video|poll|file&saved=1` (with `c`, `sort`, `page`), in a Filters panel above
the posts; `app.community_feed_page_v2` applies them (`community_feed_page` is v2 with no filters).

## Reports

Members report a post, comment or member: spam, harassment, inappropriate or other, with a note up to 500 characters
(`community_reports`; one open report per reporter and target, 30 open at most, never yourself). Moderators see open
reports at the top of the portal feed's moderator queue (Resolve, Dismiss, Hide, Delete) and the team on **Reports &
tags** (status filter, Resolve / Dismiss / Hide). The team can read reports (Community module) and change only their
status. Members never learn who reported them.

## Hiding

A member can hide a post for themselves ("Hide for me", `community_hidden_posts`, private). A moderator can hide a post
or comment from everyone (`community_moderation_hides`): members stop seeing it (feed, post page, search, profiles);
moderators still see it marked "Hidden from members" with Unhide. Hiding a reported item resolves its open reports.

## Blocked words

`community_feed_settings.blocked_words` (up to 200): a member's post containing one waits for a moderator, even where
posts don't need approval, with its images, files, tags and poll kept in `community_pending_post_extras` until it's
approved or declined.

## Saved posts

The bookmark on a post saves it (`community_saved_posts`, up to 1,000; private: no team policy). **Saved** in the
sidebar (after Members) and on your own profile opens `/saved`; the feed's Filters panel has "Saved only". A post the
member can't open any more drops out.

## Search (v2)

`/search` has tabs (All, Posts, Comments, Members, Courses, Events), filters by group and tag, highlights the words, and
keeps recent searches in the browser. `app.student_search_v2` returns only what the member can open (no locked or
hidden groups, no hidden posts or comments); `app.student_search` stays for older callers. Members are found by their full name or their community name (1464), so "Reviewer" finds "Google Reviewer".

## Profiles (Phase 2)

A profile has Overview and Posts tabs (`?tab=posts`: the member's posts as full cards, `app.student_member_posts`),
Saved on your own profile, Report on someone else's, and a slot (`data-profile-slot="achievements"`) with the member's
earned badges and current streaks (`ProfileAchievements`). On a member's (not a team member's) profile, once
`app.student_member` showed the viewer can see them, the page reads `app.student_engagement` for that member and shows
only their badges and streaks; nothing else from it.

## Phase 2 database functions (portal, `withService` after the signed session)

`community_feed_page_v2`, `community_submit_rich_post`, `community_react`, `community_reactors`,
`community_save_post`, `student_saved_posts`, `community_hide_for_me`, `community_post_view`, `community_report`,
`student_mod_reports`, `student_mod_resolve_report`, `student_mod_hide`, `student_feed_options`,
`student_member_posts`, `student_post_file`, `student_post_files`, `student_pending_files`, `student_search_v2`.
`community_post`, `community_polls`, `community_poll_vote`, `community_approve_post` and `student_mod_decide_post` keep
their signatures and return the extras. Internal helpers (not granted): `community_post_extras`,
`community_post_card`, `community_post_visible`, `community_reaction_summary`, `community_extras_check`,
`community_apply_extras`, `community_has_blocked_word`, `community_report_moderator`, `member_polls_on`. `anon` has
nothing on any Phase 2 table or function.

Not yet: the `community-files` bucket isn't in the jobs tick's orphan sweep (`app.orphan_storage_files`); files are
removed by the app when a post is deleted or refused.

## Engagement: points (Phase 4, 1449–1452)

Points are a stored ledger per portal (`community_points_ledger`, one row per award or reversal). Triggers on posts,
comments, likes and finished lessons award the portal's rule and take it back when the row goes away; the portal's own
functions award check-ins, RSVPs, live attendance and challenges. Each source earns at most once (idempotent), and a
rule's **daily cap** is the most its net can reach in one day on the account's clock (`sub_accounts.timezone`).

| Rule (`community_points_rules.rule`) | Default |
| --- | --- |
| `post` | 2 |
| `comment` | 1 |
| `like_received` (not your own) | 1 |
| `lesson_completed` | 1 |
| `daily_check_in` | 1 |
| `event_rsvp` | 1 |
| `event_attended` (2 minutes in the live room) | 5 |
| `challenge_task_done` | 2 |
| `challenge_completed` | 10 |
| `intro_post` (the member's very first post in the portal; kept if the post is deleted) | 5 |
| `module_completed` (every lesson of a module finished) | 3 |
| `course_completed` (every lesson of a course finished) | 10 |
| `replay_watched` (opened an event's replay, once per event) | 2 |

- **Start fresh.** The ledger starts empty in every portal. What members had under the old live count is kept in
  `community_points_grandfather` and used only so courses unlocked by level stay unlocked (`app.member_unlock_level`).
- Same signatures, new source: `app.community_points`, `app.community_level`, `app.student_leaderboard`,
  `app.student_level_unlocks`, `app.student_unlock_course`, `app.run_level_reached_triggers`.
- Totals per day and overall (`community_points_daily`, `community_points_totals`) are kept by a trigger on the ledger,
  with streaks and automatic badges.
- The team changes rules in **Courses & Community → Engagement → Points** ("New activity earns the new amounts"; nothing
  is recounted) and adds or takes away points with a note the member sees (audited by `app.audit_points_manual`).
- Members see **How to earn**, **My points** (a dated log) and a daily **Check in** on the Leaderboard tab; a "+N" toast
  appears when points land (the page polls `studentEngagement`, no shell change). A team login (`earns: false`) sees only
  "Team accounts don't earn points": no total, level progress, check-in or "Hide my name", and no rank line.

## Engagement: levels, badges, streaks and teams

- **Levels:** the default nine (0, 5, 20, 65, 155, 515, 2015, 8015, 33015) until the team saves its own (up to 20; level 1
  at 0 points). `community_levels`, `app.portal_levels`. Without saved levels the names are the defaults (Newcomer, Explorer, Contributor, Regular, Insider, Expert,
  Mentor, Champion, Legend) everywhere: level-ups, the leaderboard, profiles and a course's unlock level (1464).
- **Badges:** `community_badges` with criteria `points`, `level`, `streak`, `posts`, `comments`, `lessons`,
  `challenges`, `events` (a threshold each) or `manual` (the team gives it). Automatic badges are checked on the member's
  next activity (`app.award_auto_badges`). Built-in streak badges at 7, 21 and 45 days, once per portal.
- **Badge pictures:** each badge can have the team's own https image (**Engagement → Levels & badges**, from the Library or
  a link; `image_url` over MCP), else its emoji or icon (`_ui/badge-picture.tsx`). An edit that leaves a description,
  icon, colour or picture out keeps it; an empty one clears it (`saveBadge`). A member's earned badges show as up to three
  small pictures beside their name (posts, comments, lesson comments, saved posts, the members list, profiles, the
  leaderboard; one in the right rail), then "+N" (`_ui/member-badges.tsx`). They're read after the page is on its way
  (`nameBadgesFor`: about 4 ms a member, up to 60 people, kept a minute) with `studentMemberBadges`, which returns only
  earned badges' names and looks, and only for people the page already showed.
- **Every badge, for members:** the portal's own reads (`app.student_board_page`) name each badge that's on, not its look or
  criteria. So the team's writes keep a short copy in `community_engagement_settings.widgets.badgeCatalog`
  (`syncBadgeCatalog`, as the person, RLS), which members already read through `app.student_feed_widgets`;
  `studentAllBadges` puts the two together. A portal whose badges were made before this gets its copy the next time
  someone who can moderate opens **Levels & badges** or saves a badge; until then its own badges show by name only.
- **Streaks:** days in a row with any points (`community_member_streaks`), on the account's clock.
- **Celebrations:** a new level or badge shows a 1-second confetti and a Share card once, with the new badges' pictures
  (beside the level's when both come together; `app.student_celebrated`);
  no confetti under reduced motion.
- **Teams:** houses or cohorts (`community_teams`, `community_team_members`), one team per member; the leaderboard can
  rank within a team.

### Level badges

Each level has a badge, shown beside members' names (posts, comments, lesson comments, the members list, profiles, the
leaderboard) and big on the Leaderboard page and in the level-up celebration. `packages/core/src/level-badges.ts` has 20
original designs, from a clay seed to a crowned diamond, drawn as SVG (`level-badge-art.ts`, `_ui/level-badge.tsx`; no
image files). A level without its own pick gets one by its place among the levels, so the last is always the diamond.
Under 40 px a badge is its shape with the level's number.

The team sets each level's name, icon, badge (a ready-made one or its own https image), description (200 characters) and
reward (120) in **Engagement → Levels & badges**, or with `set_community_levels`, `create_community_level` and
`update_community_level` over MCP (`community_levels.badge`, `badge_image_url`, `description`, `reward`, 1497). A save that
leaves one out keeps it; an empty one clears it. The reward is a text for members: giving it is up to the team, or
"Points rewards".

## Engagement: leaderboard

### Leaderboard page

Top to bottom (1497):

1. **My progress**: the member's photo with their level's badge, how far the next level is (points, steps, both or a paid
   programme: `_ui/engagement/progress.ts`) and one next thing to do with a button to it (`next-step.ts`: join the
   programme, else the first step not done, else today's check-in, a lesson or a post). Streaks, "Hide my name" and the
   points log are here too.
2. **Levels**: every level's badge, icon, full name, real unlock rule with what's ticked off, reward, and the first five
   members on it now ("Be the first to get here" when nobody is). A level for a paid programme has a button to that
   programme's Upgrade page (or its product). `app.student_level_board`.
3. **Badges**: every badge that's on, with its picture, how to earn it (`badgeHowTo`) and whether the member has it: theirs in
   full colour, the rest greyed out (`_ui/engagement/badge-shelf.tsx`, `studentAllBadges`). A team login sees them all plain.
4. **Members**: everyone, 25 a page, ranked for **All time**, this **Month** (the default) or this **Week** (from Monday,
   on the account's clock; the old `?p=7d` / `?p=30d` still work). The period changes the ranking only, never a level.
   Search by name (ranks stay the whole list's), narrow by group, tier, badge or team, medals for the first three, and the
   member's own rank always in sight. Members without points in the period come last, without a rank.
   `app.student_board_page`.
5. **How to earn points**, then Challenges.

Before anyone has points the list is an invite with easy ways to start.

- **Levels are the real ones** (`app.member_level`) everywhere, steps and paid programmes included: lists use
  `app.portal_member_levels`, which works them out for many members at once (checked against `app.member_level` for every
  kind of step in `packages/db/test/community-levels.test.ts`), and the team's board `app.team_member_levels`.
- **Hide my name** (`community_leaderboard_prefs`): other members see "Anonymous"; the team still sees the name. The
  team never ranks. The rail widget (`_ui/leaderboard-widget.tsx`) reads the same board.

## Event RSVPs and live rooms

New `community_events` columns (additive): `cover_url`, `join_type` (`link` | `youtube_live` | `place`), `youtube_url`,
`rsvp_enabled`, `rsvp_limit`, `replay_url`, `replay_channel_id`, `series_label`.

RSVPs are switched on per event: "Members can RSVP" on the community's event form (on for new events) or on the
Engagement page. With it on, the event page shows **Going** and reminders go only to people going.

- **Calendar** tab: Upcoming (the next 120 days) and Completed (the last 120 days). Each date opens
  `/learn/<portal>/calendar/<eventId>?at=<start>`; the `.ics` and `/join` routes are unchanged.
- **RSVP** (`community_event_rsvps`, per date of a repeating event, with an optional limit). With RSVPs on, reminders go
  only to members who RSVP'd (`app.community_event_reminders_due`, which replaces the old due query). Reminders are
  email; WhatsApp only through a channel the account already has (a follow-up).
- **YouTube live room** (`join_type = youtube_live`): a `youtube-nocookie.com` embed with polled chat and Q&A
  (`community_event_messages`), open from 15 minutes before until an hour after. Two minutes in the room while live
  counts as attended (`community_event_attendance`) and earns `event_attended`. Rs 0/month: no paid provider.

## Replays

When the team first adds a replay link, it is posted once to the event's replay channel (or the community's). With the
**Recordings** page on, `/learn/<portal>/recordings` lists every replay the member's groups have. Replay links in the
portal go through `/learn/<portal>/calendar/<eventId>/replay`, which records the watch and gives `replay_watched` once
(`app.student_replay_open`, 1493) before sending the member to the replay.

## Feed widgets

`_ui/engagement/`: `HeroBanner`, `LiveCountdown` (to the next YouTube live session) and `EventsCarousel`, set in
**Engagement → Feed widgets** (`community_engagement_settings.widgets`) and read with `app.student_feed_widgets`.
The right rail's order is saved here too ("Right rail").
`EngagementFeedWidgets` sits above the main feed's first page (not in a channel, not on later pages); the events row
uses the account's time zone.

## Effort-only privacy mode (1490)

Per portal, on `community_engagement_settings`: `effort_only_mode` (off by default), `wins_channel_id` (where wins are
posted; a channel of one of that portal's own communities, checked by `app.engagement_row_check`, and cleared when the
channel is deleted) and `effort_only_notice` (up to 2,000 characters; null shows the default wording). Set in
**Engagement → Points → Effort-only mode** (or `set_community_effort_only`). While it's on, members see the notice on
the Leaderboard tab (`app.student_engagement` returns `effort_only` and `effort_only_notice`), and level steps can count
only effort: a step marked as counting a result (health numbers, money) or a custom action not marked as effort is
refused, and turning the mode on is refused while such a step exists (the message lists them, e.g. "level 2: Hit income
goal").

## Growth groundwork (1491/1492)

Schema, row-level security and checks for the next phases. With no rows in the new tables every member's points and
level are what they were. Track A (below) puts levels, points, check-ins and attendance to use, Track B (1494, below)
rewards, locks and the journey, and Track C (1495, "Mini apps" below) mini apps. Everything new points only at its own
portal (foreign keys, or `app.growth_ref_check` / `app.step_config_problem`: 23503 for a reference elsewhere, 22023 for a bad config).

- **Hybrid levels**: `community_levels.unlock_mode` ('points' default, 'steps', 'both') and `required_tier_id` (a
  paid-programme level: that tier or a higher one). Steps are `community_level_requirements` (`kind`: module, course or
  lesson completed, `channel_post_count`, check-in or activity streak (longest), `events_attended`,
  `challenge_completed`, `custom_action` (ledger `custom:<key>` rows), `app_event`), checked by
  `app.level_requirement_met`. Gated levels (not plain points, or with a tier) are left out of `app.portal_level`, so
  points alone never reach them; `app.member_level` and `app.member_unlock_level` take the higher of the points level,
  `app.member_gated_level` and (unlocks) the grandfathered level, so they only ever raise a level. Level 1 can't be
  gated. Course and access unlock levels now go up to 20.
- **Points**: built-in rules `intro_post`, `module_completed`, `course_completed`, `replay_watched` (defaults 5, 3, 10,
  2; awarded since 1493, see Track A).
  `community_channel_points_rules` (per channel, `counts_as_checkin`), `community_custom_point_actions`.
- **One check-in a day**: `app.record_checkin(portal, contact, source)` ('button', 'channel_post', 'app_event') is the
  only way in: the first of the day is recorded with its source and gives `daily_check_in` once; later ones from any
  source change nothing. `app.student_checkin` uses it, and a member's post in a channel whose rule `counts_as_checkin`
  calls it (trigger on `community_posts`).
- **Replays and attendance**: `community_event_replay_watches`; `community_event_attendance.source` ('youtube_live',
  'join_click', 'manual'), `marked_by`, `note`. The team may add, change and remove only 'manual' rows, as themselves
  (audited); 'manual' and Join-click rows count for `events_attended` whatever their seconds.
- **Points rewards**, **channel and lesson locks** and the **member journey**: built in 1494, below.
- **Mini apps**: `community_apps` (per portal; HTML up to 200 KB, CSS 100 KB, JS 200 KB; `allowed_events`; placements
  `community` / `courses`), `community_app_tiers`, `community_app_state` (16 KB a key) and `community_app_events`. The
  team writes apps; members' state and events come only from the portal's functions. In use since 1495: see
  "Mini apps" below.

## Track A: levels, points and attendance (1493)

- **Payouts** (`1493_community_track_a.sql`): `points_on_post` gives a channel's own rule in place of `post` and
  `intro_post` on a member's first post in the portal; `points_on_lesson` gives `module_completed` and
  `course_completed` and takes them back when a lesson is un-ticked. Fixed-amount awards (channel rules, custom actions)
  go through `app.points_award_fixed` with the same once-per-source and daily-cap rules; the ledger's `rule_key` is
  `channel:<id>` or `custom:<key>`, and the member's log reads "Post in #name" or the action's name.
- **Channel points** (`community_channel_points_rules`): **Engagement → Points → Channel points**. A channel's points
  and daily cap replace the usual post points there; "Counts as check-in" makes the member's post there their check-in
  for the day through `app.record_checkin`, so the button and the post together still give `daily_check_in` once.
- **Custom point actions** (`community_custom_point_actions`): the team names an action, its points, a daily cap and
  whether it's effort, and gives it to a member (`app.award_custom_action`, as themselves; 42501 without moderation
  rights, 22023 when the action is off).
- **Levels up to 20**: each level has an unlock mode (points, steps or both) and an optional tier (a paid-programme
  level). Level 1 is always points. Steps (`community_level_requirements`) are set per level in **Engagement → Levels
  & badges → Level steps**; config is checked by `app.step_config_problem` (22023, e.g. "module not in this portal").
  Saving the levels list keeps steps with their level number; deleting a level moves later levels (and their steps) down
  one. Course, access and automation unlock levels go up to 20 (core, the course page, group courses, the workflow
  builder and MCP). A member's level is `app.member_level`; the panel's next level is the next one up, however it unlocks (since 1497).
- **Attendance**: on a Zoom or Meet (`link`) event, a member's Join click from 15 minutes before the start until an hour
  after the end counts as attended (`source = 'join_click'`, `app.student_event_join`) and gives `event_attended` once.
  After a call the team opens **Engagement → Events & replays → Attendance**, picks a past date and ticks members
  (`source = 'manual'`, `marked_by`, `note`); `app.attendance_manual_check` refuses a date that isn't the event's, hasn't
  started, or a member outside the event's group, and the mark gives (and on removal takes back) `event_attended`. The
  team can remove only manual marks (not Join clicks or live-room time).
- **MCP**: `tools-community-growth.ts` (effort-only, channel points, custom actions, level steps, event dates and
  marking attendance); level tools take `unlock_mode` and `required_tier_id`. See docs/MCP-TOOLS.md.

## Points rewards (1494)

**Courses & Community → Rewards & locks** (`/s/<account>/learning/rewards`). A reward (`community_point_rewards`) gives a
member something when their points total reaches `min_points`: a badge, an opened channel (`unlock_channel`), an opened
lesson (`unlock_lesson`) or `notify_team` (a reward the team hands out: when a member reaches it, the community's
moderators on the account get a team alert of kind `community_reward`, "<member> reached <reward>", with the reward's team note).

- **From now on**: `points_rewards_grant` (AFTER INSERT on `community_points_ledger`, positive rows) grants 'auto' rows
  for enabled rewards whose `active_from` has passed when the new total crosses the mark. A new reward's `active_from`
  is its creation, so members already past the mark don't get it.
- **Members already past the mark**: a one-time choice, when creating the reward or later (`app.point_reward_retroactive`,
  as the person; once per reward, while it's on; sets `retroactive_granted_at`). Rows are 'retroactive' and give the
  same effects, but no team alerts.
- **By hand**: the team grants 'manual' rows as themselves and may take any away (Earned tab). A badge reward also gives
  its badge (`app.member_reward_effects`); taking the reward back leaves the badge.
- The team's own profiles never get rewards (`app.member_reward_check`).
- Members: `/learn/<portal>/rewards` (`app.student_rewards`): their points, the next reward and how far it is, and each
  reward with what it gives and when they earned it. The sidebar links to it while the portal has an enabled reward
  (`app.student_growth_nav`).

## Channel read locks (1494)

`community_channels.read_lock_mode`: 'none', 'tier' (members holding one of `read_tier_ids`, or a higher tier) or
'points_reward' (members holding an `unlock_channel` reward for it). The team's own profiles and the community's
moderators always read. `app.channel_readable` is the one check: the feed (`app.community_feed_page_v2`) leaves out
locked channels' posts and pinned post, `app.community_post_visible` (search, saved, a member's posts, reactions,
reports, files) and `app.community_post` refuse them, `app.channel_can_post` refuses posting, `app.channel_read_guard`
(BEFORE INSERT on comments, likes, comment likes, reactions and poll votes) raises 42501, and unread counts leave them
out. The feed's channels and the channel header carry `lock` (`app.channel_lock_info`: the tiers, or the reward, its
mark and the member's points), shown as a 🔒 and a "This channel is locked" note. Creating an `unlock_channel` reward
locks its channel to rewards when the channel is open.

## Lesson reward locks (1494)

`course_lessons.reward_locked`: the lesson opens only for a member holding an `unlock_lesson` reward for it
(`app.lesson_reward_open`, inside `app.student_lesson_open`, so lesson pages, files, videos and progress follow).
`app.student_course` gives each lesson `reward_lock` (the reward, its mark and the member's points) for the outline;
free previews leave reward-locked lessons out. Creating an `unlock_lesson` reward locks its lesson (with Courses edit).

## Member journey (1494)

**Courses & Community → Journey** (`/s/<account>/learning/journey`): the portal's steps (`community_journey_steps`) in
phases, each 'auto' (a step rule, the same kinds and checks as level steps: `app.level_requirement_met`) or 'manual'
(ticked by the member or the team), optionally only for a tier (or higher). Progress is
`community_member_journey_progress`: 'auto' rows are recorded by `app.journey_record_auto` when the member opens their
journey (`app.student_journey`) or the team presses **Check automatic steps** (`app.journey_sync`, up to 5,000 members);
the team ticks 'manual' rows as themselves with a note; members tick and untick their own manual steps
(`app.student_journey_tick`; a step the team ticked stays). Members: `/learn/<portal>/journey`, linked in the sidebar
while the portal has an enabled step.

**Effort-only mode**: while the portal's `effort_only_mode` is on, steps can only track effort. `journey_effort_check`
refuses a step with `is_effort_only` false (22023), core refuses step text about weight, health numbers or money
(`journeyResultWord`), and existing result steps are hidden from members and not recorded.

## Portal menu

The sidebar (and the phone's menu drawer) links to **Challenges** always, to **Recordings** only while
**Engagement → Events & replays → Recordings page** is on (`recordingsOnFor`, `app.student_recordings` returns null when
off), and to **My journey** and **Rewards** while the portal has an enabled journey step or points reward
(`growthNavFor`, `app.student_growth_nav`). On those pages the top tab bar highlights Leaderboard (Challenges, Journey,
Rewards) and Events (Recordings).

## Challenges

`community_challenges` (draft → published → archived) with daily tasks (`community_challenge_tasks`, "day | title |
details" lines in the builder), members' joins (`community_challenge_members`) and ticks (`community_challenge_checkins`).
A day's tasks open on that day of the challenge, on the account's clock. Each tick earns `challenge_task_done`; all
ticks earn `challenge_completed` once. Members: `/learn/<portal>/challenges` (Happening now, Coming up, Finished) and
`/challenges/<id>` with everyone's progress (names and counts; notes stay with the member and the team).

## Mini apps

Small HTML/CSS/JS apps the team writes (habit trackers, quizzes, check-ins) that members open in the portal, in the
community and inside courses, the same on phones (390 px) and desktops. Tables are from 1491/1492; the portal functions
are migration 1495 (`packages/db/migrations/1495_community_apps_fns.sql`), the logic `packages/core/src/community-apps.ts`
and the runtime `packages/core/src/community-app-runtime.ts` (`@asr/core/community-app-runtime`, no database code).

- **Team side**: Engagement → **Mini apps** (`/s/<sub>/learning/engagement?tab=apps`). Create (a draft; "Start from the
  daily check-in" fills a working example), edit the name, address (slug, kept on rename), icon, description, allowed
  events, placements (`community`: the portal's **Apps** page and sidebar link; `courses`: "Apps for this course" under
  every course; none: link-only), tier gating ("Gold (and higher tiers)": a member holding that tier or a higher one
  opens it; no tiers means everyone with access) and the HTML, CSS and JS. A phone / desktop preview runs the app with
  in-memory state, without saving. Publishing needs HTML or JS; changing the code bumps `version` (members' iframes
  reload). Archive hides it from members and keeps its state and events. The tab also shows event totals ("checkin: 3
  from 2 members"), the latest events and members' saved state. Writing needs `community.edit` (RLS); members' rows
  are read-only for the team.
- **Member runtime**: `/learn/<portal>/apps` and `/learn/<portal>/apps/<slug>` (`?course=<id>` from a course: back link
  and the `courses` placement). A locked app shows who it's for ("For Gold or Platinum members") and never sends its
  code. The app runs in a sandboxed `srcdoc` iframe (`allow-scripts allow-forms allow-popups
  allow-popups-to-escape-sandbox allow-modals`, no `allow-same-origin`, so its origin is opaque: no cookies, no
  storage, and server actions refuse it) with its own CSP. The page answers its `postMessage` requests only from that
  frame (`e.source`), at most 120 a minute, through `apps/actions.ts` (signed student session, then `portalTx`; a
  "Preview as member" session's writes roll back). Height follows the app (240–20,000 px); **Full screen** fills the
  screen (Escape closes).
- **Bridge** (`window.asrApp`, `APP_BRIDGE_GUIDE`): `getState(key?)` (synchronous, loaded with the page),
  `setState(key, value)`, `removeState(key)`, `reloadState()`, `getProgress()`, `track(event, details?)`, `checkin(details?)`,
  `ready()`, and `member.firstName`, `app`, `placement`, `preview`, `allowedEvents`. Calls return promises and time
  out after 20 s.
- **Starting up**: the frame is in the page's own HTML, so an app can run before the portal listens. Once it does, it says
  `hello` (`APP_HELLO`) and the app sends its unanswered requests again; the portal skips ids it already took, so nothing
  is lost or counted twice.
- **getProgress()**: the signed-in member's own points, points this week, level and next level, streaks and earned badges
  (with `image_url`), read only (`appProgressAction`, `appProgress` over `studentEngagement`). It takes no arguments: the
  frame's request keeps nothing but the call itself, and the server uses only the session's member, after checking they can
  open the app. A team preview and the editor's preview get sample numbers.
- **Limits** (`APP_LIMITS`, enforced in SQL): state 16 KB a key, 100 keys a member per app, keys
  `[A-Za-z0-9_.:-]{1,80}`, a null value removes the key; events only from the app's `allowed_events` (up to 50 keys),
  details one object up to 4,000 characters, 500 events a member per app per day on the account's clock.
- **Check-ins**: an allowed `checkin` event is recorded once a day per app and goes through `app.record_checkin(portal,
  contact, 'app_event')`, so the day's check-in (and its `daily_check_in` points) counts once across mini apps, check-in
  channel posts and the check-in button; the reply says whether this one counted, the points and the streak. With
  check-ins off, the event is kept and nothing is awarded.
- **Portal functions** (`app_service` only): `app.student_apps(sub, contact, placement)`, `app.student_app`,
  `app.student_app_state`, `app.student_app_state_set`, `app.student_app_event`; refusals are `not_found`, `locked`,
  `bad_key`, `too_big`, `too_many`, `not_allowed`, `bad_payload`, `limit` (`APP_REASONS` words them for members).
- **MCP**: `list_community_apps`, `get_community_app`, `create_community_app`, `update_community_app`,
  `publish_community_app`, `set_community_app_status`, `set_community_app_tiers`, `delete_community_app`,
  `list_community_app_state`, `list_community_app_events` (docs/MCP-TOOLS.md).

## Engagement (team side)

`/s/<sub>/learning/engagement` (the Engagement tab in Courses & Community): Points, Levels & badges, Teams, Challenges,
Events & replays, Feed widgets and Moderation. `/learning/engagement/moderation` opens the Moderation tab: members' posts
waiting for approval, and reports when Phase 2's reports table exists (`to_regclass` check). Reading needs the community
module; changes need `community.moderate` (or managing the account), as in 1442.

## Engagement analytics

**Courses & Community → Analytics → Engagement** (the dates picked, on the account's clock): active members, points given,
check-ins, badges, RSVPs, attendance, challenge joins and finishes, streaks, daily active members, points by rule, top
members, and the **upgrade funnel** (`community_funnel_events`: saw locked content → opened an Upgrade page → started
checkout → bought, split by tier; `app.record_funnel_event`). Hooks for the Upgrade page view and checkout start are a
follow-up (Phase 1 files).

## Engagement functions (portal, `withService` after the signed session)

`student_engagement`, `student_points_log`, `student_checkin`, `student_celebrated`, `student_set_board_prefs`,
`student_board`, `student_event_list`, `student_event`, `student_event_rsvp`, `student_event_room`, `student_event_post`,
`student_event_beat`, `student_recordings`, `student_feed_widgets`, `student_challenges`, `student_challenge`,
`student_challenge_join`, `student_challenge_check`, and since 1497 `portal_level_looks` (level names, badges and the right
rail), `student_member_levels` (levels of the people on a page), `student_level_board` and `student_board_page`. Each is SECURITY DEFINER (`search_path ''`), granted to `app_service`
only, and checks membership itself.
