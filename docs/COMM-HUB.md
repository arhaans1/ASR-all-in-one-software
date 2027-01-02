# Communication Hub

One place for an agency to talk with every client and with its own team. Phase A (this document) is the agency's
**Client Hub** and the client's **Team Chat**. Phase B (tickets, more MCP tools) and Phase C plug into the extension
slots below; nothing here references the Community (docs/COMMUNITY.md) or member chat.

- Agency: **Client Hub**, `/agency/<id>/chat` (the agency menu's former "Team chat", same section key `chat`).
- Client account: **Team Chat**, `/s/<sub>/team-chat` (Workspace menu, every person on the account, open during the
  onboarding lock (highlighted there, with a coachmark, and the client's first onboarding submit posts "Onboarding
  submitted and completed." from them; docs/ONBOARDING-REVAMP.md "Onboarding lock"), with an unread badge). It always shows the client's view, also to the agency's own team: no move
  notes, no "Moved from", no topic or move controls (the page passes `clientView`; its feed asks `?view=client`).
  The ⋯ menu's "Open in Client Hub" takes the team to where they manage the chat.

Code: `packages/db/src/schema/comm-hub.ts`, migrations `1453_comm_hub` (tables), `1454_comm_hub_fns` (RLS, functions,
triggers), `1455_comm_hub_backfill`, `1456_comm_hub_client_view` (move notes readable by operators only), `1526_chat_receipts_replies` (ticks, quoted replies, reactions everywhere, last seen); `packages/core/src/comm-hub.ts` (server) and `comm-hub-client.ts` (browser-safe
types and helpers); `apps/web/src/components/comm-hub/*`; `apps/web/src/app/api/comm-hub/*`;
`apps/web/src/lib/mcp/tools-comm-hub.ts`.

## Conversations

| Kind | Who reads and posts | Made |
|---|---|---|
| `client` | The agency's team on that client (agency-wide members, the team assigned to it, or a support grant) and everyone on the client account (`app.can_access_sub_account`) | One per client account, by a trigger on `sub_accounts` insert (and the 1455 backfill) |
| `internal_team` | Every agency-wide member | One per agency, by a trigger on `agencies` insert (and the backfill) |
| `internal_group` | Its members (who are still active agency members) | By an agency owner (`app.comm_create_group`) |
| `dm` | The two people (both agency members) | On first open (`app.comm_open_dm`, one per pair: `dm_user_a < dm_user_b`) |
| `client_dm` | The two people: one on the agency's team, one on the client account, while both still have access | On first open (`app.comm_open_client_dm`, one per pair and client account) |
| `account_group` | My team channel: its members, while they're on the client account's own team. Nobody from the agency | By the account's owner or an admin (`app.comm_my_team_create_channel`) |
| `account_dm` | My team direct message: the two people, both on the client account's own team | On first open (`app.comm_my_team_open_dm`, one per pair and client account) |

Clients never see internal kinds: they fail `app.comm_can_read_conversation`. Team notes (`team_notes`) stay
agency-only and sit beside the client's tasks ("Team notes" below; the old `?notes=<sub>` and `?c=<sub>&tab=notes` go
there); the old per-client team chat (`team_chat_messages`) stays readable at `?notes=<sub>&old=1`, "Earlier team chat".

Archived groups are read-only (`app.comm_can_post` is false). Removing someone from the agency removes them from every
chat at once, because every check reads live memberships.

## Who sees which clients

Anyone on the agency's team who can open a client account works with that client in the Client Hub: its chat, topics,
moves, tickets, meetings, calls, Library and project (migration `1469_client_hub_access`). "The agency's team on a
client" (`app.comm_team_member_on(sub, user)`, and `app.comm_team_on(sub)` for the signed-in person or platform staff
on a support grant) is:

- an agency-wide member (the owner, and admins or staff who work across every client account), or
- someone on the agency's team assigned to that client account with an agency role (Team page → assigned client
  accounts, `app.assign_staff`: Agency manager, Agency staff, custom agency roles).

The client account's own people (account-level roles) stay the client, whatever their role there.

| | Agency-wide member | Assigned to some clients only |
|---|---|---|
| Opens the Client Hub | Yes | Yes (`app.comm_hub_member`; `getAgencyHubAccess` gives a Hub-only agency access: `canSeeAgencySection` allows `chat` and nothing else, and `/agency/<id>` sends them to `/chat`) |
| Clients in the rail and search | Every client account | Only the ones assigned to them |
| Side in a client's chat | Agency (operator: move, topics, tickets, call back) | Agency, on their clients |
| Internal Team, groups, teammate DMs | Yes | No (no Team tab) |
| Team notes | Yes | No |
| Projects | Every client's project | Their clients' projects (`app.project_team_side`) |
| Calls | Call the client's people, see every call | The same, on their clients; they can't be an Account Manager yet (that needs an agency-wide membership and call settings) |

In the client account their menu's **Team Chat** item becomes **Client Hub** (`agencyTeam` on the account's access),
opening the client's chat in the Hub.

## Projects in the Client Hub

Projects moved from their own agency page into the Hub. `/agency/<id>/projects` redirects: `?open=<project>` opens that
client's Projects & Tasks with the project, anything else the Hub; the menu item is gone (the `projects` section
permission still lets a role use the project actions).

- **Rail → Clients**: stage chips with counts (Active: onboarding, in progress, pending approval, ready to launch;
  Launched; Paused: on hold; Closed), each a filter, one at a time, and under them three warning counts, also
  filters: In onboarding, Pending client approval and Overdue (a phase is past its due date), counted over Active and
  Launched projects like the old page's tiles. The list opens on **Active** (`commDefaultFilter`; All when no client has
  a stage), and tapping the chosen chip again goes back to it. **All** lists every client, also those without a project.
  Opening a client the filter leaves out (`?c=`, a search result, a push) moves to its stage (`commRailFilterFor`). Each client row shows its project's status, and **Overdue** in red.
- **A client's current project** (`getClientHubRail`, read as the person): its listed (not archived) project that is
  furthest from finished (Active, then Launched, Paused, Closed), newest first.
- **Client header**: the stage pill (opens Projects & Tasks) and **+ New project** (a template from the agency's funnel
  types, or an empty board; you land back on Projects & Tasks with it). The client's tickets have their own **Tickets**
  tab (`?c=<sub>&tab=tickets`, see "Tickets").
- **Projects & Tasks**: the status beside the client's name (a menu that saves at once), a switch between projects when
  there are several (`&project=<id>`), the **Road to launch**, the tasks and, beside them, **Team notes**. The parts are
  shared with the client account's Project overview (docs/PROJECTS.md "Dashboard tabs").
- My board's project tasks open the client's Projects & Tasks.

## Archived clients

A client whose projects are **all archived** (it has at least one, and none in another status) is off the Client Hub for
everyone but the agency's owners (migration `1524_client_archive`). It's worked out from `projects.status`
(`app.client_archived`), with nothing stored per client, so projects archived earlier follow it too. A client without
projects, and the agency's internal workspaces, are never archived.

- **Who**: the **Agency owner** role itself (`app.can_archive_projects(agency)`, `canArchiveProjects` in core), not
  `app.is_agency_owner()`, which is also true for custom roles with `billing.manage` and for support grants.
- **Everyone else on the agency's team** (admins, managers, staff, custom roles, people assigned to that client, ASR staff
  on a support grant): the client isn't in the rail, its counts or the search, its chat can't be opened by address or
  through the MCP tools, and nothing about it is pushed or sent to their webhooks (`app.client_hidden_from`, checked in
  `app.comm_team_on`, `app.comm_can_read_conversation`, `app.comm_push_rows` and `app.comm_webhook_sees`). The client
  account itself still opens as before for whoever has access to it; only the Client Hub changes.
- **The owner**: the rail has an **Archived** chip with a count (`archived_clients` from `app.comm_hub_rail`). Those clients
  are nowhere else: not under All, Unread, the stage chips, the warning counts or the message search. Projects & Tasks
  shows archived projects too (marked "(archived)" in the switch), with a line saying so and **Unarchive**; the client
  header has **Unarchive** on the other tabs.
- **Archive and unarchive**: Archived is on the status menu and the project forms for the owner only. **Unarchive** moves
  the project to In progress; any other status in the menu brings it back too. The projects policies refuse adding,
  changing or deleting an archived project, or moving one to Archived, for anyone else, so the app, the server actions
  and the MCP tools (`set_project_status`, `create_project`, `update_project`, `delete_project`) all follow it; core's
  `checkArchive` gives the reason.
- **The client's own people** keep their Team Chat. A message from them doesn't bring the client back by itself, but the
  owner still gets it, with the unread count under Archived.

## Self-managed accounts

Chat with the agency is for client accounts **the agency manages**. A client account its client manages
(`sub_accounts.management = 'self'` and `kind = 'client'`; docs/ONBOARDING-REVAMP.md §6) has no shared chat, no direct
messages, and no calls, callbacks or meetings with the agency, for either side (migration
`1525_self_managed_no_agency_chat`). It asks for help with support tickets (docs/SUPPORT.md), which don't change.

- **One rule**: `app.comm_agency_chat_off(sub)` in the database (`agencyChatOff` in core, for screens). The agency's
  internal workspaces are never "off".
