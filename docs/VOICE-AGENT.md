# Calls with the voice Account Manager

Clients can call the agency's Account Manager from **Team Chat** → **Call Account Manager**, next to the people they can call. It answers straight away, on
as many calls at once as there are clients. Who it is, what it's trained on, its switches and keys: docs/AI-BRAIN.md.

## Who can call

`app.voice_agent_card(sub)` is the one rule for what a client sees: the account's switch is on, a voice key is in use (the account's own, else its
agency's), and the month's minutes aren't used up (`ai_brains.monthly_minutes`). Null: the picker shows people only. Agency staff never see it on a
client's page; they have **Test call** in AI settings → AI agents (people with AI settings), which isn't tied to an account.

## One call

1. `start` (`/api/voice-agent`) makes the `voice_agent_calls` row as the person (`app.voice_call_start`). One call per person: starting another ends it.
2. `connect` builds the instructions and opens the line with the provider. The training comes from the agency's brain; the client's own details
   (`clientContext`: projects, ads and sales of the last 30 days, meetings, bookings, the latest chat) are read **as the caller, under RLS**. Only their
   invoices and plan with the agency and the summaries of their earlier calls come through `app_service` functions, which check the person again.
3. With a provider's own voice agent the browser talks to the provider itself: no sound passes through our servers. In mixed mode (below) each turn goes
   through `/api/voice-agent/turn`. Either way the key never leaves the server: the browser gets an SDP answer, a one-time token, a signed address, or
   nothing at all.
4. Every 12 seconds the page sends what was said (`beat`) and hears whether the call may go on. The database ends it at the time limit, and when
   beats stop for over a minute (`app.voice_calls_settle`, on the minute tick).
5. Tools go through `tool`, which checks again that it's the person's own live call and does things only in that call's account.
6. `end` closes it and adds the call's line in **# General**.

Most of one call's cost is time, so the limits are: longest call, minutes per client each month, one call per person, and ending calls whose page went away.

## Providers

One adapter each in `packages/core/src/voice/` (server) and one client each in `apps/web/src/components/voice-agent/clients.ts` (browser), both saying the
same things to the rest (`AgentEvents`).

| | Line | What the browser gets |
|---|---|---|
| Sarvam AI | Mixed mode, always | Nothing: turns go through our server |
| ElevenLabs Agents | WebSocket, PCM | A signed address. One agent per key, changed only when the training changes; the caller's own part is filled in per call |
| ElevenLabs with another AI thinking | Mixed mode | Nothing: turns go through our server |
| Google Gemini Live | WebSocket, PCM 16 kHz in, 24 kHz out | A one-time token with the whole session locked in it |
| OpenAI Realtime | WebRTC, messages on a data channel | The SDP answer |
| xAI Grok Voice | WebSocket, PCM 24 kHz | A one-time client secret |

Sarvam and ElevenLabs are offered first: they have the natural Indian voices. The requests follow each provider's published API and SDKs; try a new
provider with **Test call** before clients use it. Gemini may close a line after about ten minutes; the call then ends.

To add one: an entry in `VOICE_PROVIDERS`, an adapter (or, to hear and speak only, an entry in `SPEECH`), and a browser client if it speaks a new
protocol. A phone line later is another way to carry the same call (`VoiceConnect`): calls, tools, limits, words and summaries don't change.

### Mixed mode

