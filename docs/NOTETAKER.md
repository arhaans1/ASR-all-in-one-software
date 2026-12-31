# Meeting notetaker

Records Google Meet calls, writes down who said what, and sums them up. A bot on its own server (`services/meeting-bot`)
joins the meeting as "<agency> Notetaker" (**Rename** on the Meetings tab), records sound only, and hands the file straight to R2. The app
transcribes it with Groq and writes the summary, action items and key decisions.

Everyone in the meeting sees the notetaker in the list of people, someone has to let it in, and it says in the meeting's chat
that it's recording. In many places the law asks for more: the window that starts a recording says so too.

## Who may use it

Recording and transcribing cost ASR money, so the notetaker is **off everywhere** until someone turns it on, twice:

1. **The agency**: Super admin → All agencies → **Notetaker** (`meeting_agency_access`, `app.meeting_set_agency_access`; super admins only).
2. **Each account**: Agency settings → **Meeting notetaker** (`meeting_account_access`, `app.meeting_set_account_access`; the agency's owners and
   team managers). It counts only while the agency's switch is on.

No row means off, so agencies and accounts made later start off. One rule, `app.meeting_enabled(sub_account_id)`, is asked in the database when someone sends the
notetaker (`app.meeting_record`), when a booking would plan it, again when the bot asks for work (`app.meeting_bot_sync` never hands out a
meeting of an account that's off), and before anything goes to Groq (`app.meeting_run_claim`, `app.meeting_retry`). The pages hide **Record a
meeting** and lock **Auto-record meetings** too, but that's only for show.

Turning a switch off stops recordings going on, cancels planned ones (`access_off`) and leaves new transcripts unmade; the part recorded so far is
kept and can be played, and **Retry** transcribes it once it's on again. Turning it on plans upcoming bookings on auto-record calendars and Client Hub meetings again;
pasted links that were canceled aren't.

Migration `1540_notetaker_access` turned it on for ASR Media Pro, for its own account and the Meta App Review Demo account, and
turned on Auto-record for its "CAM™ Coaching Business Scaling Call" calendar.

### Client Hub meetings

**Schedule Meeting** in a client's chat has **Record with the notetaker**, ticked by itself when someone from the client is invited
(`comm_meetings.notetaker`). The recording is planned once the invite has made the Google Meet link. These are the agency's own meetings, so they
count under the agency's **own account** (`sub_accounts.kind = 'internal'`; `meeting_recordings.counts_for_agency`, `app.meeting_allowed`): they're recorded while that account's
switch is on, whatever the client's says. **Record a meeting** with a pasted link needs the client's own switch. An account's own My team chats are never recorded.

## Where it shows

- **Calendar → settings → Auto-record meetings** (`calendars.auto_record_meetings`, off by default; `auto_record_meetings`
  over MCP). Every booking with a Google Meet link gets a recording, linked to the booking's contact. Triggers on
  `appointments` keep it in line: it moves, gets a new link and is canceled with the booking, also when the link only comes
  later from the calendar sync. Turning it on takes along bookings still to come; turning it off cancels theirs.
- **Contact → Call Recordings** (`?tab=recordings`): that contact's meetings.
- **Client Hub → Meetings** (`?c=<client>&tab=meetings`): the agency's own meetings with that client (Client) or about it
  (Internal). For the agency's team only: the client's people never see this tab or its files. A client's contacts'
  meetings are on their contact page, not here.
- **Record a meeting** on both: a pasted Meet link, now or at a time within 90 days. The same link isn't recorded twice at
  the same time.

Each recording is a closed row (title, date, length, status) that opens to the rest: `RecordingRow` in
`apps/web/src/components/meetings/recording-row.tsx`, which the Client Hub's call recordings use too.

Each recording has a player, the transcript with names and times (click a time to jump there), a search, the
summary, action items with their owner, and key decisions. **Stop recording** keeps what was recorded so far. **Delete**
removes the row, the words and the sound.

## How it works

1. `meeting_recordings` holds one row per meeting: `scheduled` → `joining` → `recording` → `ready`, or `failed` / `canceled`.
2. The bot asks the app every 15 seconds what to do. From 90 seconds before the start it gets the meeting, with a claim.
3. It opens Meet in Google Chrome with camera and microphone off, signed in to its own Google account when it has one, joins or asks to join,
   and waits up to 15 minutes to be let in. Each
   meeting plays into a sound device of its own, so meetings at the same time never mix.
4. It turns on captions only to see who speaks, and writes down names and times, not the caption text.
   Video is hidden and never recorded; the small window keeps what Meet sends small.
5. It leaves when the meeting ends, when it has been alone for 2 minutes, when someone presses Stop, or after 150 minutes.
6. It gets a one-time address for one file and puts the sound there: Opus, 20 kbit/s, about 9 MB an hour.
7. The app sends Groq a signed link (or the file), matches the words with who spoke then, and sums it up. This starts at once
   (`/api/meetings/run`) and the jobs tick picks up whatever was left.

If a server restarts during a meeting, it hands in the part it had. A bot that goes quiet while joining is replaced (3 tries while the
meeting lasts); one that goes quiet while recording marks it failed after 10 minutes. The bot can still hand in that file afterwards.

### When it doesn't get in

The bot then sends the reason, what the page said (up to 3,000 characters, and whether it was signed in) and a small picture of it. Both show under
**What the notetaker saw** on the meeting, to people who manage its recordings, and the text is in the bot's log. The picture is in R2's private
bucket (`<account>/meetings/<id>/join.jpg`, `meeting_recordings.join_shot`; the text is `join_detail`), opened through
`/api/meetings/<id>/join-shot` (the person's own read of the row, then a 10-minute link) and removed with the recording.

| Reason | What happened |
|---|---|
| `google_blocked` | "You can't join this video call": **Google** said no before anyone was asked. Guests from a data center get this a lot |
| `google_signed_out` | The same, or "sign in", because the notetaker's Google sign-in has ended: make a new one |
| `denied` | "Denied your request to join": **someone in the meeting** pressed Deny |
| `not_admitted` | It asked, and nobody answered |
| `sign_in_required` | The meeting only takes signed-in people, and the bot is a guest |

## As a guest of the event

Google lets people on a calendar event's guest list straight in. So when the notetaker is going to record a booking (Auto-record) or a
Client Hub meeting, its Google account (`NOTETAKER_GOOGLE_EMAIL`, default `asr.teamoperations@gmail.com`) is added to that event's guests, and
nobody has to press Admit.

- `syncNotetakerGuests` (`packages/core/src/meetings.ts`) does it right after a Client Hub meeting's invites went out, and the jobs tick does the
  rest within a minute or so. `app.meeting_guest_claim` hands out what's due and asks `app.meeting_allowed` first; `meeting_recordings.guest_email` and `guest_event_id` say where it was added.
- It's taken off again when the recording is canceled: **Don't record**, Auto-record or an account's or the agency's switch turned off. A
  Client Hub meeting whose box is unticked never gets it.
- Google writes to nobody (`sendUpdates=none`), and the other guests and their answers stay as they are. Guests who can see the guest list do see the address.
- Google Calendar only, and only events whose own Meet link is the one recorded. Someone still has to press Admit for pasted links, meetings
  without a connected calendar, and when the bot isn't signed in as that same account.
- When Google says no (the calendar was disconnected, say), it's tried again after 2 minutes, then ever longer up to 6 hours. The booking isn't affected.
- `NOTETAKER_GOOGLE_EMAIL=off` invites nobody, and takes it off events still to come.

## The bot's API

`POST /api/meeting-bot/<step>` with `Authorization: Bearer <MEETING_BOT_SECRET>` (at least 32 characters, compared in
constant time). JSON in and out. Without the setting every step answers 503; a wrong secret 401; a claim it doesn't hold 409.

| Step | Body | Answer |
|---|---|---|
| `sync` | `worker`, `version`, `capacity`, `free`, `active: [{ id, claim, state }]` | `jobs` to join, `stop`: ids to leave |
| `upload` | `id`, `claim`, `mime` (`audio/webm`, `audio/mpeg`) | `url`, `headers`: PUT the file there |
| `finish` | `id`, `claim`, `mime`, `durationMs`, `startedAt`, `participants`, `turns: [{ s, e, n }]` | the app checks the file in R2, then transcribes |
| `failed` | `id`, `claim`, `error` (a code of `MEETING_ERRORS`), `retry`, optional `detail` (what the page said) and `shot` (a JPEG, base64) | `status` now |

The bot has no database login and no R2 keys: with the secret alone, someone could see the links of meetings about to
start and hand in sound for meetings it holds, never read a recording.

## Who can see what

- `kind = 'contact'`: people with Contacts who can open that contact (data scope applies). Recording needs the right to edit contacts.
- `kind = 'client'` or `'internal'`: the agency's team on that client (`app.comm_team_on`), never a client's people.
- Rows are read through RLS and written only by the `app.meeting_*` functions. Stop, delete and retry check `app.meeting_can_manage`.
- The sound is in R2's **private** bucket, `<account>/meetings/<id>/audio.webm`, and not at the public `files.asrcdn.com`:
  a public address would let anyone with the link listen. `/api/meetings/<id>/audio` checks the person's own read of the row, then
  sends the browser to a signed link (4 hours), so it still streams from R2 and not through the app.
- Deleting a recording or its contact queues the file in `storage_trash`; the jobs tick removes it. A deleted account's files
  go with the rest (docs/R2.md).

## Alerts

The notetaker sends none: no in-app alert, push or email when a meeting is recorded, written up or failed. The page shows how
each one went. If alerts are ever added, they follow docs/PUSH.md "Who gets an account's alerts": only people **on that client
account** hear about its meetings. An agency's owners and admins don't get them for having agency-wide access, and there's no
fallback to the agency.

## Settings

| Where | Setting | What |
|---|---|---|
| Vercel and the bot's server | `MEETING_BOT_SECRET` | `openssl rand -hex 32`, the same on both |
| Vercel | `GROQ_API_KEY` | Speech to text, and summaries for agencies without an AI key |
| Vercel, optional | `GROQ_TRANSCRIBE_MODEL` | Default `whisper-large-v3-turbo` |
| Vercel, optional | `MEETING_SUMMARY_MODEL` | Groq's model for summaries, default `openai/gpt-oss-120b` |
| Vercel, optional | `NOTETAKER_GOOGLE_EMAIL` | The Google account it joins with, invited to events it records. Default `asr.teamoperations@gmail.com`; `off`: nobody |
| Vercel | R2's settings | docs/R2.md: recordings are only stored in R2 |

Summaries use the agency's own AI key (Agency → AI settings) when it has one, else `GROQ_API_KEY`. One Groq key and the bot's
places are shared by every agency it's turned on for; there's no limit per agency beyond the switches.

Until something is set up nothing breaks: the page says what's missing, meetings can still be planned (they fail with "The
notetaker was offline or busy" if no bot comes), and a recording made without `GROQ_API_KEY` can be played and is transcribed once the key is there.

## Setting it up

1. Apply migrations `1537_meeting_notetaker`, `1540_notetaker_access` and `1541_notetaker_guest` (they only add) and deploy.
2. Add the settings above in Vercel (Production), and deploy again so they're read.
3. Set up the server: `deploy/meeting-bot/README.md`.
4. Turn it on for an agency and an account ("Who may use it").
5. Try it: Client Hub → a client → Meetings → **Record a meeting** with a Meet link you have open, and press Admit.

## Its own Google account

Without one the bot joins as a guest, and Google blocks guests that come from a data center: "You can't join this video call", without
anyone in the meeting being asked. So it needs a Google account just for itself (`asr.teamoperations@gmail.com`). People then see that
account's name, not each agency's notetaker name: give the account a name like "ASR Notetaker". How: `deploy/meeting-bot/README.md`.

The sign-in is a file made on someone's computer (`MEETING_BOT_GOOGLE_STATE`). Google renews its cookies all the time, so the bot keeps the
renewed session on its own volume (`/data/google-state.json`) after each meeting and twice a day, and goes back to the file only when a newer one
is put there. At the start its log says whose sign-in it has, or that it has ended.

It runs Google Chrome itself, on a screen (Xvfb), with Chrome's own name, version and window size, types like a person and asks once every few seconds
at most. It doesn't pretend to be another device or hide that it's the notetaker: its name, its tile and its chat message say so.

## Limits

- 25 MB per file is what Groq takes: 150 minutes at 20 kbit/s. Longer meetings are cut there; a bigger recording says so instead of being transcribed.
- 4 meetings at once per server (`MEETING_BOT_CAPACITY`). A fifth waits for a free place while its meeting lasts. More servers
  with the same secret share the work.
- Names come from Meet's captions, or without them from whose tile shows sound (a shared tab's sound counts as its presenter's). With captions unavailable, or two people talking at once, a line can have the wrong name or
  "Unknown".
- Whisper writes words over silence. Lines are left out when it doubts them itself, and short or doubtful ones also when nobody in Meet was speaking within 3
  seconds (`madeUp` in `packages/core/src/meetings.ts`). A clear, longer line stays as "Unknown", in case Meet missed the speaker.
- Google Meet only: Zoom and Teams links aren't recorded.

## When Google changes Meet

Joining and names depend on Meet's page, which Google changes without notice. Everything that knows it is in
`services/meeting-bot/src/meet-page.ts`, by its English labels. Signs: every meeting fails with "had a problem joining", or
transcripts lose their names or show words like "keep_off", which are Meet's icons (each is a word in an icon font). `docker compose logs` shows the step; fix that file, then run `deploy/meeting-bot/update.sh`.

## Tests

`packages/db/test/meeting-recordings.test.ts` and `rls.test.ts` (who sees what, bookings, the bot's claims),
`packages/core/test/meetings.test.ts` (Groq and the summary, faked), `services/meeting-bot/test/` (the bot against a stand-in Meet
page), `packages/core/test/notetaker-guests.test.ts` (the guest list, with Google faked), `apps/e2e/tests/350-meeting-notetaker.spec.ts` (the whole path, with the test as the bot and Groq mocked). None joins a real meeting.