- **Closed for everyone**, the agency's owner included. `app.comm_can_read_conversation` is false for `client` and
  `client_dm` conversations there, so RLS returns no topics, messages, files, callbacks, meetings or voice notes, and
  posting, uploading, topics and moves are refused. `app.comm_ensure_client_conversation`, `app.comm_open_client_dm`,
  `app.comm_call_start`, `app.comm_call_client` and `app.comm_request_callback` answer 42501 with a message that points at
  support tickets; `app.comm_client_dms` is empty and `app.comm_call_availability` null. A call already on isn't cut off.
- **Nobody is notified**: `app.comm_participant_ids` lists no one, so nothing is pushed, a message still queued from
  before included, and `app.comm_webhook_sees` keeps it out of every webhook, the agency's too.
- **My team stays**, exactly as below. It's all of Team Chat there: no tabs (`[data-team-chat-alone]`), a link to a new
  support ticket (when the agency takes them), and every other Team Chat address goes to `?tab=team`. The menu item, and
  the phone's Chat tab, show for the account's own people only; the agency's team is sent to the account's Dashboard.
- **It isn't in the Client Hub at all**, archived or not: the client list, its stage, warning and unread counts, search,
  the webhooks page's client list and `comm_hub_list_conversations` go without it. `app.comm_hub_rail` marks it
  `self_managed` and core's `getCommHubRail` leaves it out for every reader. An old link to it (`?c=<client>`, any tab)
  says it isn't in the Client Hub, with **Open client account** and **Open Tickets**
  (`[data-testid=comm-self-managed]`). It stays under Client accounts, where the agency opens and edits it as before.
- **Its support tickets** are under the agency's **Tickets** (docs/SUPPORT.md), with a **Self-managed** filter.
- **What the Client Hub had on it before** (projects, Team notes, tickets made from the chat) is kept, without a screen
  while it's self-managed. The rights don't change: the agency's team can still read those tickets and change their status
  (`comm_tickets_select`, `app.comm_set_ticket_status`), and tickets on someone's board stay there. The client doesn't
  see them.
- **Switching** keeps everything: managed again brings the client, its chat, history and call recordings back.

Tests: `packages/db/test/self-managed-chat.test.ts`, `packages/core/test/self-managed-chat.test.ts`,
`apps/web/test/mcp-comm-hub-tools.test.ts`, `apps/e2e/tests/337-self-managed-chat.spec.ts`.

## Team notes

`components/team-notes`: a client's private notes for the agency's team, in Projects & Tasks and on the team's Project
overview (`TasksAndNotes`), also before there's a project. A 350px card beside the tasks from `xl` up (it scrolls
inside), under them from `lg` (no room for two columns next to the menu and the rail), and on a phone a screen of its own
(`&panel=notes`, so Back closes it) from **Team notes (3)** in the header or **Tasks | Team notes**.

- **Who**: the agency's team with the Client Hub (`canSeeTeamNotes`; RLS: `app.is_agency_member`). Someone assigned to
  some clients only gets just the **Project notes** tab. The client's side never loads or renders any of it.
- **Tabs**: each `team_notes` row, oldest first, then **Project notes** (`project_notes`: the project's own box from
  before; its "Important links" are part of the text, saved as one) when it has text. The strip never scrolls sideways
  or cuts a tab (`note-tabs.tsx`, `fit-tabs.ts`): the tabs that fit show whole, the open note always among them, and
  **+N more** beside **+ New** lists every note (with a search box from 8 notes).
- **Typing saves** a second later, on switching tabs and on leaving. A save names the version it was typed on
  (`saveTeamNote(…, base)`): if a colleague saved since, nothing is written and the person picks **Keep mine** or **Use
  theirs**. The list is read again on opening and every 20 seconds while it's looked at.
- **Text**: stored as readable text with a little Markdown (`packages/core/src/note-format.ts`), so older notes, search and
  the MCP tools keep working and a password like `a**b` is shown as typed. The editor is Tiptap; links open in a new tab,
  with edit and remove in a small box under them, and only web, email and phone addresses are ever links.
  A plain address is a link when the note is read, so one whose link was removed is saved as `[address]()`.

## My team

A client account's **Team Chat** has two tabs for its own people (`TeamChatTabs`): **Agency** (left, and what opens by
default; not on a self-managed account, see above), the shared chat, direct messages with the agency and calls (the addresses without `tab`, as before), and
**My team** (right; `?tab=team`, or `/team-chat/my-team`, which goes there), their own private chats. Migration `1516_my_team`.

**Who.** `app.comm_my_team_on(sub)`: an active account-level member of that client account who isn't on the agency's
team. Everyone else gets nothing: the agency's owner, admins, staff and assigned staff, someone who is on both teams,
platform staff and owner visits, "Log in as" sessions, other client accounts and other agencies. They see no tabs,
`?tab=team` and `/api/comm-hub/my-team` are 404, `getMyTeam` is null, every function answers 42501, and RLS returns no
rows in any `comm_*` table. `app.comm_can_read_conversation` decides it for messages, topics, threads, files, calls and
huddles alike. Activity log rows of My team carry no agency or account, so no activity page lists them; My team messages
never reach webhooks, the Client Hub's rail or search, the MCP tools, or call recording.

**Internal workspaces** (`sub_accounts.kind = 'internal'`, the agency's own) have no My team for anyone, account-only
members included (migration `1517_internal_no_my_team`, in `app.comm_account_member`): one Team Chat without the two
tabs, and the same 404s and refusals as above. Switching a client account to internal hides its My team chats without
deleting them; switching it back shows them again. What Team Chat looks like there: "Internal workspaces" below.

One limit: who is on the account is decided on its Team page, which the agency can also manage. Someone the agency adds
there with a separate login that isn't on the agency's team counts as the account's own person (as an admin they could
manage channels). They're listed under Team and in My team's people like everyone else.

**Channels.** None is made by default. The account's owner and admins (`app.comm_my_team_admin`) make them, picking every
member, rename them, change members, archive and bring back (`ChannelDialog`, "Manage channels"). An admin sees a list of
all channels' names and members but reads only the ones they're in. A channel starts with one topic ("Main"); the topic
bar shows for those who can add topics, and for everyone once there are two.

**Messages** use the same chat pane: threads, files (`<agency>/comm/<conversation>/`, private; read only through
`/api/comm-hub/files/<id>`), mentions, unread badges, mute, pushes, reactions, quoted replies, ticks and Online / Last seen (below). Its receipts go
only on each person's private channel.

**Live updates** don't use the public `comm-<conversation>` channel: each person has a private Realtime channel
`comm-my-<user>` that only they can join (policy `comm_my_receive` on `realtime.messages`), with ids only
(`my-team-live.ts`). Without it the page polls like the other chats.

**Calls.** `app.comm_my_team_call` rings a teammate from a direct message (`[data-call-teammate]`, `[data-video-call]`);
channels have huddles of up to 6. They're the call rooms below with side `account`: only these have cameras
(`app.comm_room_camera`; the video line is there from the start, so turning one on needs no new connection), nobody
outside the chat can be added, and nothing records them. Being on one can still make a person show as busy when the
agency calls them.

Tests: `packages/db/test/comm-my-team.test.ts` (isolation, table by table), `packages/core/test/comm-my-team.test.ts`,
`apps/e2e/tests/331-my-team.spec.ts`.

## Internal workspaces

Team Chat on the agency's own accounts (`sub_accounts.kind = 'internal'`; migration `1521_internal_team_chat`). It's the
same shared chat (`client` conversation), Messages and Calls, but between one team, with no client side:

- **Who is on it**: the people added to that account itself, `app.comm_workspace_member`: an active `memberships` row with
  its `sub_account_id`, whatever the role (closers with an account role, agency staff assigned to it). The agency-wide
  team, the owner included, isn't listed until they're added (an invitation from the workspace's Team page works for them too). That list (side `account`, one flat list) is what
  `app.comm_participant_ids` and `app.comm_people` give, so the count, @mentions, pushes, meeting guests and the MCP tools
  follow it. Agency people who wrote there without being on it keep their name on their messages.
- **Who can open it** hasn't changed: agency-wide people still read and write it, here or in the Client Hub, and can
  message and call its team (`app.comm_workspace_on`). Not being on the list, they get no pushes or mentions from the
  shared chat and can't be picked. A support grant or owner visit reads the shared chat but can't call or join.
- **"My Team"** (`MyTeamMenu`, `[data-my-team-menu]`, top right on every tab and in the Client Hub, in place of the people
  list): everyone on the team with Message, Call and Video, **Start huddle** and **Group call** (tick up to 5 people).
  From `app.comm_workspace_team`, read again each time it opens.
- **Messages**: `client_dm` conversations between any two people on the team; also whoever already wrote to you.
- **No Account Manager**: `app.comm_call_start`, `comm_call_client` and `comm_request_callback` refuse, and
  `comm_call_availability` and `comm_call_people` give nothing.
- **Calls** are the rooms below, side `account` (with cameras): `app.comm_workspace_call(sub, people, session)` rings one
  person (`direct`; its line goes in their direct messages) or several (`group`), and the shared chat has a `huddle`.
  Anyone on a call has **+ Add people** (`[data-call-add]`; a 1:1 call only once it was answered), which lists the rest of
  the team; adding someone to a 1:1 call makes it a `group`. A group call goes on when whoever started it leaves, and ends
  when one person is left and nobody is ringing. Someone already on a call is marked missed, not rung. Never recorded.
- **Calls tab**: `app.comm_workspace_calls`, the calls and huddles this person was on or was rung for, with Call back (a
  group: everyone still on the team). The Client Hub's Calls tab shows the viewer's own too, and any recordings from when
  the account was used as a client.
- Client accounts are untouched: Call Account Manager, Agency team and Client. Tests:
  `packages/db/test/comm-workspace.test.ts`, `packages/core/test/comm-workspace.test.ts`,
  `apps/e2e/tests/335-internal-team-chat.spec.ts`.

## Topics, threads and moves

- Every conversation has a default **# General** topic (`is_default`), which can't be archived or renamed. DMs have
  only General (the topic bar is hidden).
- Operators (agency members) add, rename and archive topics in a client chat; in internal chats anyone who can post
  can. Clients can't (`app.comm_can_manage_topics`).
- **Threads** are one level deep: a reply's `parent_id` is a top-level message of the same topic. "Also send to
  #Topic" (`also_in_topic`) shows the reply in the topic too.
- **Move** (operators): the message and its thread go to another topic of the same conversation, and the old place
  gets a system line ("moved to #Ads by Priya"). Clients see neither the system line nor where it came from:
  `comm_messages_select` lets only operators read `kind = 'system'` rows (1456), and `isOperator` decides what
  `listCommMessages` returns (no `movedFromName` for clients).
- **Threads in the page**: switching topics (or a thread that was deleted or moved away) closes the thread panel
  first; the address (`?topic=&thread=`) follows what's open. The composer sends once per message (Enter and a Send
  click find the box already empty), empties at once and gets the text back only on an error.