One provider hears and speaks (Sarvam AI or ElevenLabs, `voice/speech.ts`), another model thinks: "Who does the thinking" next to the key. For Sarvam the
default is Sarvam's own chat model, so one key is enough. Otherwise it's one of the key owner's AI connections (`ai_voice_keys.mind`, `mind_model`):
an agency's voice key uses the agency's AI keys, an account's own voice key the account's (or its agency's, by the usual rule). That provider bills its
own key; these calls aren't added to the AI spend page.

- The page (`turn-agent.ts`) hears when the person starts and stops talking, and posts the turn's sound (16 kHz PCM, up to a minute).
- `runVoiceTurn` (`packages/core/src/voice-turns.ts`) writes it down, thinks, runs tools through `runVoiceTool`, and speaks sentence by sentence while the
  answer is still being written. The answer comes back as lines of JSON (`VoiceTurnEvent`) with the sound in them. Nothing of the sound is kept.
- Talking over it aborts the request and everything it started; the agent remembers only the sentences that were heard.
- What the agent was told is kept in `voice_agent_calls.session` while the call is on (nobody can read it: `app.voice_turn_load`, `app_service`, only the
  live call of that person) and cleared when it ends.

### Voices

**Choose a voice** lists the voices of the key owner's account at the provider, cloned ones first, and ElevenLabs' library (Hindi ones, or what was
searched). Using a library voice adds it to their ElevenLabs account. The key is opened on the server only after `app.ai_voice_key_can_set` passed for the
person (`packages/core/src/voice-voices.ts`).

`OPENAI_REALTIME_URL`, `XAI_VOICE_URL` and `ELEVENLABS_URL` point the server at other addresses (a provider's own region, for instance).

## Actions

What it can do on a call is `VOICE_TOOLS` in `packages/core/src/voice-tools.ts`, run by `useVoiceTool` behind `runVoiceTool`. Every one is checked again on the
server: the person's own live client call (`app.voice_call_live`), in that call's account, whatever the model says. Each is a row in `ai_agent_actions`. On a **test
call** nothing changes: it says what it would have done.

| Tool | What happens |
|---|---|
| `find_meeting_times`, `book_meeting` | The agency's **Meetings it can book** (`voice_meeting_types`: who holds them, length, days and hours). Free time is what's left after Client Hub meetings, bookings, blocked time and the person's connected calendars (`personBusy`). The database picks and books under a lock, so two callers can't take the same time (`app.voice_book_meeting`); the meeting is the holder's own, in the client's **# General**, with the usual invites, reminders and notetaker rule |
| `create_task` | A task on the Account Manager's board, for this client (`app.voice_add_task`) |
| `add_note` | A note on the call, for the agency only (`app.voice_add_note`) |
| `request_callback` | The normal callback request, as the client |
| `block_calendar`, `unblock_calendar` | Whole days off on the client's own booking calendars |
| `hand_off` | Ends this call and rings a person who is available, from the client's own page |
| `find_actions`, `run_action` | The app's MCP tools, as the person on the call (RLS, their own role) and only in this account: anything can be looked up, and only what `VOICE_CHANGES` names can change something (`apps/web/src/lib/agents/tools.ts`). Sending, publishing, paying and deleting aren't there: it makes a task instead |

Someone who books a meeting, gets a task or a note is told by a `voice_agent` notification.

## Outgoing calls

It calls a client's person in the app, like a teammate does: the ring on their open pages, push and CallKit on their phones (`comm_call_alert_claim('voice', …)`,
`comm_call_ring_state`), up to a minute, then a **Missed call** line in the chat. Answering moves the call to `starting` on one device only (`app.voice_call_accept`) and goes on
like any other call, with the **brief** in its instructions.

- **Now**: Client Hub → the client → Calls → **Have it call now** (`app.voice_call_client`: the agency's team on that client, the account's own people, one call at a time).
- **Scheduled** (`voice_call_schedules`): every week on chosen days, before each meeting in the client's chat, or once. `next_run_at` is set by a trigger. The minute tick
  (`runVoiceSchedules` in `/api/voice-agent/run`, `app.voice_schedules_run`) rings what's due; what couldn't ring says why on the schedule (`last_error`). More than an hour late isn't called.

Everything the switch, the provider and the minutes say for incoming calls holds for these too (`app.voice_agent_ready`).

## Recording, words and summary

Every client call is recorded in the client's own page (both voices mixed) like calls with people (docs/COMM-HUB.md "Call recordings"): same bucket,
same parts, same retention, and **"This call is being recorded"** on their screen. The person on the call may upload their own call's parts and nothing
else; they can't play them. The words come from the call itself, so no speech-to-text is paid for. A summary with to-dos and decisions is written
afterwards with the agency's own AI key (`runVoiceSummaries`, `/api/voice-agent/run` and the tick), and the next call starts knowing it.

The agency sees calls in **Client Hub → the client → Calls** and in AI settings → AI agents → **Calls and minutes**. Clients see only the call's line.

## What clients see

The agency's display name and photo, "Account Manager", and the agency's **Call notice** when it wrote one. Never "AI". It isn't told to deny being one:
asked sincerely, it says it's the agency's digital account manager and that a teammate can join. Providers' own rules on telling callers are shown next to each key.
