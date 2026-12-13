---
title: Webinars
summary: Run live or evergreen webinars with a registration page, reminder emails, a webinar room with chat, offers, polls and handouts, a host console for live sessions, and attendance and watch-time analytics.
area: webinars
position: 180
---

Webinars gives you everything for a masterclass that sells: a registration page, reminder emails, a webinar room with your offer button at the right moment, and tracking of who registered, attended, stayed to the pitch and clicked the offer.

There are two kinds:

- **Evergreen**: a recording that plays as if live, at the times you set (daily times, one-off dates, "just in time" or "watch now").
- **Live**: you go live on YouTube at a set time and paste the stream's link (or run it on Zoom or Google Meet), and run the session from the host console.

Open it from **Webinars** in the account's menu. The list shows each webinar with its status (**Live** when registration is open, or **Draft**), its schedule, and how many registered, attended and clicked the offer.

## Who can use it

- The account's plan must include the **Webinars** module.
- **Open webinars** (webinars.view) lets someone see webinars, their questions, analytics and registrants.
- Creating webinars, changing settings and running the host console is for admins (account owners and admins, and your agency's team). Others see "Only admins can change webinar settings."

## Create a webinar

1. Click **New webinar**.
2. Enter a **Title** and click **Create**. The webinar opens on its **Setup** tab.
3. Fill in the settings below and click **Save** (the bar at the bottom says "Unsaved changes" until you do).
4. When you're ready, set **Registration** to **Open** and save.

A webinar page has five tabs: **Setup**, **Moments**, **Questions**, **Analytics** and **Registrants**. The header shows **Registration page** (opens it in a new tab) and, for live webinars, **Open host console**.

## Setup

### Details

- **Title** and **Description (registration page)**.
- **Type**: **Evergreen (a recording that plays as if live)** or **Live (you stream at a set time)**.
- **Registration**: **Closed (draft)** or **Open**.
- **YouTube live link** (live webinars): the link of your YouTube live stream, such as youtube.com/live/…, youtube.com/watch?v=… or youtu.be/…. The webinar page plays it. A channel page (youtube.com/@yourname) isn't the stream and is refused. See "Get your YouTube live link" below.
- **Video link** (evergreen webinars): a video from your Library (click **Add from Library** next to the field; MP4 or MOV, up to 50 MB), or a YouTube (unlisted is fine) or Vimeo link. Longer videos: upload them to YouTube (unlisted) or Vimeo. YouTube videos play in your own player, with no YouTube logo, links or suggested videos, and no skipping ahead. Library videos also play in your own player and stay at the session's time with no skipping. Google Drive links can't be added any more: Google limits how often a Drive file can be played, so attendees of a busy webinar get stuck. A Drive video saved earlier still plays, with a warning under the field to replace it.
- **Length (minutes)**: 5 to 600.
- **Time zone**.
- **Live session** (live only): the date and time.
- **Held on Zoom, Google Meet or another platform? Its link** (live only, optional): leave it empty to use the built-in webinar room. If you use it, share the tracked join link shown under it instead: people who come through it are marked as attended and then sent on to your Zoom or Meet link.
- **Replay available for (hours)**: up to 720; 0 turns replays off.
- **Pitch starts at (minute)**: optional; if empty, the first offer's time is used. Watch-time reports show who stayed to this point, and automations can start when someone stays to it or leaves before it.
- **Tag registrants**: comma-separated tags (up to 20).
- **Registration password**: optional, at least 4 characters. Registrants must enter it.

You can't open registration until the webinar has a video or stream link (or, for a live webinar, a Zoom or Meet link).

### Schedule (evergreen)

Sessions show in each visitor's own time zone. You need at least one way to offer a session:

- **Daily session times** (up to 12), with **On these days** (none selected means every day).
- **One-off sessions** on specific dates and times.
- **Blackout dates** for holidays and days off.
- **Just in time**: a session that starts within minutes of registering (every 5, 10, 15, 20, 30 or 60 minutes).
- **Watch now**: starts the moment they register (on demand).
- **Sessions to offer**: how many upcoming scheduled times the registration page lists (1 to 20, default 6).
- **Late-join limit (minutes)**: anyone who arrives later than this goes to the next session. 0 lets anyone join late.

A preview shows the next sessions.

### Room

What attendees see around the video:

- **Host name** and **Host title**.
- **Chat**: **Chat with the scripted messages (attendees' messages come to you)**, **Q&A only (questions come to you privately)** or **Off**.
- **Reactions**: clap, thumbs-up and heart buttons.
- **Show an attendee count**, from a minimum to a maximum: it rises as people join, holds, and eases off near the end.

### Reminder emails

Registrants get emails from your connected email account, with times in each person's own time zone. Each can be turned on or off and its subject and text edited (merge fields: `{{first_name}}`, `{{webinar}}`, `{{date_time}}`, `{{link}}`). **Reset to the default wording** restores the original.

- **Confirmation** (right after they register)
- **24 hours before**
- **1 hour before**
- **15 minutes before**
- **We're live** (when the session starts)
- **Replay (attended)** and **Replay (missed)** (after the session)

### Registration page

The **Registration page** card has the link to copy and a QR code. Share it, use it in ads, or link a page's button to it. Visitors enter **Your name**, **Email** and a **WhatsApp number**, pick a time under **Choose a time** (or "Watch now"), and click **Save my seat**. Each registrant becomes a contact (with your tags) and gets their own room link.

## Moments

Moments are things that appear at a set second of the session, for everyone in it. Add them with the buttons at the top:

- **Chat**: a scripted chat message (name and message). Use **Import chat** to paste a chat script (one per line: time, name, message, with the time as 75, 1:15 or 1:02:03). **Remove all chat** clears scripted messages.
- **Offer**: an offer card with a headline, short description, image link, **Button text**, **Button link** (for example a checkout link from Payments), an optional **Countdown (minutes)**, optional **Spots left**, and **Hide again at**.
- **Poll**: a question with options, how long it stays open, and **Show results after answering**.
- **Handout**: a name and a link (Drive, Dropbox and so on) attendees can download.
- **Announcement**: a text banner above the video, with **Hide again at**.

Filter the timeline by type. Moments must fall within the webinar's length. Click **Save** when done.

## Run a live webinar (host console)

Click **Open host console** on a live webinar.

- **Your stream**: shows whether the stream is being received ("Not receiving yet: start streaming from OBS / StreamYard") and a preview.
- **Go live** starts the session for everyone; **End** ends it ("End the webinar for everyone?").
- **Offers**, **Polls** and **Handouts**: **Share** or **Open** the ones you added in Moments, and **Close** a poll.
- **Banner**: show a line of text above the video, or **Hide banner**.
- **Chat mode**: **Chat open to everyone**, **Questions only** or **Chat off**.
- Messages: write as the host to everyone, answer a person publicly or **Privately**, and pin, highlight or hide messages.
- **People (N in the room)**: see who's in the room and mute or **Unmute** someone.
- After it ends, **Make an evergreen copy of this session** creates a new evergreen webinar that replays it with the same chat, offers, polls and handouts at the same seconds.

### Get your YouTube live link

The app doesn't connect to your YouTube account. You go live on YouTube yourself and paste the link. Next to **YouTube live link** in Setup, **How do I get this link?** shows the same steps:

1. In **YouTube Studio**, click **Create** → **Go live**, then choose **Webcam**. It streams from your browser, so you don't need a stream key or any software.
2. Give it a title and set the date and time. Unlisted is fine.
3. Click **Share** and copy the stream's link.
4. Paste it in **YouTube live link** and save.

**Do it a day early.** The first time a channel goes live, YouTube has to turn on live streaming, which can take up to 24 hours.

Tip: to show slides or share your screen, use **StreamYard** (free, in the browser) and stream to YouTube, then paste that stream's link.

On the day, start the stream on YouTube first, then press **Go live** in the host console.

If your account still has a YouTube sign-in from the old **Connect YouTube**, the Setup tab shows **Old YouTube connection**. Click **Remove the old YouTube connection** to delete it.

## Questions

Questions and chat messages attendees send from the room show here, with the session and the moment they asked. Type an answer and click **Answer** (or **Update answer**); the attendee sees it in their room. **Hide** removes a question from view. The tab shows a count of questions waiting.

## Analytics and registrants

**Analytics** shows:

- **Funnel**: past sessions from registering to clicking the offer.
- **Sessions**: each session's registered, attended and offer clicks.
- Tiles: **Registrations**, **Show-up rate**, **Average watch time**, **Offer clicks**, **Replay viewers**, **Handout downloads** and **Questions**.
- **Still watching, by minute** and **Registrations per day**.
- **Watch time** (counted while the video plays and the page is open, on the built-in webinar page): watched, **Stayed to the pitch**, average watched and rejoins, plus a table of each attendee's watch time, percent, pitch (Stayed or Left before), joins, skips and last seen (top 200; the CSV has everyone).
- Poll results.
- **Download watch time (CSV)** and **Download registrants (CSV)**.

**Registrants** lists everyone with their session, whether they attended and whether they clicked the offer. Names link to the contact.

## How it connects

- **Automations** triggers: "Registered for a webinar", "Attended a webinar", "Missed a webinar (no-show)", "Clicked a webinar offer", "Watched a webinar for X minutes", "Stayed to the webinar pitch" and "Left a webinar before the pitch". Steps include **Register for webinar** and a wait until the webinar's event time. See [Automations](/help/automations).
- **Funnels**: webinar funnel types create a linked webinar for you. See [Funnels and websites](/help/funnels-and-websites).
- **Payments**: use a product's checkout link as an offer's button link. See [Payments](/help/payments).
- **Reporting**: webinar sign-ups, attendance and offer clicks show on [Reporting](/help/reporting), and goals can count webinar registrations ([Goals](/help/goals)).
- **Conversations**: the composer's **Links** menu can insert a webinar's registration link.

## Use it from AI apps (MCP)

- `list_webinars`: webinars (evergreen and live) with registration counts.
- `get_webinar_analytics`: a webinar's funnel (registered, attended, stayed, clicked the offer, bought) and sessions.
- `list_webinar_registrations`: who registered and whether they attended.

## Troubleshooting

- **"Pick the date and time of the live session"**: a live webinar needs its **Live session** date and time.
- **"Add at least one session time, date, "just in time" or "watch now""**: an evergreen webinar needs a way to offer sessions.
- **"Add the video or stream link (or, for a live webinar, the Zoom or Meet link) before publishing"**.
- **"The pitch time is after the end of the webinar"** or **"A poll is set after the end of the webinar"**: move it inside the webinar's length, or make the length longer.
- **"Use a password of at least 4 characters"**.
- **"Go live first."** In the host console, sharing offers, polls and banners needs the session to be live.
- **"This is an evergreen webinar; it runs by itself."** The host console is for live webinars only.
- **Visitors see "Registration is closed for now."** Set **Registration** to **Open** and save.
- **"That's your channel's page, not the stream."** In YouTube Studio, open the stream, click **Share** and copy its link (youtube.com/live/… or youtu.be/…).
- **"That isn't a YouTube live link."** Paste a youtube.com/watch?v=…, youtube.com/live/… or youtu.be/… link.
- **YouTube Studio doesn't let you go live yet**: a channel's first live needs YouTube to turn on live streaming, which can take up to 24 hours. Set it up a day early.
- **Attendees see "The video can't play right now"** (a Google Drive video saved earlier): Google pauses a Drive file after many recent views. Replace the video link with a Library video, or a YouTube (unlisted) or Vimeo link.
- **"Google Drive videos aren't supported for VSLs and webinars"** when saving: upload the video to the Library (MP4 or MOV, up to 50 MB) and pick it with **Add from Library**, or use a YouTube (unlisted) or Vimeo link.
- **Watch time is empty with Zoom or Meet**: watch time is only counted on the built-in webinar page. Attendance through the tracked join link is still recorded.