- **No waiting on send or delete**: a sent message (or thread reply) shows in the chat at once, dimmed with
  "Sending…" (and "Uploading N files…" while files go up); `postCommMessageAction` returns the saved message
  (`getCommMessage`, read as the person), which takes the copy's place, or the copy goes on an error. Sends from one
  box queue one after another (also across a remount by a topic switch), so quick messages keep their order and the
  next can be typed meanwhile. Delete shows "This message was deleted." at once (`patchMessage`) and puts the message
  back with an error if the server refuses. e2e 103.

## How messages look

Every chat (client chats, the client's own Team Chat, Internal Team, groups, DMs) and the thread panel draw messages with
the same `MessageRow` (`chat-pane.tsx`), so they look alike everywhere.
Before and after the redesign, in both themes and on phones: `docs/images/chat-look/`.

- **One bubble per message** (`MessageBubble` in `message-parts.tsx`), WhatsApp style, only as wide as its text and files
  (up to 78% of the row on a phone, 88% on one narrower than 360px so short messages keep their time beside them; about
  65% of the chat on a computer; 85% in a thread). Your own are on the right in a brand
  tint, without a picture or name; everyone else's are on the left in white, or grey in dark mode, on a soft background
  (colours: docs/UI.md "Chat bubbles"). A deleted message is a dashed outline.
- **Time**: at the bottom right of every bubble (`MessageMeta`), on the text's last line when it fits, after "Edited" when
  it was; "Sending…" until it's saved. On a picture with nothing said, it's in the picture's corner.
- **Grouping**: messages by the same person within 5 minutes of the one before (same day) show the picture once and the name
  once, inside the first bubble, 2px apart; a new group starts 10px below. A chat of two shows no names (screen readers
  still hear them). The first bubble of a group has a tighter corner on its sender's side. Thread replies group the same
  way; a reply also sent to the topic always starts its own group there.
- **One to three emojis** and nothing else are shown large, without a bubble (`onlyEmojis` in `chat-format.ts`).
- **Dates**: a pill in the middle at the start of each day, which stays at the top while that day scrolls (`position: sticky`
  in a box per day). Its row is as wide as the list and has the canvas' colour, so messages go under it and the date never
  lies on their text. Calls and moved messages are pills too.
- **Unread messages**: opening a topic with messages since your last visit shows "3 unread messages" above the first of them
  (`firstUnread`, from your own read mark in `conv.reads`; `readHere` in `chat-pane.tsx` for what this tab read since the page was made).
  It stays until you write or open another topic. None on a first visit.
- **The whole width**: the messages and the message box use all of the chat, as in WhatsApp on a computer, with 5% of it (24 to
  64px) free on each side there (`SIDES`). Your own bubbles end at the right side, everyone else's start at the left.
- **Pictures** keep their size free before they load, so nothing moves (`shownSize`; at most 320px).
- **Actions** sit beside the bubble (over its top in a thread and in narrow windows; just inside it under a message with emojis, so those can still be pressed) on hover or keyboard focus (`data-comm-actions`): **React**, **Reply** (quotes it, below),
  **Reply in thread**, and ⋯ with Copy text, Message info (your own), Create ticket, Move to another topic (operators), Edit
  and Delete (your own). There's no right-click menu of ours. The reply count and the ticket, meeting and callback cards sit
  under the bubble; while a message is being edited its box takes the row.
- **Reactions** (`comm_reactions`, `app.comm_react`): in every chat you can post in, up to 20 different emojis a message.
  Adding one is **React** beside a message (or a long press). Pressing the emojis under a message never adds yours: it shows who
  reacted, as in WhatsApp (`reaction-panel.tsx`), with an "All" tab and one per emoji, each with its count. Your own row says
  "Tap to remove" and takes it back. It's a sheet from the bottom on a phone and a popover at the emojis from `sm` up, a modal
  dialog in both (focus stays inside, Escape closes it and goes back to the emoji, arrow keys change tabs). Back in the Android app closes it too (`BACK_EVENT`, docs/MOBILE-APP.md). In an archived chat it only shows.
  `comm_messages.reacted_at` brings a message again in the live feed. They push nothing and aren't in webhooks.

### The message box

A rounded box with the paperclip, the text, the smiley, the microphone and its language menu inside, and a round Send beside it
(`composer.tsx`, `data-message-box`). B, I, U and S are under it on a computer, with the keyboard hint; below `lg` the **Aa** button opens them over the
messages, except on screens under 360px, where the markers can be typed. Its size changes only with the lines of text: the emoji picker, the formatting
buttons and the recording bar all lie over something. e2e 353.

### On a phone

A touch screen has no hover, so the buttons beside a message are hidden there (`message-touch.tsx`):

- **Press and hold** (375 ms) dims the page and opens the emojis (six, the rest behind +) with everything the buttons and
  the ⋯ menu have. A finger that moves more than 10 px, or a scroll, cancels it. The text isn't selected and the phone's
  own menu stays away (`select-none`, `-webkit-touch-callout: none`, and `contextmenu` stopped only after a touch).
- **Swipe right** (56 px, an arrow fades in, then it slides back) quotes the message. Up and down stay the browser's
  scrolling (`touch-action: pan-y`). In a thread there's no swipe: everything there already answers its message.

### Formatting

Bold, italic, underline and strikethrough, in every message box (chats, threads, direct messages, and while editing a message)
and on both sides. The buttons (`format-bar.tsx`; under the box, or behind **Aa** on a phone) and Ctrl/Cmd+B, I, U and Ctrl/Cmd+Shift+X put markers around the
selection, or take them off; the markers can be typed too, as in WhatsApp: `*bold*`, `_italic_`, `~strike~`, and `__underline__`.

- **Reading them** (`parseChatFormat` in `packages/core/src/chat-format.ts`, for the sender's own copy and again on the server when it's
  sent): a marker opens at the start of a word and closes at the end of one, on the same line. So `2*3*4`, `snake_case`, a lone `*` and
  links' addresses stay as typed.
- **Stored** as plain text in `comm_messages.body`, without the markers, and `comm_messages.body_format`, a list of `{s, e, k}`: from, to
  (JavaScript string positions) and `b`, `i`, `u` or `s`. So pushes, rail previews, search, webhooks, tickets and AI apps get plain text with
  nothing to strip. The markers in messages posted by AI apps (`comm_hub_post_message`) are read too.
  Null is plain: messages from before formatting (and AI apps' messages up to 30 December 2026, whose markers weren't read) keep any
  `*` they have.
- **Shown** by `Formatted` in `message-parts.tsx` as text inside `strong`, `em`, `u` and `s`, never as HTML. What a message says can't become
  a tag: `app.comm_clean_format` keeps only real ranges of the text, and `cleanChatFormat` checks them again. Quotes keep the formatting of the
  part they show (`shortChatText`).
- **Written** only by `app.comm_post_formatted` and `app.comm_edit_formatted` (migration 1539), which call `app.comm_post_message` and
  `app.comm_edit_message` first, so the same people may post and edit. An edit that doesn't know formatting, or a delete, clears it
  (trigger `comm_messages_format_reset`).

### Emoji

The smiley in a message box opens `emoji-picker.tsx` over the messages, so nothing moves: search by name, the last 24 used, a tab per
kind and skin tones. Recent ones and the skin tone are kept on the device, per person. The picker and its list (about 34 KB) are fetched when
it's opened (or pointed at), never with the chat. The emojis are the device's own font, from Unicode 15 back, as newer ones are empty boxes on many devices.
On a phone the keyboard stays down and the picker stays open for more; with a mouse, Shift+click does that.
`apps/web/scripts/emoji-data.mjs` writes the list from emojibase-data (MIT; `public/third-party-notices.txt`). e2e 352.

### Quoted replies

**Reply** puts the message in a bar over the box (X or Esc takes it off) and sends a normal message in the topic that quotes
it: `comm_messages.reply_to_id`, given to `app.comm_post_message` as `p_reply_to`, which only takes a message of the same topic
that isn't deleted. The bubble starts with who wrote it and a line of it (160 characters, or the file's name; "deleted" once
it is). Tapping the quote goes to the original and lights it up, in its new topic if it was moved, loading earlier messages
when needed. **Threads are separate**: `parent_id`, their own button and panel; a quoted reply never makes or joins one.

