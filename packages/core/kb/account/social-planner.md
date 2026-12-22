---
title: Social planner
summary: Plan, approve, schedule and publish Facebook and Instagram posts, turn RSS feeds into posts, answer comments and DMs in Conversations, and see reach and engagement.
area: social
position: 230
---

The Social planner lets you write posts once and publish them to the client's Facebook Pages and Instagram
professional accounts, now or at a set time. You see everything on a calendar, can ask the client to approve posts
first, and can bulk upload posts from a spreadsheet or turn a blog or YouTube feed into posts. Comments and direct
messages arrive in Conversations, and the Insights page shows followers, reach and engagement.

Open it from **Social planner** in the left menu of a client account.

## Who can use it

The **Social planner** module must be on the account's plan. Permissions:

| Permission | What it allows |
| --- | --- |
| Open the social planner (`social.view`) | See the calendar, posts, accounts and insights |
| Write and edit social posts (`social.create`) | New posts, drafts, send for approval, bulk upload, RSS feeds, drag to reschedule, retry |
| Schedule and publish social posts (`social.publish`) | **Schedule** and **Post now** |
| Approve social posts (`social.approve`) | Approve posts or send them back with a note |
| Connect Facebook and Instagram accounts (`social.manage`) | Connect and disconnect accounts, turn client approval on or off. This is a sensitive permission. |

Account owners, admins and agency owners, admins and managers have all of these. Agency staff and team members get
everything except connecting accounts unless it is given to them. The **Client reviewer** role can open the planner
and approve posts.

When client approval is on, scheduling or posting yourself needs both "Schedule and publish" and "Approve".

## Connect Facebook and Instagram

Before you start:

- The Instagram account must be a **Business or Creator** account (Instagram app → Settings → Account type).
- It must be linked to the client's Facebook Page (Page settings → Linked accounts).
- For Instagram DMs, turn on **Allow access to messages** in the Instagram app (Settings → Messages and story replies
  → Message controls → Connected tools).

Steps:

1. Go to **Social planner** and click **Accounts**.
2. Click **Connect with Facebook** (or **Connect more or reconnect** if accounts are already connected).
3. Log in with Facebook as someone who manages the client's Page, and tick the Pages to publish to.
4. You return to the page with a message such as "Connected 1 Facebook Page and 1 Instagram account." Instagram
   accounts linked to a Page are added automatically. Pages without a linked Instagram professional account are named
   in the message.

Each account shows its followers, a **Connected** or **Reconnect** badge, and whether "Comments and messages" are on.
If they are not on, click **Turn on**. Click **Disconnect** to remove an account; posts waiting to go out to it lose
that account.

If you see "Facebook and Instagram publishing isn't set up on this server yet", the platform has not been set up for
publishing yet. Ask your agency.

Instagram allows about 50 posts per account per day through its API. The planner checks the live limit before each
post and waits when it is reached.

## Turn on client approval

1. Go to **Accounts**.
2. Under **Client approval**, tick **Posts need approval before they go out** and click **Save**.

When it is on, posts wait for an approver (someone with "Approve social posts", for example a client reviewer) before
they go out. Agency members can approve on the client's behalf; that is recorded as an override.

## Create a post

1. Click **New post**.
2. Under **Post to**, pick the Facebook Pages and Instagram accounts.
3. Write the **Text**. Tick **Different text for Facebook and Instagram** if you want a separate text for each.
4. Optional: use **Write with AI**. Describe the post (for example "Diwali offer on teeth whitening") and the AI writes
   it. Once there is text, the box becomes **Rewrite with AI** ("shorter", "more playful", "add a question"). It writes
   for the chosen platforms (Instagram gets 5 to 10 hashtags, Facebook at most 3), uses your brand kit's business
   name, tagline, tone and facts, and puts placeholders in square brackets instead of inventing prices or links.
   Nothing is saved until you save the post. Each use counts as one AI request on the plan.
5. Under **Images or video**, click files from the **Library** or upload new ones. Up to 10 images make a carousel. A
   video goes on its own. Videos can be MP4 or MOV. Facebook and Instagram have their own size
   limits, so keep them reasonable. Use **Move earlier** and **Move
   later** to change the order.