### Ticks and message info

On your own messages, next to the time (`Ticks`, `commTick`):

| Tick | Means |
|---|---|
| One grey | Sent |
| Two grey | It reached everyone else in the chat: each had Team Chat or the Client Hub open and visible since it was sent |
| Two blue | The other person read it; in a group, **everyone** else did |

- Reading is per topic: a topic is read while it's open in a visible tab (`comm_reads.last_read_at`). A message is read by
  someone whose marker is at or past it. People who joined after it was sent, or have left, don't hold it back.
- When a marker passes someone else's new messages, a trigger keeps the time in `comm_read_marks` (one row per read, not
  per message) and sends a `receipt` broadcast (person, topic, time; no content) on the channel the open chats already
  listen to. The browser moves the ticks from it without fetching anything (`withReceipt`). Reading with nothing new
  writes and sends nothing.
- **Message info** (⋯ or press and hold; your own messages only, `app.comm_message_info`): "Read by 4 of 6", who read it and
  when (the first mark at or after it), and who hasn't, with Delivered or Sent. What was read before migration 1526 shows
  "Read" without a time. A moved message keeps who had read it in its old topic (`app.comm_read_before_move`).
- Others' markers are only handed out by `app.comm_receipts` and `app.comm_message_info`, to people who can read the chat;
  the tables themselves give everyone just their own rows.

### Online and last seen

One timestamp a person, `comm_presence.last_seen_at`; no Realtime Presence. The browser sends it every 60 s (`presence.tsx`),
and on opening a chat or coming back to the tab, only while Team Chat or the Client Hub is open and its tab is visible.
**Online** is within 90 s; else "Last seen today at 2:15 pm", "yesterday at…", "Dec 25 at 6:40 pm", in the reader's own time
zone ("Not seen yet" when they never opened a chat). It shows in the header of one-to-one chats, and in the people list (and
an internal workspace's My Team) with a green or grey dot on everyone. Each beat answers when the others in the open chat
were last seen, so nothing polls for it. Presence is per person, not per device, and pushes don't depend on it.

### Called straight from the browser

These run all day in every open chat, so the browser calls them on Supabase itself with the person's own session
(`browser-rpc.ts`), not through our server functions: `public.comm_seen` (the heartbeat), `public.comm_read` (the open topic
is read) and `public.comm_delivered` (a message arrived in another chat, at most one call a second per chat). They're thin
doors to the `app.*` functions, since PostgREST only exposes `public`: signed-in people only, everything checked again
inside. Each takes who the page shows (`p_me`) and does nothing when that isn't the session's own person ("Log in as": the
browser still holds the real person's session), or when two-step sign-in isn't finished (`app.comm_direct_ok`).

## Messages and files

All writes go through SECURITY DEFINER functions (`app.comm_post_message`, `comm_edit_message`,
`comm_delete_message`, `comm_move_message`, `comm_mark_read`, …), granted to `authenticated`. Tables have SELECT
policies only; `anon` has nothing, and `authenticated` has no INSERT, UPDATE or DELETE on any `comm_*` table.

Files go **straight from the browser to storage** (Vercel's request limit is ~4.5 MB):

1. `startChatUploadsAction` checks `app.comm_can_post` as the person, and the type and size (`chatFileType`:
   images 15 MB, everything else 25 MB, at most 10 a message; "What can be sent" below), then makes one upload address
   per file with the server's keys: R2 (`presignPut`) when the Library uses R2, else a Supabase signed upload URL
   (`SUPABASE_SECRET_KEY`).
   - Client chats: images and videos in the `media` bucket, everything else in the private `library` bucket, both at
     `<sub>/chat/<uuid>.<ext>`.
   - Internal chats and direct messages with clients: the private `library` bucket at
     `<agency>/comm/<conversation>/<uuid>.<ext>` (never the client's Library, so only the two people can read them).
2. `postCommMessageAction` reads each file back, checks its bytes (`checkChatFileBytes`: images, MP4 / MOV, PDF,
   Office files without macros, and CSV, TXT, ZIP and MP3), then calls `app.comm_post_message` as the person, which
   checks the path again. If anything is refused, every file of that message is removed.
3. **Library auto-save**: in a client chat (not a direct message) each file also becomes a Library item (`media_assets`) in
   **Chat Uploads / # Topic** (made if missing), so the client and the team find it in the Library. Deleting it in the
   Library marks the chat attachment "removed".
4. Reading: `/api/comm-hub/files/<attachment>` reads the attachment row as the person (RLS) and then redirects to its
   public address (media) or a 10-minute signed link. Types a browser doesn't show in place (CSV, TXT, ZIP, Office) are
   always a download, whatever the link says.

**What can be sent**, the same in every chat (Client Hub, client DMs, Internal Team, groups, team DMs, My team; one list in
`comm-hub-client.ts`: `chatFileType`, `CHAT_ACCEPT`, and `CHAT_TYPES_TEXT` for the paperclip's tooltip and the refusal):

| Type | Up to | Checked on the server | In the chat |
| --- | --- | --- | --- |
| PNG, JPEG, WebP, GIF | 15 MB | a readable image | a picture |
| MP4, MOV | 25 MB | the file's header | a chip, downloads |
| PDF, DOCX, XLSX, PPTX, PPT | 25 MB | the real type, no macros | a chip, downloads |
| MP3 | 25 MB | an ID3 tag or an MP3 frame | a player and a download button (`[data-comm-audio-file]`) |
| CSV, TXT | 25 MB | text (no other kind of file, no zero bytes unless UTF-16) | a chip, downloads |
| ZIP | 25 MB | a readable list of contents; no Office files with macros, no Android or Java programs | a chip, downloads |

CSV, TXT, ZIP and MP3 go by the file's **name**, because browsers disagree on their type (Windows calls a CSV
`application/vnd.ms-excel`); the type counts only when the name has no extension. The server checks the name again on post, so a script (`.bat`, `.html`)
can't be sent as text. They aren't in the Library's own document
list (`LIBRARY_DOC_MIMES`), which forms and assignments use too. CSV, TXT and ZIP are stored as `application/octet-stream`
(`storedContentType`), like the Library's, so no bucket setting or migration is needed. Programs renamed to one of these
are refused; a ZIP's other contents aren't looked into, as in the Library.

Known limitation: a file uploaded but never posted (the tab closed between upload and send) stays in storage.

## Rail, unread and search

`app.comm_hub_rail` returns the rail in one call: the Internal Team, groups, teammates (DMs) and clients, each with
the latest message and the person's unread count, and `agency_wide` (false for the team assigned to some clients only:
no Internal Team, groups or teammates). Clients bump to the top when a message arrives (WhatsApp style). The rail is 236px wide on a
computer: a client's name has a line to itself, the time is beside the message preview, and **Webhooks** is the icon next to
"Client Hub". Two tabs, each with its unread count:

- **Team**: Internal Team, **Groups** (+ for the owner), a faint divider, then **Team**: everyone on the agency's team
  by name, for DMs. Opening a team chat switches to this tab.
- **Clients**: the stage chips and warning counts ("Projects in the Client Hub"), All, Unread, the open client DMs
  (**Client messages**) and the clients the person works with. Client messages follow the same filter
  (`filterCommClientDms`): Active shows active clients' DMs, Unread the unread ones. The tab's badge counts every stage. The agency's owner also has **Archived** ("Archived
  clients").

Search (`app.comm_search`) covers client names, teammates and message text the person can read. Client names are found at
every stage: the chosen filter's own first, the rest under **Other clients**.

Unread is per topic (`comm_reads`); opening a topic marks it read, also on coming back to the tab. The rail clears
that chat's badge at once (down to what's unread in its other topics: `markCommRailRead` → `commRailRead`) and reads
itself again once the read is saved; until then every copy of the rail shows it read. It also reads itself again on
every navigation (Back included), when the tab or installed app comes back (`visibilitychange`, `pageshow`) and after
your own send, edit or delete. Each copy carries its server time (`now`) and the rail keeps the newest
(`newerCommRail`), so going Back to a cached page never brings old counts back.

## Direct messages with clients

A private chat between one person on the agency's team and one person on the client account (`client_dm`). Nobody else
reads it: not the agency owner, not the client's other people, not the person's own manager. `app.comm_is_operator` is
false in it for everyone, it has one topic (# General, no new topics) and its files stay out of the Library.

- **Person card**: click a name or photo on any message to open their card (`PersonMenu`): **Message** opens the DM
  with them (a teammate's DM for the agency's team, a client DM across sides), **Call** where calling them is possible
  (the team calls the client's people; the client calls their Account Manager).
- **Agency side**: `?c=<sub>&dm=<person>` in the Client Hub; the rail lists open ones under **Client messages**
  (`app.comm_hub_rail`'s `client_dms`), and search finds them as "<person> · <client>".
- **Client side**: Team Chat's **Messages** tab (`/s/<sub>/team-chat?view=messages`, `app.comm_client_dms`) lists the
  agency's team (the Account Manager marked), newest conversation first, with an unread count on the tab;
  `?dm=<person>` opens one.
- **Live**: `app.comm_ping` also pings `comm-user-<person>` for both people, so the client's Messages list updates.
- **Push**: the title is the author (with " · client" on the team's side) and the link opens the DM.
- Removing either person's access (suspension, leaving the agency or the client account) closes the DM at once.

## Live updates

`app.comm_ping` sends a broadcast with **no content** (only ids) on `comm-<conversation>` and
`comm-rail-<agency>` through `realtime.send` (skipped when Realtime isn't there). The browser
(`use-comm-feed.ts`) then refetches through the API routes, which read as the person (RLS). It also polls: every 30 s
while the channel is connected, every 8 s when not. Typing sends `{user_id, topic_id}` on the same channel, and so do
receipts ("Ticks and message info"). Online and last seen: above.

## Push

App push only (Web Push, docs/PUSH.md, and the ASR CRM phone app, docs/MOBILE-APP.md). A message in a topic named
"Announcements" uses the phone app's Announcements channel. A trigger on `comm_messages` puts each new user message in `comm_push_queue`.

- **At once**: right after the person's own post went through, `postCommMessageAction` (and the MCP
  `comm_hub_post_message`) calls `sendCommMessagePush` (in `after()` in the app, so the reply isn't held up):
  `app.comm_push_claim(message)` as `app_service` claims that message's row if nothing has yet and returns its
  recipients, and Web Push sends with **urgency high** (like calls), so a phone in Doze or in the background wakes up
  and shows it now. It never throws.
- **Fallback**: the jobs tick's `runCommPush` claims whatever is left with `app.comm_push_due` (messages at least 2 s
  old, so it rarely races the post's own push; voice notes and callback requests posted by the call flow go this way).
  A row is claimed once (`claimed_at IS NULL` in the same `UPDATE`), so nobody gets a message twice.

Recipients (`app.comm_push_rows`): everyone in the conversation but the author; for a thread reply only people in that
thread, mentioned, or when it's also sent to the topic; muted chats only for mentions. Every device of each recipient
gets it: having the chat open somewhere (a desktop tab, or one closed a moment ago) no longer holds it back. Each push
carries its `topic`, and `public/sw.js` asks the device's own open windows which topic they show (`asr-showing-topic`,
answered by the chat pane within 300 ms); it skips the notification only when one of them is visible, focused and on
that topic. Anything unsure is shown. On Safari, which ends a push subscription after pushes that show nothing, a
skipped one is shown silently and closed at once. Links go to the Client Hub for the team and to `/s/<sub>/team-chat`
for the client. Rows older than an hour are skipped, claimed rows are deleted after a day.

## Notifications are a choice

Calls and messages only reach people whose devices get pushes, but nobody has to turn them on: every page works in any
browser without them, and without adding the app to the Home Screen. People turn them on, and list or remove devices, under
My profile → Notifications (docs/PUSH.md).

## Webhooks
**Team Chat Webhooks** (`/agency/<id>/chat/webhooks`, from the Client Hub's header; owners also from Agency settings)
send each new message to an https address as it's posted, e.g. a Grok Bot webhook routine or your own server.
Migration 1509, `packages/core/src/comm-webhooks.ts`.

- **Whose**: a *personal* webhook (`comm_hub_webhooks.owner_user_id` = you) is seen and changed only by its owner, anyone
  on the agency's team. An *agency-wide* one (`owner_user_id` null) belongs to the agency's owners. Up to 10 each. Support
  staff on a grant have none, and none can be made or changed during "log in as".
- **Which messages** (all decided in SQL, `app.comm_webhooks_claim`, so a message left out causes no request at all):
  the webhook is on; the chat's type is picked (`client`, `internal_team`, `group`, `dm`; default `client`); a chat about a
  client passes the client filter (all except `excluded_sub_account_ids`, or only `included_sub_account_ids`), a client's
  direct messages and the older team chat included; not the owner's own message (`skip_own_messages`, so a bot posting as
  them never answers itself; agency-wide webhooks have no owner, so they skip nobody); and the chat is one the webhook may
  carry *now* (`app.comm_webhook_sees`). Personal: chats its owner reads as the agency's team. Agency-wide: client chats,
  Internal Team and groups an owner is in, never direct messages. Losing access stops the webhook by itself.
- **How it's sent**: a trigger on `comm_messages` (people's messages, not system lines) and `team_chat_messages`
  (`post_team_chat`; sent as `internal_team` with no conversation id or topic) puts the message in `comm_webhook_queue`
  when the agency has a webhook on, in the same transaction. `sendCommWebhooksSoon()` (`apps/web/src/lib/comm-webhooks.ts`)
  sends it in `after()`, once the reply is on its way; the every-minute tick sends whatever is left. New code that posts
  messages should call it, or the message waits for the tick. Each message is claimed once and tried once (no retry);
  one waiting over an hour is dropped. 8 seconds to answer, no redirects, and the address is checked to be public again.
  The result is kept on the webhook (`last_delivered_at`, `last_status_code`, `last_error`).
- **The request**: `POST` JSON with `event`, `delivery_id`, `sent_at`, `agency_id`, `conversation` (`id`, `kind`, `title`,
  `sub_account_id`, `sub_account_name`), `topic` (`id`, `name`), `message` (`id`, `body`, `parent_id`, `sender_user_id`,
  `sender_name`, `sender_role`, `is_client_sender`, `attachments`, `created_at`) and `app_url`. Attachments have `id`, `name`,
  `type`, `size` and an app `url` that needs a sign-in which can read the chat.
- **Checking it**: `X-ASR-Event` (`team_chat.message.created` or `team_chat.webhook.test`), `X-ASR-Delivery`, and
  `X-ASR-Signature: t=<unix seconds>,v1=<hex>`, where v1 is the HMAC-SHA256 of `<t>.<raw body>` with the signing secret.
  Refuse a `t` more than 5 minutes off. The secret (64 hex characters) is shown once, when it's made or renewed; it's kept
  sealed, and no signed-in person can select it.

## MCP tools (agency section "chat")

`comm_hub_list_conversations`, `comm_hub_list_topics`, `comm_hub_read_messages`, `comm_hub_post_message`,
`comm_hub_create_topic`, `comm_hub_move_message`, `comm_hub_list_groups`, `comm_hub_create_group`
(docs/MCP-TOOLS.md "Client Hub"). Webhooks: `list_`, `create_`, `update_`, `test_` and
`delete_team_chat_webhook(s)`, `rotate_team_chat_webhook_secret`. Call recordings: `list_call_recordings` and
`get_call_recording_transcript` (read-only; "Call recordings" below). Files, edits, deletes, DMs and group changes stay in the app in Phase A.

## Tickets (Phase B)

The agency's team turns a client's chat message into a ticket from the message's ⋯ menu ("Turn into Ticket"; only
in client chats, only user messages that aren't deleted, never in the client's Team Chat view).

- `comm_tickets` (migrations 1457–1458) holds it: number (`#TK-1001`, per agency), title, priority (low, medium, high,
  urgent), status (open, in progress, done), the message, an optional project task, the assignee's My board card,
  `show_to_client` and `include_context`. It is separate from `support_threads`.
- RLS: people in the chat read it (`app.comm_can_read_conversation`), and a client only when `show_to_client` is on.
  Nobody writes the table directly. `app.comm_create_ticket` and `app.comm_set_ticket_status` (SECURITY DEFINER,
  `search_path = ''`, granted to `authenticated` only) check the person is the agency's team in that chat.
- With a project (`createCommTicket` in packages/core/src/comm-cards.ts, as the person): a team task goes in the
  project's "Tickets" phase (made the first time) and is assigned, so the assignee's My board card comes with it (the
  project board's own trigger). The function then names it `#TK-<n> <title>` and writes the card's notes: where it came
  from, a "View chat message" link and, with "Attach the message's files and thread", the message, its thread replies and
  file names. Without a project, the card goes straight on the assignee's My board.
- Status stays in step both ways: the card (todo / doing / done) or the project task's done box moves the ticket
  (`app.comm_ticket_sync_card`, `app.comm_ticket_sync_task`), and a status change from the chat moves them.
- The card under the message shows the number, title, status and priority (the team changes the status there); the
  client sees it when "Post the ticket status on the message" was on. The Client Hub's own **Tickets** tab
  (`?c=<sub>&tab=tickets`, right of Calls; Projects & Tasks shows only projects, phases and tasks) lists every ticket of
  the client, newest first, with its priority, a status menu, assignee, board and a "View chat message" link
  (`?m=<message>`: the chat scrolls to it, loading earlier pages if needed, opens its thread for a reply, and highlights
  it). With none yet it says how to make one and links to the chat.
- No waiting: "Create Ticket" returns the new card, which shows under the message at once with a toast; a status
  change shows straight away and goes back (with the error) if the save is refused (`getCommTicketCard`, as the person).

## Meetings (Phase B)

"Schedule Meeting" in the chat header (the agency's team): title, date, start time, duration, agency and client guests,
"Auto-generate Google Meet link" (on by default) and notes. "Send Invites & Post in Chat":

1. `app.comm_create_meeting` (as the person; migration 1459) checks them, the guests (people in the chat, on the right
   side; client guests only in client chats), the time (not more than an hour ago, 5 minutes to 12 hours, a real time
   zone), posts a "📅 title · when" message in the open topic mentioning the guests, and stores `comm_meetings`.
2. The action returns the meeting's card at once (`getCommMeetingCard`, as the person), and after the reply (`after()`)
   the server sends the invites from the organiser's own connected calendar (`sendCommMeetingInvite`, service
   role, only for the meeting just made and only while its invites are pending): `app.comm_meeting_invite` gives the
   guests' emails, `createGuestEvent` in calendar-sync.ts makes the event with `attendees` and `sendUpdates=all` (Google
   emails every guest; with `conferenceDataVersion=1` it makes the Meet link; Microsoft 365 sends its own invites, with
   no Meet link) and `app.comm_meeting_invite_result` records `sent`, `no_calendar` or `failed` (also `failed` when the
   step broke before that, `markCommMeetingInviteFailed`). The row's update pings the chat, so the card's "Sending
   invites…" turns into the result (or the Meet link) without a reload.
3. Without a connected calendar the meeting is still posted: its card offers Add to calendar (Google's add-event link)
   and an .ics file (`/api/comm-hub/meetings/<id>/ics`, read as the person: RLS).

Times: the dialog asks for the date and time on the client account's clock (`sub_accounts.timezone`, the
conversation's `timeZone`; Asia/Kolkata for the team's own chats), not the device's, and the card shows them on that
clock with its short name ("IST"). The meeting card shows the title, the time, the guests, Join (the Meet link) and Add to
calendar. RLS: people in the chat read meetings; nobody writes the table directly.

The **Meetings** tab of a client (`tab=meetings`) is something else: recorded Google Meets with transcript and summary, for
the agency's team only (docs/NOTETAKER.md). Schedule Meeting's **Record with the notetaker** (`comm_meetings.notetaker`, `app.comm_meeting_notetaker`)
sends the notetaker once the invite has made the Meet link; it counts under the agency's own account.
Its Google account then joins the event's guests without another email from Google (docs/NOTETAKER.md "As a guest of the event").

## Extension slots

- `data-comm-slot="header-actions"` in the chat header (`headerActions`); `data-comm-slot="menu"` in the header's ⋯
  menu (`menuItems`); each message's ⋯ menu (`messageMenuItems(message)`); `data-comm-slot="message-footer"` under each
  message (`messageFooter(message)`); `data-comm-slot="tickets"` in the Tickets tab.
- A wrapper provides them with `CommExtensionsContext` and merges with the one around it (`useCommExtensions()`), as
  `CommHubExtras` (components/comm-hub/hub-extras.tsx) does, so later phases compose. Things rendered in the slots can
  read the open chat with `useCommPane()`: the conversation (the client's view already applied), the open topic, its
  tickets and meetings (`cards`, from the feed), `putCards()` (show a card just made or changed before the next refresh),
  `refresh()` and `notify()`.

## Calls, callbacks and voice notes (Phase C)

Clients call their Account Manager from Team Chat in the browser (WebRTC, audio only). No phone number is stored,
shown or dialled anywhere.

- **Account Manager**: `app.comm_account_manager(sub)`, the operator of the client's latest non-archived project, if
  they're still an agency-wide member.
- **Whom a client can call** (`people` in `app.comm_call_availability`, from `app.comm_call_people(sub)`): everyone at
  the agency with Client calls on who is on this client's team, the Account Manager first, each with their name, state
  and hours. One person: a direct button ("Call Account Manager", or "Call <name>" when it isn't the manager). Two or
  more: the button opens a list (`[data-call-manager="menu"]`, `[data-call-pick=<user>]` with `data-state`) to pick
  from. Nobody: no button. The database checks the pick again: `app.comm_call_start(sub, offer, callee)` refuses
  (42501) anyone who doesn't take client calls or isn't on this client's team, whatever the page sends.
- **Settings** (`comm_call_settings`, one row per agency and person): "Enable client voice calls", office hours (days,
  from / to, time zone; default Mon–Fri 10:00–19:00, Asia/Kolkata) and a status (Online / Busy / Offline). People set
  their own on the Team page ("Client calls"); owners and people who manage the team can set anyone's
  (`app.comm_call_save_settings`). The status picker sits in the Client Hub header (`app.comm_call_set_status`).
- **Availability**: `app.comm_call_availability(sub)` gives the client the manager's name, state (`online`, `busy`,
  `offline`, `after_hours`, `disabled`) and hours, never their contact details. The button
  (`[data-call-manager=<state>]`) only shows when calls are on, and re-checks every 30 s.
- **Calls** (`comm_calls`, `comm_call_signals`): `app.comm_call_start` (client → manager) and `app.comm_call_back`
  (manager → client, from a callback) refuse when the other side isn't available (hint `unavailable`; the client then
  gets the fallback dialog). Each side gathers ICE for about 2.5 s and sends its SDP with the routes found so far
  (`app.comm_call_answer` / the start call); routes found later (TURN relays often are) follow as trickled candidates
  (`app.comm_call_candidates`: up to 50 at a time and 200 a side, only `candidate`, `sdpMid`, `sdpMLineIndex` and
  `usernameFragment` kept; the callee reads the caller's while it rings, the caller the callee's once answered). The
  SDP rows are deleted when the call ends. Realtime broadcasts on `comm-call-<userId>` (event `call`) carry ids only;
  the dock reads the call with `app.comm_call_get` and polls (1.5 s while ringing or reconnecting, 5 s while connected,
  and incoming every 15 s with Realtime or 5 s without, plus at once when the page comes back into view, regains focus
  or the network returns). The incoming poll is a GET to `/api/comm-calls/incoming` (as the person, RLS), not a server
  action: Next runs a page's server actions one at a time, so a poll would hold up the person's own saves. `app.comm_call_expire` marks rings over 60 s missed and calls over 4 h ended. The caller
  gives up after a 45 s ring (`CALL_RING_TIMEOUT_MS`).
- **Reconnecting**: a connection that drops after it was up (`disconnected` or `failed`) shows "Reconnecting…"
  (`[data-call-dock="reconnecting"]`). The caller restarts ICE (`app.comm_call_restart`: the caller's numbered offer,
  the callee's answer to that number; at once on `failed`, after 2 s on `disconnected`, again every 5 s), for up to
  10 s (`CALL_RECONNECT_MS`; the callee waits 3 s longer), then ends the call as `failed` / `dropped`.
- **Why calls end** (`comm_calls.end_reason`): `hung_up`, `declined`, `cancelled`, `no_answer`, `no_route` (never
  connected), `dropped`, `page_closed` or `timed_out` (left open 4 h), from `app.comm_call_end(call, reason, detail)`
  and `app.comm_call_expire`. `comm_calls.relayed` (`app.comm_call_connected`) records whether the audio went through a
  TURN relay. Closing the page ends the call (`page_closed`), but not when the page only goes into the back/forward
  cache, and not a call still ringing on that device.
- **ICE servers** (`callIceAction`, only for signed-in people): with `CLOUDFLARE_TURN_KEY_ID` and
  `CLOUDFLARE_TURN_KEY_SECRET` on the server, short-lived Cloudflare TURN credentials (`callIceServersFor`: 6-hour
  credentials, reused for an hour; the key never leaves the server; $0.05 per GB after 1,000 GB a month). Without them,
  or if Cloudflare doesn't answer in 3 s: Google STUN, plus TURN when `NEXT_PUBLIC_TURN_URL`, `TURN_USERNAME` and
  `TURN_CREDENTIAL` are set. To set up Cloudflare: Dashboard → Realtime → TURN Server → Create, then add the key ID and
  token as Sensitive variables in Vercel (Production and Preview); they apply from the next deploy.
- **Notification taps** (`apps/web/public/sw.js`): when an app page is open, the service worker hands it the link
  (`postMessage` `asr-open`, answered within 500 ms) instead of reloading it, so a call that's on isn't cut off. The
  call dock answers `?call=` links in place and opens other links without a reload (not into the other layout while
  a call is on). Pages that don't answer are navigated as before.
- **Call dock** (`apps/web/src/components/comm-calls/call-dock.tsx`, in both layouts): the call engine (ringing,
  connecting, the ringtone) and `?call=<id>`, which answers the call a push notification was tapped for.
- **Call screen** (`call-screen.tsx`), like a phone's: full screen on phones and a tall centred panel on bigger
  screens (`[data-call-dock=<phase>]`: preparing, outgoing, incoming, connecting, connected, reconnecting), with the
  person's initials, name, who they are (the client's name, or "Account Manager"), the state ("Ringing… 0:07",
  "Connecting…", "Reconnecting…", the timer `[data-call-timer]`) and big round buttons: Accept and Decline (plus
  "Message": decline with a quick reply or your own words, posted in the client's # General by
  `declineWithMessageAction`), Mute and Hang up (Cancel while it rings, and already while it's still being set up
  ("Calling…"): the setup stops, the microphone is let go, and a call the server already started is ended as cancelled,
  so the other side stops ringing). The chevron minimises it to a bar at the top
  (`[data-call-minimised]`: name, state, Accept / Decline or Hang up; tap to return), and so does the phone's Back
  button (the open screen has its own history entry, taken off when the call ends).
- **The team calls the client** (`app.comm_call_client(sub, callee, offer)`): the Client Hub's **Call** button
  (`[data-call-client]`; a menu when the client has more than one person) rings one of the client's people. Anyone on
  the agency's team who can open the client's chat may call; the callee must be an active member of the client account
  and not on the agency's team. The same 5 s spacing, busy check (hint `unavailable`) and ringing as other calls; the
  push says "<name> is calling" ("is calling you back" only for a callback).
- **Call lines** (`app.comm_call_line`, a trigger on `comm_calls`): every call that stops ringing or ends leaves one
  system line in the client's # General (`system_event` `{type: "call", status, direction, caller, callee, duration_s,
  …}`): "You called Chris · 3:12", "Missed call from Asha · Missed", "Declined", "Couldn't connect"
  (`[data-call-line=<status>]`, `describeCall`). Unlike move notes, everyone in the chat reads them (RLS:
  `comm_messages_select`); they don't push or count as unread (the missed-call push comes from the call itself).
  **Call back** on a line (`callBack` extension slot, `[data-call-back]`): for the team, it rings that client person;
  for the client, it calls the person it was with, or their Account Manager when that one doesn't take calls (only on
  calls they were on).
- **Calls tab** (`app.comm_call_log(sub, limit)`, newest first, up to 200): the Client Hub's `?c=<sub>&tab=calls` lists
  every call with the client for the team; Team Chat's `?view=calls` lists the client person's own calls
  (`[data-call-log]`, `[data-call-entry=<status>]`), each with Call back.
- **Callbacks** (`comm_callbacks`): "Request a callback" (a time and a note, up to 500 characters) posts a message
  in # General and links the row to it (`app.comm_request_callback`). The message shows a live card
  (`[data-callback-card=<status>]`, `app.comm_callback_cards`) with the status; the team gets "Call back now",
  "Schedule", "Mark done" and "Cancel" (`app.comm_callback_update`), and the client can cancel their own request.
  A callback call that connects marks it done. The card, "Schedule" and the request form show and take times on the
  account's clock (as the message does), with its short name, whatever the viewer's device says.
- **Voice notes** (`comm_voice_notes`): the browser records (MediaRecorder, up to 5 min and 10 MB) and plays it back
  before sending. `startVoiceNoteAction` gives a one-time upload address only after `app.comm_can_post` for the
  client's chat, in the private `library` bucket under `<account>/chat/`; `sendVoiceNoteAction` reads it back, checks
  it by its bytes (WebM, MP4 / M4A or Ogg), posts it in # General (so it lands in Library → Chat Uploads like other
  chat files) and records it, removing the file if refused. Messages play it inline (`audio[data-comm-voice-note]`).
- **Push**: right after a call, callback request or voice note, `after()` sends a push to the other side
  (`sendCallAlert`: `app.comm_call_alert_claim` as `app_service` claims the row once, then Web Push). A call's push
  (`kind: "call"`: urgency high, a 60 s TTL, Answer and Decline buttons, vibration, stays on screen) goes out again
  every 2 s while it rings, up to the caller's 45 s (`app.comm_call_ring_state` as `app_service`; each one alerts the
  phone again, with its own sound and vibration settings). Once it stops ringing, a last push with the same tag
  replaces it: "Missed call from …" (`kind: "missed-call"`, kept a day) when the caller gave up or nobody answered, or
  a silent "Answered" / "Declined" (`kind: "call-ended"`) that the service worker closes after 3 s, so the ring
  doesn't stay on the person's other devices. "Decline" on the notification posts to
  `/api/comm-calls/<id>/decline` (same-origin, as the signed-in person, only while the call still rings for them)
  without opening the app; "Answer" opens the `?call=` link.
  Phones with the ASR CRM app from version 1.1 ring by themselves instead (CallKit, ConnectionService), told once when it
  rings and once when it stops; Answer, Decline, mute and hang up on the phone's own call screen reach the call dock through
  `apps/web/src/lib/native-calls.ts` (docs/MOBILE-APP.md "Calls").
- **Sounds and the screen** (call dock): an incoming call rings in the app (a phone-style double ring every 3 s, at a
  normal volume) and vibrates where the device can (Android); the caller hears a quiet ringback ("ring-ring", 400 Hz)
  while it rings. Browsers keep sound off until the page was used once, so one shared AudioContext is woken by the
  first tap or key press. The tab's title shows "📞 <name> is calling" while it rings, and the screen stays on during
  a call (Wake Lock, where the browser allows it).
- The extension providers merge with any parent `CommExtensionsContext`, so other phases' buttons and footers still
  show next to these.

## Voice typing

The microphone in the message box (`voice-typing.tsx` in the shared `Composer`, so every chat has it: the Client Hub, Team
Chat's channels, groups and direct messages, My team, client DMs and threads) writes what's said into the box. The words are
ordinary text to read over, change and send. **The sound never leaves the device**: it's turned into text in the browser by
[TinyASR](https://github.com/dkaraush/tinyasr) (Telegram, Apache 2.0), nothing is uploaded, stored or logged, and it costs
nothing per use. It's apart from voice notes, which do send a recording.

**Using it.** Tap the microphone, speak (up to 2 minutes; it stops by itself at 1:59), tap Stop or press Enter: the words go in at
the cursor, over anything selected. Cancel or Escape drops the take, and so does leaving the chat. The bar with the timer lies
over the text box and Stop takes the microphone's place, so the composer keeps its size. Only one box records at a time. A refused
microphone, no words, a failed download and a browser that's too old (no WebAssembly SIMD, `DecompressionStream` or
MediaRecorder: the button is dimmed, with a tooltip, and a tap says why) each get a plain message under the box.

**Languages** (`lib/voice-typing/languages.ts`; the small menu next to the microphone, remembered per person on the device in
`localStorage`):

| Choice | Speech model | Written as |
|---|---|---|
| Hinglish (default) | Hindi pack, `hi` | Roman letters: the model writes Hindi in Devanagari and English words in Latin letters, then `toHinglish` (`hinglish.ts`) turns the Devanagari into the usual Hinglish spelling |
| Hindi | the same Hindi pack, `hi-Deva` | Devanagari |
| English | English pack, `en` | English |

There's no Auto: TinyASR's language detector doesn't know Hinglish and often took it for Punjabi, Gujarati or English. Hinglish
also understands plain Hindi and simple English, so it's the default. To improve a spelling, add the word to the lists in
`hinglish.ts` (and a case to `apps/web/test/voice-typing.test.ts`).

**How it runs.** `use-voice-typing.ts` (the hook) drives `voice-state.ts` (the states, a pure reducer), `record.ts` (MediaRecorder, then
16 kHz mono with `OfflineAudioContext`) and `engine.ts`, which starts `voice-worker.ts` in a Web Worker so the page never freezes.
The messages between them are in `protocol.ts`. The WebAssembly build is the single-threaded one: threads need the COOP / COEP headers,
which would break embeds and payment windows. The worker is closed after 3 quiet minutes to give the memory back. It decodes greedily
(TinyASR's default beam search left some short clips blank) and tries again with a beam of 4, then with the whole take, only if nothing came out.

**When nobody spoke** nothing is written, in any language, and the box says "Didn't catch any words". The Hindi model makes words up from
noise ("Aur yeh ek bahut ba"), and TinyASR's own speech detector lets it: one 32 ms blip is enough. So the worker first runs the same
detector file itself (Silero VAD, `silero.ts`: TinyASR doesn't say what it heard) and `speech.ts` decides:

- Speech has to last 0.28 s, with 0.18 s of it and two fifths of the whole beyond doubt (odds over 0.9), and be louder than 0.0003 (RMS); under a
  second of it, 0.002. Else the speech model isn't even asked.
- Only the stretches with speech are decoded, with 0.6 s around each (with less, sentences lost words).
- Under a second of speech, words that can't have been said in it are dropped: too many for the time, the model's stock phrase, a last
  word broken off after one letter, or one word over and over.

A very short word can be refused ("ji" or "kab" on its own, about a quarter of a second): the model mostly wrote something else for those anyway.
The thresholds came from 720 takes of recorded noises (ESC-50) and 240 of synthetic ones against 112 short words and whole sentences; change them only with such a
comparison, and expect a cough or a laugh to be the hard case.

**The files.** Nothing is loaded before the first tap with the microphone allowed. Then the speech model (Hindi 32 MB, English 33 MB, the speech
detector 2 MB, WebAssembly under 1 MB) downloads once, while the person is already speaking, with its progress shown, is checked against
its SHA-256 and kept in Cache Storage (`asr-voice-<version>`, which `public/sw.js` leaves alone). `voice-files.json` pins the TinyASR
commit, sizes and hashes. They're served from our public R2 bucket, `asr-app/voice-typing/<version>/` (docs/R2.md), cached for
good. `scripts/voice-files.mjs` copies them there from TinyASR's repository during the web build, only when they're missing; it never fails
the build. Without the R2 settings (CI, a developer's build) nothing is copied and voice typing says it couldn't be downloaded; to try it locally:

```bash
pnpm --filter @asr/web exec node scripts/voice-files.mjs --local
```

(into `public/_asr`, after which start the app without `NEXT_PUBLIC_R2_PUBLIC_URL`). **To move to a newer TinyASR**, change the commit, the
folder, sizes and hashes in `voice-files.json`; people download the new files on their next use and the old cache is dropped.

**The phone app** uses the same code; it already asks for the microphone for calls (`RECORD_AUDIO`, `NSMicrophoneUsageDescription`).

Licences: `apps/web/public/third-party-notices.txt`, linked from the language menu. Tests: `apps/web/test/voice-typing.test.ts`,
`apps/web/test/voice-typing-speech.test.ts` (silence and noise, with the real detector) and `apps/e2e/tests/351-voice-typing.spec.ts` (with a
stand-in for the worker; for silence and noise the real worker, with a recogniser that always answers. No model is downloaded).

## Group calls, huddles and team calls

Calls with more than two people, and calls between teammates (migration 1512). Audio goes straight between browsers: a
mesh, where each page has its own WebRTC connection to every other page. No media server, so no cost beyond TURN; that
is why a call holds at most **6 people** (`CALL_MAX_PEOPLE`, counting those being rung; the database enforces it under
a lock). The same ICE servers, call screen, sounds, push and phone ringing as client calls.

- **Rooms** (`comm_call_rooms`; `comm_call_room_members`: who is ringing, joined, left, declined or missed;
  `comm_call_room_signals`: the pages' connection messages, removed once handled). Kinds: `direct` (two teammates),
  `huddle` (one live per internal chat), `conference` (a client call someone was added to) and `group` (several of an
  internal workspace's team; "Internal workspaces" above). Nobody writes these
  tables directly: every step is an `app.comm_room_*` function that checks the person.
- **Team calls**: the direct message's **Call** button (`[data-call-teammate]`), or Call on a teammate's card
  (`app.comm_room_start_direct`). Both people must be on the agency's agency-wide team. It rings like a client call
  (45 s), and leaves a call line in the direct message ("You called Asha · 3:12") with Call back. Someone on a team call
  or huddle shows as Busy to clients.
- **Huddles**: **Huddle** (`[data-huddle-start]`) in Internal Team and in groups starts one, ringing nobody; while it's
  on, everyone in that chat sees a strip under the header with who is in and **Join** (`[data-huddle-banner]`,
  `[data-huddle-join]`, read by GET `/api/comm-calls/huddle?conversation=`). Only people who can read the chat can see or
  join its huddle. It ends when the last person leaves.
- **"+ Add teammate"** (`[data-call-add]`) on a live client call, whichever side called: only the agency's side has it.
  It lists the agency's team (Client calls on or off) and the client's other people (`app.comm_room_invitees`), and rings
  the one picked (`app.comm_room_invite`): "<name> is adding you to a call with <client>". The database refuses the
  client's side, and people of other clients. The client sees who joined, not who is being rung. When they accept, the call becomes a
  conference. The first two keep the connection they have, so their sound isn't interrupted, and each connects to the
  newcomer. Being added gives no right to be called: the client still can't ring that teammate.
- **Hanging up** a conference takes that person off; the others go on. It ends once nobody from the agency, or only one
  person, is left. If the first two's own connection drops while both are on the conference, the room links them instead.
- **Clients** never see, join or signal an internal call: they aren't on the agency-wide team, RLS returns no rows for
  rooms they weren't let into (`app.comm_room_can_read`), and the functions refuse them. Tests:
  `packages/db/test/comm-call-rooms.test.ts`, `packages/db/test/rls.test.ts`, `apps/e2e/tests/327-call-rooms.spec.ts`.
- **The mesh** (`components/comm-calls/mesh.ts`): one POST to `/api/comm-calls/rooms/<id>` per round says this page is
  there (with its mute), hands back the messages it handled, sends its own, and returns who is on the call: every
  second while someone is connecting, every 4 s after, and at once on a Realtime ping (`comm-call-<userId>`, the room's
  id only). Of two people the one who joined later makes the offer. A pair that fails, stays down 3 s or doesn't connect
  in 12 s starts over by itself, without touching the others. A page not heard from for a while is taken off; opening the
  call on another page moves it there.
- **On screen**: huddles and conferences show everyone (`[data-call-participant=<user>]` with `data-state` and
  `data-speaking`): a ring around whoever is speaking (measured in the browser, sent nowhere), who is muted, ringing,
  or couldn't join. **Leave** instead of Hang up, Mute (also on the minimised bar), and Speaker, which in a browser
  turns the others' sound off and on.
- **Push and phones**: `sendCallAlert(…, "room", <ring>)` (`app.comm_call_alert_claim` kind `room`, then
  `app.comm_call_ring_state`), the same payload as a client call with the ring's id as the call id, so the phone apps ring
  without an update. `/api/comm-calls/incoming?rooms=1` returns `{ calls, invites }`; `/api/comm-calls/<id>/decline` takes a
  ring's id too.

## URLs

- `?c=<sub>&tab=chat|projects|library|calls|tickets&topic=<id>&thread=<id>&m=<message>` (`&project=<id>` and `&panel=notes` on Projects & Tasks); the client's Team Chat:
  `/s/<sub>/team-chat?view=messages|calls` (`m`: scroll to and highlight a message)
- Direct messages with clients: `?c=<sub>&dm=<person>` (agency), `/s/<sub>/team-chat?dm=<person>` (client)
- My team: `/s/<sub>/team-chat?tab=team&channel=<id>|with=<person>&topic=<id>&thread=<id>&m=<message>`
  (`/s/<sub>/team-chat/my-team` goes there, with the same parameters)
- `?team=internal|group:<id>|dm:<userId>&topic=<id>&thread=<id>`
- `?notes=<sub>&old=1`: the earlier team chat (`?notes=<sub>` alone goes to Projects & Tasks with Team notes)

## Call recordings

Calls with the agency's voice Account Manager are recorded the same way, by the client's own page: docs/VOICE-AGENT.md.

Client calls (one to one, and with teammates added) are recorded on the agency's side and transcribed (migration 1514).
Only the agency's team on that client can open a recording or its transcript.

- **What is recorded**: a live client call, by the page of one of the agency's people on it. Calls between teammates and
  huddles never are: `app.comm_recording_start` takes a client call only. It starts by itself unless the agency turned
  that off ("Record client calls automatically" in the Calls tab; owners and team managers; on by default,
  `comm_call_recording_settings`); with it off, the call screen's **Record** starts one. **Stop recording**
  (`[data-call-record]`) works for anyone on the agency's side, and after it the call isn't recorded again on its own.
- **Everyone sees it**: a red dot, "This call is being recorded" for the client, on the call screen and the minimised bar
  (`[data-call-recording]`), read with the call every few seconds (`app.comm_recording_state`). The app only shows a notice;
  whether the law where the people are also asks for spoken consent is for the agency to check.
- **How** (`apps/web/src/components/comm-calls/call-recorder.ts`): the microphone and everyone's voices are mixed in the
  browser and recorded as Opus (24 kbps, about 11 MB an hour), in 10-second parts. Each is put straight into the private
  `call-recordings` bucket at `<account>/<recording>/p00000`, with a one-time address made with the person's own session
  (`app.comm_recording_can_upload` is the bucket's insert rule). A closed tab costs the last part at most. When the recorder is quiet
  for a minute, another of the agency's pages on the call starts a new recording; after three, the tick closes it.
- **Putting it together and transcribing** (`runCallTranscripts` in `packages/core/src/comm-recordings.ts`, run by
  `/api/comm-calls/recordings/run`, kicked when a recording ends, on Retry, and by the minute tick): the parts are joined into
  `call.webm` (or `.m4a`, `.ogg`) and removed, then the sound goes to the agency's speech provider. The recording can be played even
  when transcribing fails; the tab then says why and offers **Retry**.
- **Whose key**: the agency's own key from Agency → AI settings, sealed with `APP_ENCRYPTION_KEY`: Grok (xAI
  `/v1/stt`, with speakers) first, else OpenAI (`whisper-1`, up to 25 MB, no speakers). `XAI_API_KEY` / `OPENAI_API_KEY`
  on the server are used only for the agency in `AI_ENV_FALLBACK_AGENCY_ID`. Never the client's own key. The provider bills
  the agency directly; it isn't counted in the app's AI spend.
- **Where it shows**: in the agency's Calls tab (`?c=<client>&tab=calls`), under the call's own line (`[data-call-recording-entry]`), as a closed row (length and status) that opens to
  a player (`/api/comm-calls/recordings/<id>/audio`: after the person's own read, a link for an hour made with their
  session), the transcript's status (Processing, Ready, Failed with Retry), and the transcript, searchable, with times
  (press one to hear it) and speakers. Speakers are "Speaker 1", "Speaker 2" as heard, not matched to names. A call
  stopped and started again, or taken over by a teammate, has several. The tab shows the last 50 calls, or 200 with "Show older calls"; the
  MCP tools reach all of them. The client's own Calls tab shows the same calls without any of this: its page never reads
  recordings, and RLS gives clients none.
- **Tables**: `comm_call_recordings`, `comm_call_transcripts` (text and `segments`: start, end, speaker, text). Read by
  `app.comm_team_on(sub_account_id)`; nobody writes them directly. The files of deleted client accounts go with
  `app.orphan_storage_files`, as do parts left over for a day. Recordings are otherwise kept: there is no automatic
  deletion yet.
- **Limits**: a call is recorded only while one of the agency's people has a browser that can (all current ones; in the
  background a phone may pause the page). The browser needs one tap or key press on the page first, as for any sound.