6. Pick the **Format**: **Feed post** or **Reel (one video)** for a vertical short video.
7. Optional: **First comment (optional)**, for hashtags or a link posted as the first comment.
8. Optional: pick a **Date and time** (in your device's time zone). If you leave it empty, an approved post goes out as
   soon as it is approved.
9. Check the **Preview**, then choose:
   - **Save draft**: keeps it, even with problems.
   - **Send for approval**: sends it to approvers.
   - **Schedule**: goes out at the chosen time.
   - **Post now**: publishes straight away.

The composer checks the post as you type. Rules:

- Posts up to 5,000 characters; first comment up to 2,200.
- Instagram: needs at least one image or video, JPEG or PNG only (no GIF or WebP), captions up to 2,200 characters,
  at most 30 hashtags.
- Facebook: needs text or a photo or video. A video goes alone, not with other files.
- A Reel is one video and nothing else.

## The calendar

- Switch between **month**, **week** and **list** views and use **Previous** and **Next**.
- Drag a post to another day to move it (needs "Write and edit social posts"). Published posts can't be moved, and
  scheduled posts can only move to a time that hasn't passed.
- **Drafts without a date** are listed separately; drag one onto a day to plan it.
- A banner shows how many posts are waiting for approval; they are marked in the calendar.

## Approve or send back a post

Open a post that is waiting for approval:

- Click **Approve** (agency members who aren't on the client's team see **Approve (agency override)**). It goes out as
  scheduled.
- Or write **What should change?** and click **Send back**. The author gets the note.

Approvers are alerted in the bell and by email when a post is sent for approval, and the author is alerted when it is
decided. Changing an approved post's content removes the approval.

## After publishing

The post page shows each account's status: **Waiting**, **Publishing**, **Posted** or **Failed**. If something fails,
the author (then the account's admins) gets an alert.

- **Retry failed accounts** tries the failed accounts again.
- Failed posts are retried automatically up to 4 times with growing waits. If the Facebook connection has expired, the
  account shows **Reconnect**: use **Connect more or reconnect**.
- If the first comment fails, the post still counts as posted ("The first comment couldn't be added.").
- Published posts can't be edited. Deleting a post removes it from the planner only; anything already published stays
  on Facebook and Instagram.

## Bulk upload posts from a CSV

1. Upload any pictures and videos to the Library first.
2. Click **Bulk upload**.
3. Choose a **CSV file** (up to 1 MB and 100 posts). A sample file is offered. Columns, found by name:
   - **Date** (like `2026-12-25` or `25/12/2026`, day first) and **Time** (like `18:30` or `6:30 pm`), in the account's
     time zone,
   - **Text** ("Caption", "Post" or "Message" also work),
   - **First comment** (optional),
   - **Image** (optional; "Media", "Photo" or "Video" also work): Library file names or links, separated by `;` or `|`,
     up to 10.
4. Under **Post to**, pick the accounts.
5. Under **Add them as**, choose **Drafts (schedule them later)**, **Send for approval** (when approval is on) or
   **Schedule them for their date and time** (every row needs a date and time).
6. Rows with problems are listed by row number; the rest are still added. Instagram rows without an image can only be
   drafts.

## RSS feeds

Turn new items from a blog, YouTube channel or news site into posts.

1. Click **RSS feeds**, then **Add a feed**.
2. Enter the **Feed address** (an https link, for example a WordPress `…/feed` or a YouTube channel's
   `https://www.youtube.com/feeds/videos.xml?channel_id=…`), an optional name, and the accounts under **Post to**.
3. Write the post text. `{{title}}`, `{{link}}` and `{{summary}}` are filled in from the item (the summary is about
   300 characters). Facebook shows a link preview.
4. Under **New items**, pick **Save as drafts**, **Send for approval** or **Schedule**. For Schedule, under **When**,
   choose **As soon as it's found** or **One a day at a time** (the next free day, at most two weeks ahead, in the
   account's time zone). When approval is on, scheduled items wait for approval first.
5. Click **Add feed**.

How feeds behave:

- Items already in the feed when you add it are only remembered. Only new items become posts.
- Each read makes at most 5 posts (the newest); the rest are listed as skipped.
- Feeds are read about once an hour. **Check now** reads it within a minute. **Turn off** stops it. **Remove feed**
  deletes it; posts it already made stay.
- Instagram needs a picture, so feeds only make drafts for Instagram accounts.
- Each feed shows its **Latest items** (Already there, Post made, or Skipped) and any reading error. A feed that can't
  be read is tried again an hour later.
- Scheduling from a feed needs "Schedule and publish social posts".

## Comments and DMs

Once "Comments and messages" are on for an account, new Facebook and Instagram comments, Messenger and Instagram DMs,
and Instagram story replies and mentions arrive in [Conversations](/help/conversations). The person is matched to a
contact, or a new contact is created (source "Facebook" or "Instagram").

From a comment in the inbox you can:

- **Reply publicly**: posted under the comment.
- **Private reply**: a DM answering the comment. Meta allows one per comment, within 7 days.

DMs can only be sent while the 24-hour window is open (the person messaged that Page or account in the last 24
hours). There are no cold DMs. Text limits: Facebook comments 8,000, Instagram comments 2,200, Messenger 2,000 and
Instagram DMs 1,000 characters. Files and "Send later" are not available on these channels.

## Insights

Click **Insights** to see **Followers (all accounts)**, **Posts published**, and reach, impressions and engagement per
post for 7, 30 or 90 days. Numbers come from Meta for posts published from the planner. They refresh on their own
(hourly for the first 2 days, then less often, up to 90 days), and follower counts refresh every few hours. On a post's
page, **Refresh numbers** updates them now (at most every 2 minutes). Some numbers aren't available for every post type.

## How it connects

- **Automations**: triggers for a new Facebook or Instagram comment (any post or picked posts), a comment with a
  keyword, a new DM, and an Instagram story reply or mention. Steps: **Reply to the comment**, **Private reply to the
  commenter (DM)** and **Send a Facebook / Instagram DM** (skipped outside Meta's limits). See
  [Automations](/help/automations).
- **Library**: post images and videos come from the [Library](/help/library) (a Social folder).
- **Brand kit**: Write with AI uses the account's brand kit ([Account settings](/help/account-settings)).
- **Conversations**: comments and DMs land in [Conversations](/help/conversations).

## Use it from AI apps (MCP)

- `list_social_accounts`, `list_social_posts`: connected accounts and posts with their status and numbers.
- `create_social_post`, `update_social_post`, `review_social_post`, `delete_social_post`: write, change, approve or remove posts.
- `reschedule_social_post`: move a post to another time (as dragging it on the calendar).
- `retry_social_post`: try a failed post again now.
- `refresh_social_insights`: update a published post's numbers now.
- `import_social_posts`: bulk upload up to 100 posts, as the CSV upload does.
- `remove_social_account`, `update_social_settings`, `turn_on_social_comments`: disconnect an account, turn client approval on or off, and turn on comments and messages. Connecting accounts happens in the app.
- `list_social_feeds`, `save_social_feed`, `set_social_feed_status`, `delete_social_feed`: RSS feeds.

## Troubleshooting

- **"No Facebook Page or Instagram account is connected yet."** Connect one under **Accounts** (needs "Connect
  Facebook and Instagram accounts"). You can still write drafts.
- **"Facebook didn't share any Pages. Connect again and tick the Pages to publish to."** Connect again and tick the
  Pages in Facebook's window.
- **An account shows Reconnect.** The Facebook connection expired or was removed. Click **Connect more or reconnect**.
- **"Comments and messages couldn't be turned on for every Page"** Click **Turn on** next to the account.
- **"Instagram needs at least one image or video."** Add a JPEG or PNG image or a video.
- **"That time has passed. Pick a later time, or use Post now."** Choose a future time.
- **"This post has been published (or is being published), so it can't be changed."** Create a new post instead.
- **"Only failed posts can be tried again."** Retry only works on failed or partly failed posts.
- **"That address isn't an RSS or Atom feed."**, **"The feed didn't answer within 10 seconds."** or **"The feed is
  larger than 2 MB."** Check the feed address in a browser; use the feed link, not the website's home page.
- **"Put {{title}}, {{link}} or {{summary}} in the post's text."** Feed posts need at least one placeholder.
- **"That file is larger than 1 MB."** or **"We couldn't read that file. Is it a valid CSV?"** Save the sheet as CSV
  (File → Download or Save as → CSV) and keep it under 1 MB.
- **Instagram comments and DMs don't arrive.** Check that "Allow access to messages" is on in the Instagram app, and
  reconnect accounts connected before comments and DMs were added.
