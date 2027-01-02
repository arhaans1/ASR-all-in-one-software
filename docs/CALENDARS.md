# Calendars

Booking calendars, the public booking page and appointments. The ROADMAP's "Calendars and booking"
lines list what each part does; this file covers the parts that need more explanation.

## Calendar view and appointment list

The Calendars page has three tabs: **Calendar view** (the default once a calendar exists), **Appointment list** and
**Calendars** (each calendar's booking page, settings and appointments).

- **Calendar view.** Month, week or day grid of the appointments on every calendar in the client account, with Today
  and previous / next. Each calendar has its own colour (see "Calendar colours"); "Colour by user" colours by the assigned person instead
  (grey for nobody). Click calendar chips to show only those calendars; the person menu shows one person's (or
  unassigned) bookings. A month day shows three bookings and "+N more", which opens that day. Overlapping bookings sit
  side by side; cancelled ones are struck through, no-shows faded. Up to 2,000 appointments per view. The week and
  day grids cover 12 AM to midnight, fill the rest of the window and scroll inside themselves with sticky day headers
  (so the page has one scrollbar); they open at 8:00, the first earlier appointment, or an hour before now when today
  is shown (`gridOpenMinute` in `packages/core/src/appointment-view.ts`).
  **Drag to move:** in the week and day grids a booked appointment can be dragged to another time or day (15-minute
  steps, kept within the day, same length). A dashed outline shows where it lands; on drop a **Move this booking?**
  dialog shows the old and new time, and **Move** reschedules it like Reschedule does (the visitor gets the
  rescheduled message, a connected Google / Outlook event and a Zoom meeting move too). Nothing changes without the
  confirm (`dropMinute` in `packages/core/src/appointment-view.ts`). In the month view, drop it on another day to move
  it there at the same time.
- **Who a booking is with.** "Assigned to" in the grid, list, details, CSV, filters, dashboard and reports is the
  calendar's host (`owner_user_id`), or on round robin the person who got it (`appointments.assigned_user_id`, saved only
  there): `appointmentHost` in `packages/core/src/appointment-host.ts`.
- **Appointment list.** Date and time, contact (opens the contact), calendar, assigned person, meeting link, status
  and created date. Filters: upcoming (soonest first), past, custom dates or all; calendar; assigned person; status;
  search by contact name, email or phone (4+ digits match the number however it's written). Sort by clicking a column
  header; 50 a page. **Export CSV** downloads every row matching the filters (up to 20,000).
- **Details panel.** Clicking an appointment in either tab opens its details (contact, email, phone, calendar, person,
  meeting link, location, notes, booking answers, source, created). From there: **Reschedule**, **Change who it's with** (round robin), mark completed,
  no-show, cancel or booked again, and Start Zoom for the host.
- **Reschedule by the team** (`rescheduleAppointment` in `packages/core/src/appointment-search.ts`) keeps the length,
  and isn't held to the booking hours or notice (the team can move a booking anywhere), but the database still refuses
  a clash with another booking on that calendar or a full group time. Reminders go out again for the new time, the
  Google / Outlook event and Zoom meeting move, and a contact note records it (skipped when the person can't see the
  contact's notes). Only booked appointments can be moved.
- **Changing who it's with** (round robin calendars only; `reassignAppointment` in
  `packages/core/src/appointment-search.ts`). **Change who it's with** in the details panel moves a booked appointment
  to another member of the calendar's team, at the same time. The database refuses a person who already has a booking
  on that calendar then (`appointments_no_overlap`), and only the calendar's team can be picked. A contact note records
  it ("…" on <time> is now with <name>), and the round robin lead assignment follows, as for any move to another member
  ("Assigning the lead" below). The Google / Outlook event and the Zoom meeting follow the new person
  (`pushAppointment` with `rehost`):
  - An event in the previous person's own calendar is removed there and made in the new person's (or the calendar's
    connection). An event in the calendar's own connection stays where it is.
  - A Zoom meeting in the previous person's Zoom is deleted and a new one made in the new person's Zoom.
  - When that gives the visitor a new meeting link, the team is told to send it ("The meeting link changed too");
    nothing is sent to the visitor automatically, and reminders carry the new link.
  The visitor's reschedule link already moves a booking to another free member; that move uses the same path, so its
  event and Zoom meeting follow too. MCP: `change_appointment_host`.
- **Times** are in the client account's time zone (Settings), not the viewer's device.
- **Who sees what.** Everything is read with the person's own session, so row-level security applies: people whose data
  scope is "assigned" see and move only their own bookings and those of contacts they can see.
- Filters live in the address (`?tab=calendar&view=week&date=2026-12-07&cal=…&user=…&color=user`, `?tab=list&range=custom&from=…&to=…&status=…&q=…&sort=…&dir=…&page=…`),
  so a view can be bookmarked or shared with the team. Code: `packages/core/src/appointment-view.ts` (browser-safe
  parsing and grid dates), `searchAppointments` (one statement per page, with the total), `/s/[id]/calendars/export`.

## Booking for a contact

Staff with "Book and move appointments" (`calendars.book`) can book a time for a contact: **Book appointment**
on the Calendars page (pick the calendar and contact) or in the Appointments card on a contact's page. The date and
time are in the client account's time zone.

- Like the team's reschedule, it isn't held to the booking hours, notice period or booking window, and paused
  calendars can be booked (pausing only closes the booking page). Paid calendars take no payment here.
- The database still refuses a time that clashes with another booking, or a full group time (the same rules as
  every booking). On a round-robin calendar the team member is picked in the dialog, and clashes are per member.
- It's written as the signed-in person (`bookAppointmentForContact` in `packages/core/src/appointment-booking.ts`),
  so row-level security decides which calendars and contacts they can book. `source` is `team`.
- The confirmation and reminders go out as for any booking (the jobs tick), unless "Send them the booking
  confirmation" is unticked (the confirmation is then marked as sent). The "Appointment booked" automation trigger
  fires, the event goes to the connected Google / Outlook calendar (with a Meet or Zoom link when the calendar makes
  one), and the contact gets a note.

### Repeat bookings

**Repeat** in the Book appointment dialog books the same time again every week, 2 weeks, 4 weeks or month,
2 to 12 bookings in all (`repeat` in `bookAppointmentForContact`; `repeatStarts` works out the times in the
calendar's time zone, so the local time stays the same across daylight saving changes, and a 31st falls on the
month's last day).

- All or nothing: the bookings are written in one transaction, so if one clashes nothing is booked, and the error
  names which one ("Booking 3 of 6 (…) clashes with another booking on this calendar. Nothing was booked.").
- One confirmation, for the first booking (the others are marked as confirmed); each booking gets its reminders,
  its Google / Outlook event and its meeting link. One contact note lists every time.
- The "Appointment booked" automation starts once for the series: the later inserts find the contact's run
  already active (`app.enroll_contact`'s `ON CONFLICT ... DO NOTHING`).
- Each booking is its own appointment afterwards: moved, cancelled or marked on its own.
- MCP: `book_appointment_for_contact` takes `repeat_every` and `repeat_times`.

## Group bookings

A one-person calendar can take several bookings at the same time, for a class, group session or workshop.
Set **People per time** (Booking rules) above 1, up to 500. The MCP connector does the same with `set_calendar_seats`.

- **Who can book.** Visitors book a seat. A time stays on the booking page, with "N left" under it, until all its
  seats are taken. A time that overlaps a group time without matching it (for example 10:30 next to a 10:00 class)
  stays blocked. The same person can't take two seats at one time.
- **How it's enforced.** The database checks every new or moved booking (`app.appointment_seats` trigger), whether it
  comes from the booking page, the visitor's reschedule link, the team or a paid booking's hold. Bookings at exactly
  the same start and end share the time, up to the seats. Any other overlap is refused, the same as on a normal
  calendar. Group bookings are marked `shared_slot` and skip the one-booking-per-time rule.
- **Moving and cancelling.** A visitor's reschedule link can move their seat to another time that has room. Cancelling
  gives the seat back. You can't lower the seats below what a coming time already has.
- **Meeting links.** Group calendars use one shared link: put it in **Location** and choose "No automatic meeting
  link". A Meet or Zoom link per booking would give each person a different meeting, so that combination is refused.
- **Limits.** Group bookings work on one-person calendars only, not round robin (the database refuses the
  combination). Each booking still gets its own event in a connected Google or Outlook calendar, its own messages and
  its own manage link.

## Most bookings a day

A calendar can cap how many bookings visitors make on one day, for example "at most 3 strategy calls a day". Set
**Most bookings a day** (Booking rules) from 1 to 100; leave it empty for no limit. The MCP connector sets it with
`max_per_day` on `create_calendar` / `update_calendar` (null turns it off).

- **What counts.** Every booking on the calendar that day, in the calendar's time zone: booked ones and paid bookings
  still waiting for payment. On a round robin or collective calendar the limit is for the whole calendar, not per
  team member. On a group calendar each person who books a seat counts.
- **The booking page.** Once a day has that many bookings, it shows no more times that day (the page, the embed,
  Booking sections in pages, `GET /api/book/<calendar>/slots` and MCP `get_free_slots`). The full days come from
  `app.calendar_full_days`, a visitor function that returns only the dates.
- **How it's enforced.** The database checks every visitor's new booking and every move to another day by the
  visitor's manage link (`app.appointment_day_limit` trigger, migration 0990), so two visitors can't both take a
  day's last booking. A full day is refused with "That day is fully booked. Please pick another day." A booking moved
  within its own day still counts once, so the visitor can always move it to another time that same day.
- **The team isn't limited.** Booking for a contact, moves and status changes in the app, the MCP staff tools and the
  host moving the event in their own Google or Outlook calendar can go over it. MCP `book_appointment` books as a
  visitor would, so it follows the limit.
- **Changing it.** Lowering the limit doesn't touch bookings already made; days over the new limit just take no more.

## Calendar colours

Each calendar's bookings have a colour in the Calendar view (GoHighLevel's "event colour"): calendar → Settings →
**Details** → **Colour in the Calendar view**. Pick one of 12 colours or any other, or **Automatic** (the default).

- An automatic calendar takes the next colour in the list by its place in the account's calendars (A to Z), so it can
  change when calendars are added or renamed; picking one keeps it fixed. Two calendars can share a colour.
- The colour is used for the bookings, the calendar chips and the legend when the view is coloured by calendar;
  "Colour by user" ignores it. The booking page doesn't use it (that has the booking page brand).
- MCP: `create_calendar` / `update_calendar` `color` (`"#rrggbb"`; `null` = automatic); `get_calendar` returns it.

**Database:** `calendars.color` (null or `#rrggbb` in lower case, `calendars_color_check`). Tests:
`packages/core/test/calendar-color.test.ts`.

## Event title

The title of the event made for each booking in a connected Google or Outlook calendar, and of its Zoom meeting
(GoHighLevel's "meeting invite title"): calendar → Settings → **Details** → **Event title in connected calendars**.
Empty (the default) gives "Calendar name: contact's name", as before.

- Fields: `{{contact.name}}`, `{{contact.first_name}}`, `{{contact.last_name}}`, `{{contact.email}}`,
  `{{contact.phone}}` and `{{calendar.name}}`; the buttons under the box add them. Up to 200 characters.
- A field with no value is left out, along with a separator it leaves at either end ("Call - {{contact.phone}}" →
  "Call"); a title that ends up empty uses the default. Other `{{…}}` are left out.
- It's set when the event or Zoom meeting is made. Changing it doesn't rename events already made; a booking moved to
  another person gets a new event with the current title.
- MCP: `create_calendar` / `update_calendar` `event_title` (`null` = the default); `get_calendar` returns it.

**Database:** `calendars.event_title` (null or 1 to 200 characters, `calendars_event_title_check`);
`app.get_appointment_for_sync` returns it with the contact's first and last name (migration
`1404_calendar_event_title_fns`). Code: `packages/core/src/calendar-event-title.ts`. Tests:
`packages/core/test/calendar-event-title.test.ts`, `calendar-sync.test.ts`.

## Calendar invites

With the host's Google or Outlook calendar connected, the person who books is a guest of the booking's event, so Google
or Outlook emails them a normal invite with the time and the meeting link. Calendar → Settings → **Details** → **Send
calendar invite to the person who booked** (`calendars.invite_booker`, on by default, existing calendars too).

- The invite goes to the email typed when booking (`appointments.booker_email`), else the contact's. No valid email, or
  an address the provider refuses: the host's event is still made, without a guest.
- Moving the booking updates the invite; cancelling or deleting it cancels the invite. A new host (round robin): the old
  event is cancelled and the person is invited on the new host's event. One event per booking: pushes of the same booking
  wait for each other (`pushAppointment` in `calendar-sync.ts`, an advisory lock).
- Google calls carry `sendUpdates=all`; Graph emails attendees by itself. Guests can't add or see other guests. Moves send
  only the times, never the guest list, so answers (and the notetaker's account) stay.
- The guest sees the event's title, location and description, so notes the team typed when booking for a contact are left
  out. When the typed email isn't the contact's, only what the visitor typed is shown, nothing of the contact's.
- It applies to events made from then on. Nothing is emailed about bookings already over.

### Extra invitees

**Extra invitees** (`calendars.extra_invitees`, up to 20 emails, e.g. the business owner) get every booking on their own
calendar. They're guests of a second event in the host's calendar, marked free (`transparency: transparent` / `showAs:
free`; `appointments.copy_event_id`), so neither Google, Outlook nor the CRM's own free / busy checks count it: a team
member who is an extra invitee keeps their booking slots. It moves, changes host and is cancelled with the booking. The
host and the person who booked are left out of it. The list is the calendar's when the copy is made.

MCP: `create_calendar` / `update_calendar` `invite_booker`, `extra_invitees`; `get_calendar` returns both.
**Code:** migration `1544_booking_invites`; tests in `packages/core/test/booking-invites.test.ts`, e2e
`81-google-calendar.spec.ts`.

## Gaps before and after

A calendar keeps time free around each appointment (GoHighLevel's pre- and post-buffer): calendar → Settings →
**Booking rules** → **Gap before each appointment** and **Gap after each appointment**, 0 to 240 minutes each.

- A time is offered only when the gap before its start and the gap after its end are free too: no booking, blocked
  time or connected-calendar busy time there. With 15 minutes before and 30 after, a 10:00–10:30 call needs 9:45 to
  11:00 free. The same rule holds for team members on round robin and collective calendars.
- The database checks it again when a visitor books or moves a booking (`app.book_appointment`,
  `app.reschedule_appointment_public`, `app.pick_calendar_member`, `app.collective_busy`). The team can still book over
  it from the calendar.
- Before the two were split there was one "Gap between appointments", kept on both sides. It is now the gap after, and
  a calendar with no gap before set uses the same for both, so it works exactly as it did. Saving the settings stores
  the gap before as shown.
- MCP: `create_calendar` / `update_calendar` `buffer_minutes` (after) and `buffer_before_minutes` (before; `null` =
  the same as after); `get_calendar` returns both.

**Database:** `calendars.buffer_minutes` (after, 0 to 240) and `calendars.buffer_before_minutes` (null or 0 to 240,
`calendars_buffer_before_check`). `app.get_public_calendar` returns the gap before in use (`buffer_before_minutes`).
Slots: `availableSlots` in `packages/core/src/availability.ts`. Tests: `packages/core/test/calendar-buffers.test.ts`.

## Look busy

A calendar can hide a share of its open times so it looks in demand (GoHighLevel's "Look busy"): calendar → Settings →
**Booking rules** → **Look busy**, from 0 (off, the default) to 50 %.

- Each day the booking page hides that share of the day's open times (in the calendar's time zone, rounded down) and
  always leaves at least one. With 10 open times and 30 %, 7 are shown.
- The hidden times depend only on the calendar and the time, so a visitor sees the same times on every visit, and so
  do funnel pop-ups and MCP `get_free_slots`, which use the same slots (`bookingPageSlots` → `lookBusy` in
  `packages/core/src/availability.ts`).
- It's display only: a hidden time is still free and can be booked (by the team, or by a booking already on its way).
- Group calendars (more than one person per time) never hide times; the setting is hidden for them.
- MCP: `create_calendar` / `update_calendar` `look_busy_percent`.

**Database:** `calendars.look_busy_percent` (0 to 50, default 0). `app.get_public_calendar` returns it (0 for group
calendars). Tests: `packages/core/test/calendar-look-busy.test.ts`, `apps/e2e/tests/238-look-busy.spec.ts`.

## Lengths to choose from

A calendar can let the visitor pick how long, for example a 30 or 60 minute consultation. Its **Appointment length**
is the one chosen first; **Other lengths visitors can pick** (Booking rules) adds up to 4 more, in minutes (5 to 480),
typed as "60, 90". The MCP connector sets them with `duration_options` on `create_calendar` / `update_calendar`
(`[]` or `null` turns it off), and `list_calendars` returns them as `durationOptions`.

- **The booking page.** It asks "How long?" above the dates; picking a length shows the times that length fits (its
  start times, gaps and opening hours are the calendar's own) and books that length. The same goes for the embed,
  Booking sections in pages and funnels, and `booking.js` forms with a `duration_minutes` field
  (docs/CUSTOM-PAGES.md "Booking from your own design"). `GET /api/book/<calendar>/slots?duration=<minutes>` and MCP
  `get_free_slots` / `get_calendar_slots` with `duration_minutes` list the times for one length; `lengths` lists them.
- **How it's enforced.** The visitor's length travels with the booking (`durationMinutes` in the contact details), and
  the database works out the end with `app.booking_duration` (migration 1001), which refuses any length the calendar
  doesn't offer. `book_appointment`, `book_team_appointment` and `book_collective_appointment` all use it.
- **After booking.** The booking keeps its own length: the visitor's manage link and the team's moves keep it, its
  messages and calendar event show it, and the times around it are busy for its whole length.
- **Limits.** Not for group calendars (more than 1 person per time): saving other lengths on one is refused, and
  turning a calendar into a group one clears them. A paid calendar charges its product's price whatever the length,
  so use a separate calendar for a different price.
- **The team picks any length.** **Book appointment** for a contact has a **Length (min)** box (5 to 480), filled
  with the calendar's length; MCP `book_appointment_for_contact` takes `duration_minutes`. It need not be one of the
  visitor's lengths, and the times it takes are checked for clashes. Group calendars keep their own length.

## Booking questions

Extra questions on the booking form, after name, email and phone (calendar → Settings →
**Booking questions**). Up to 10, each a short answer, long answer or "pick from a list", and
required or optional. Reorder them with the arrows.

- The answers are kept on the appointment with the question's wording at the time
  (`appointments.answers`, `[{id, label, value}]`), so changing or removing a question later doesn't
  change old bookings. They show under "Answers" in the appointments lists (calendar page, Calendars
  and the contact page) and are added to the "Booked …" contact note, above the visitor's notes.
- Checked on the server (`checkBookingAnswers` in `packages/core/src/calendars.ts`): required
  questions must be answered, list answers must be one of the choices, short answers up to 500
  characters and long ones up to 2,000. The database functions also refuse more than 10 answers.
- Paid calendars keep the answers through the payment hold.
- MCP connector: `list_calendars` shows each calendar's questions, `set_calendar_booking_questions`
  replaces them, and `book_appointment` takes `answers` by question id.
- Database: `calendars.booking_questions`, returned to visitors by `app.get_public_calendar`; the
  answers reach `app.book_appointment` / `app.book_team_appointment` in `p_contact -> 'answers'`.

## Date-specific hours

Different hours on particular dates, like a late evening before a holiday or a half day
(calendar → Settings → **Date-specific hours**). Pick a date and "Add date"; it starts from that
weekday's usual hours, which you then change. Untick **Open** to close the whole day.

- On that date the hours replace the weekly hours. Other dates are unchanged.
- **Days off** still win: a date that is a day off is closed even if it has hours here.
- Team (round-robin) calendars: every member gets the date's hours on that date, instead of their
  own weekly hours. Their bookings elsewhere still make them busy.
- Times are in the calendar's time zone, like the weekly hours. Up to 4 time ranges a date and 200
  dates. Dates more than two days in the past are dropped when the calendar is saved.
- The booking page, the visitor's reschedule link and server-side booking checks all use the same
  rule (`availableSlots` in `packages/core/src/availability.ts`).
- MCP connector: `set_calendar_date_hours` sets one date's hours (`[]` closes the day, `null` goes
  back to the weekly hours).
- Database: `calendars.date_hours` (jsonb, `{"2026-12-24": [{"start": "10:00", "end": "13:00"}]}`),
  returned to visitors by `app.get_public_calendar`.

## Booking page

The public booking page (`/book/<calendar id>`, its `?embed=1` frame, and the booking section of a funnel page) is one
widget (`components/booking/booking-widget.tsx`) laid out with container queries, so it fits whatever it is put in:

- **Computer:** the meeting's details on the left (the business's logo on the standalone page, or its name when there's
  no logo; the host's photo and name; the meeting's name, length, price, group size, place, the visitor's time zone and
  the description), the month calendar in the middle and the chosen day's times on the right. With less room the times
  go under the month. The standalone page's card sits in the middle of the screen.
- **Host:** Calendar → Settings → Details → **Host on the booking page**: a name and a photo (an https link or one from
  the Library), shown as "Your host" (`calendars.host_name`, `host_photo_url`, https only, migrations 0916/0917;
  `host_name` / `host_photo_url` on the MCP calendar tools).
- **Time zone:** detected from the visitor's browser and shown with its GMT offset; clicking it opens a searchable list
  (city, region or "GMT+5:30"). The month, times and confirmation follow the chosen zone.
- **Phone:** one column, days as 40–44 px circles and times as 44 px buttons; picking a day brings its times into view,
  and the Confirm button stays at the bottom of the screen while the questions scroll.
- **Steps:** Date & time › Your details › Confirmed (on a funnel page, the funnel's next step instead: "Booking
  calendar in a funnel" below), shown above the widget. The month starts on Monday; only days with
  open times can be picked (each named like "Fri, 12 Dec" for screen readers), and times are in the visitor's own time
  zone (days are grouped by the visitor's date).
- **Confirmed:** "You're booked!" with the date, time range and place, the Meet or Zoom button, Add to calendar
  (Google, Outlook and an `.ics` file for Apple Calendar and others, with the meeting link; the file names no product,
  `PRODID:-//Calendar//Booking//EN`, for white-label pages) and the reschedule / cancel link.
- **Look:** in a funnel it takes the page's theme (docs/FUNNELS.md "Funnel theme": the brand colour, button gradient,
  text and corners, the card's surface, lines, muted text, dark inputs on dark pages). The standalone page is a clean
  white card in the business's brand colour. Moving a booking (the visitor's manage link) shows only the month and times.

## Fill in the visitor's details

A booking link can fill in the booking form, so someone who already gave their details (on an opt-in page, in a
message) doesn't type them again. Add them to the link's query:

- `name` (or `full_name`, or `first_name` and `last_name`), `email` and `phone`;
- booking questions by their input name (the label in snake_case, as in "Booking from your own design") or id. A
  choice question takes only one of its options.

For example `/book/<calendar>?name=Asha%20Rao&email=asha@example.com&phone=%2B919876543210`. It works on the booking page,
the embed (put the query on the iframe's `src`) and Booking sections in funnel pages (the page's own query). The form is
only filled in: the visitor can change anything, and what is booked is what they send. Values that don't look right (a
bad email, letters in a phone number, an option that isn't offered, a merge tag left unfilled like
`{{contact.email}}`) are left out. It's read in the browser (`bookingPrefill` in `packages/core/src/booking-prefill.ts`),
so the page stays the same for everyone and can be cached, and the details never reach the server until the visitor
books. Moving a booking on the manage link fills in nothing.

In Conversations, the **Links** menu's booking calendars already carry the contact's name, email and phone (not for a
WhatsApp group, and no name when the contact has none). In emails and automations, add them with merge fields, for
example `?email={{contact.email}}`.

## Booking menus

One link that lists several of a client account's calendars, for example every service a clinic offers (GoHighLevel's
calendar groups / service menu). Calendars → **Calendars** tab → **Booking menus** → **New booking menu**: a name, an
optional description, the calendars to show (up to 20) and their order, and **Live** (off: the link stops working).
Each menu has a link to copy (with a QR code) and **Open**.

- **The page** (`/book/menu/<id>`, `?embed=1` for an iframe): the business's logo (else its name), the menu's name and
  description, and a card per calendar with its name, length ("30 min", or "30 min or 1 hour" with lengths to choose
  from), price for paid calendars, group size, host and description. A card opens that calendar's own booking page
  (`/book/<id>`, keeping `?embed=1`), so booking, payment, questions and messages work exactly as on the calendar's own
  link. Same brand colour and white card style as the booking page.
- **What shows:** only the menu's own account's calendars that are open. A paused calendar stays in the menu and comes
  back when it's open again; a deleted one simply drops out. With nothing to show, the page says so.
- **Who:** everyone with Calendars sees the menus and their links; those who manage the account (like calendar
  settings) create, change and delete them.
- **Database:** `booking_menus` (`calendar_ids uuid[]` in the order shown, at most 20; `status` active / inactive),
  tenant columns with the composite key to `sub_accounts`, RLS (`has_module(…, 'calendars')` to read;
  `can_manage_sub_account` and Calendars to write), `audit` and `set_updated_at` triggers (migrations 1005 / 1006).
  Visitors read it only through `app.get_public_booking_menu(menu_id)` (SECURITY DEFINER, granted to `anon`): an active
  menu of a live account, with its active calendars that belong to the same account, in order, and nothing else about
  them. Prices come from the same server-side `bookingPrice` as the booking page. Code:
  `packages/core/src/booking-menus.ts`, `apps/web/src/app/book/menu/[menuId]/page.tsx`, the Calendars tab's
  `booking-menus.tsx`. MCP: `list_booking_menus`, `save_booking_menu`, `delete_booking_menu`. Tests:
  `packages/core/test/booking-menus.test.ts`, "booking menus" in `packages/db/test/rls.test.ts`.

## Blocking off time

Time when nobody should be booked: a team member's day off, lunch or a training, or a whole calendar paused for an
afternoon (GoHighLevel's "Block off time"). Calendars → **Calendar** tab → **Block off time**: what to block (a team
member, on every calendar of this account they host or are on, or one calendar), an optional title (only the team sees
it), the date and From / Until, or **All day** with a first and last day. Times are in the account's time zone; one
block covers at most 31 days.

- **Booking pages** leave blocked time out exactly like busy times in a connected Google or Outlook calendar: a
  calendar's own blocks and its one-person host's make the whole calendar busy; on round robin and collective calendars
  a team member's blocks take only that person out (round robin offers the time with someone else; collective needs
  everyone). The same goes for funnel pop-ups, the visitor's manage page and MCP `get_free_slots` / `book_appointment`,
  which use the same busy times. The team can still book over blocked time.
- **Calendar view:** blocks show as hatched strips in the day and week views and as "Title · Name" chips in the month
  view, following the calendar and person filters. Clicking one shows what is blocked and when, with **Remove**.
- **Who:** everyone with Calendars sees blocked time; anyone with Calendars blocks and removes their own time; those who
  manage the account (like calendar settings) block any calendar or anyone's time and remove any block.
- **Database:** `calendar_blocks` (`calendar_id` or `user_id`, exactly one; `title` up to 120; `starts_at` /
  `ends_at`, at most 31 days apart), tenant columns with the composite keys to `sub_accounts` and to the calendar in the
  same account, RLS (`has_module(…, 'calendars')` to read; to write, Calendars and either `can_manage_sub_account` or
  `user_id = auth.uid()`), `audit` and `set_updated_at` triggers (migrations 1102 / 1103). Booking pages read them on
  the server through `app.calendar_time_blocks(calendar_id, from, to)` (SECURITY DEFINER, `app_service` only): the
  calendar's own blocks and its host's (single calendars), and each member's by `calendar_members.id` (team calendars),
  only from the calendar's own account. Code: `packages/core/src/calendar-blocks.ts` (`timeBlocks` is merged into
  `externalBusy` / `memberExternalBusy` in `calendar-sync.ts`), the Calendar tab's `block-time.tsx`. MCP:
  `list_blocked_times`, `block_off_time`, `delete_blocked_time`. Tests: `packages/core/test/calendar-blocks.test.ts`,
  "blocked time" in `packages/db/test/rls.test.ts`, `apps/e2e/tests/236-block-off-time.spec.ts`.

## Booking page brand

The booking page header shows the client account's logo (`tax_profiles.logo_url`, the Settings → Logo used on emails;
only an `https://` address; the logo already carries the name, so the name isn't repeated beside it, it's the image's
alt text). Without a logo it shows the business name (wrapping, never cut off) and the name's first letter on a tile in the
brand kit's first colour (`brand_kits.colors[1]`, only a `#rrggbb` value), falling back to the agency's colour.
`app.get_public_calendar` returns both in `branding` (`logoUrl`, `primaryColor`) instead of the agency's own logo
(migration 0896).

## After booking

Calendar → Settings has two optional settings for what a visitor sees once booked:

- **Message after booking** (`confirmation_message`): shown under "You're booked!" with the time, the
  Meet or Zoom link, Add to calendar (Google, Outlook, Apple .ics) and the reschedule / cancel link.
- **Page after booking** (`redirect_url`): a full https:// link, e.g. a funnel's thank-you page. Free
  bookings go straight there instead of the confirmation (the Meta Schedule event still fires first).
  When the booking widget is embedded on another site, the whole window goes there if the site
  allows it, otherwise the frame does. Moving a booking through the manage link never redirects.
- Paid bookings ignore it: the visitor pays in the gateway's window on the booking page, then goes to the product's own page
  after paying (Payments → product → redirect), or the booking's manage page.
- MCP connector: `redirect_url` on `create_calendar` / `update_calendar` (`null` turns it off).
- Database: `calendars.redirect_url`, https only and up to 500 characters
  (`calendars_redirect_url_https`), returned to visitors by `app.get_public_calendar` (migration 0306).

### Booking calendar in a funnel

On a funnel page (a step's page with a Booking calendar section), a free booking goes on to **the funnel's next step**
instead of showing Confirmed: the first step after the booking page, in the funnel's order, that can take a visitor (a
published page, or a checkout or link step with a link), the same rule the funnel's forms use (docs/FUNNELS.md). The
templates' "Not a fit" page is skipped, so a call-booking funnel's booking page goes to its confirmation page. The Meta
Schedule event fires first, as with the page after booking. Nothing to set up, in the app or for funnels built by the AI
connector: reorder or add steps and the booking follows; publish the thank-you page and it's used.

- The funnel's next step wins over the calendar's own **Page after booking** on funnel pages. The same calendar's own
  booking link (`/book/<id>`, its embed) is unchanged: the page after booking if set, otherwise Confirmed.
- No next step (the booking page is the last step, or the pages after it aren't published): Confirmed, as before.
- On the client's own domain the visitor stays on it (`/<slug>`, `/pay/…`; `linkOnClientDomain`).
- **The next page is on the funnel's domain** once the account has a verified domain its pages are live on (any funnel,
  not only Paid VSL): `https://<domain>/<slug>`, also when the booking page itself was opened on the app's address.
  Without one: the app's `/p/<account>/<slug>`. `app.published_page_values` gives each later page step its live domain
  (`app.page_live_host`, migration 1438), and `firstNextStepLink` builds the link (`PublishedPage.afterBooking`, with
  `afterBookingPage` when it's one of the account's own pages). The contact link (`asr_c`) and the visitor's campaign go
  with them: booking.js's `<meta name="asr-next-step" data-asr-own>` adds `asr_c` on the account's other address too,
  `/api/book` checks the account's domains with `isAccountPage`, and a details form on the booking page still stays put
  when it points at the next step on either address (`formSkipsBooking`).
- Paid bookings open the payment window on the page (docs/PAYMENTS.md "Checkout pop-ups"), then go **to the funnel's next step once paid** (with `?asr_ty=` for the Purchase
  event). The booking API keeps the next step on the booking (`appointments.after_url`: a link on the site they booked
  on or on one of the account's active site domains, `paidBookingNextUrl`; checked again by
  `app.appointment_set_after_url`, migrations 0917 and 1438), and `/pay/return` reads it with `app.appointment_after`
  (both `app_service`) and adds the contact link and campaign there (`nextStepUrl`). Without one: the booking's manage
  page, as before.
  Moving a booking (the manage link) never redirects.
- **The booked time on the next page:** the link gets `?asr_booked=<start>-<end>` (Unix seconds) and `asr_bkn=<meeting
  name>` (`withBookedTime`, `packages/core/src/booked-time.ts`), free or paid, and also for the calendar's own **Page
  after booking**. Every published section page shows it at the top (`BookedTimeCard`, read in the browser so cached
  pages show it too): "Your booking", the meeting name, the date and time in the visitor's time zone, and Add to
  calendar (Google, Outlook, Apple .ics). Only the times are read from the link; the name is plain text, up to 100
  characters. The confirmation email or WhatsApp still has the reschedule / cancel link.
- How: `getPublishedPage` asks `app.published_page_values` (anon) for the steps after the page's step (published pages'
  addresses and checkout / link steps' links, migration 0899) only when the page has a booking section, works out the
  link with `firstNextStep` (`packages/core/src/funnel-next-step.ts`) and returns it as `afterBooking`; the page's
  calendars carry it as `nextStepUrl`. Step and page changes mark the account's edge cache, so cached pages follow.
- **A custom page with the booking page in a frame** (`<iframe src=".../book/<id>?embed=1">`, e.g. built by the AI
  connector) counts as a booking page too (`HTML_BOOKING_FRAME`, `packages/core/src/page-calendar.ts`): the page gets
  `<meta name="asr-next-step">` and booking.js. Before booking, the frame asks the page for its tracking (the page's
  visit, ad click and Meta cookies count, not the frame's); once booked it hands over (`asr:book:done` message, only
  from a frame of the page that shows a booking page, from that frame's own origin, or none on the app's own address,
  where an HTML page is sandboxed and the frame in it too): the page sends the Pixel's Schedule event with the
  booking's event id (the Conversions API sends the same one) and goes to the next step with the booked time. A page that doesn't answer (another site) is asked nothing more; the frame then goes to the
  calendar's page after booking or shows Confirmed, as before.
- **Forms on a booking step only save the details.** A form on a page with a calendar on it (a Booking section, a
  booking form or the booking page in a frame; not a "Book a call" pop-up) doesn't go to the funnel's next step, or it
  would skip the booking (live test, 15 Dec: no appointment, no Schedule event). The funnel leaves its redirect empty
  (`syncFormRedirects`, and a form made for the page with "next step" shows its message, with a note), and if a
  redirect still points where the calendar goes, `submitForm` drops it when the form was sent from that page (forms.js
  and the form page alike; `formSkipsBooking`, `packages/core/src/booking-step.ts`: the page found by its address,
  `/p/` or `/site/` on the app or the client's domain, through the anon functions). The form then shows its thank-you message (`data-asr-success`), and the
  calendar takes the visitor on once they've booked.

## Only for people who passed the AI check

When a form with the **AI answer check** on (docs/FORMS.md) leads to a calendar, the calendar opens only for people who
passed. It "leads to" it when the form's redirect (or a survey outcome's) is the calendar's booking page, a booking menu
with it, or a page of the account with it on; or when the form and the calendar are on the same published page.

- **The pass** is the signed contact link the form adds to the next page's address (`asr_c`, 30 days). It only says who
  the person is: each time, the server asks the database whether their latest response to one of those forms passed
  (`bookingGate`, `app.form_ai_passed`). So someone turned down later is stopped even with an old link, and
  **Approve anyway** opens it at once.
- Without one the booking page says "Please fill in our application form first". `GET .../slots` and
  `POST /api/book/<calendar>` refuse too (403), so skipping the page doesn't help.
- People whose check was skipped, or who filled in the form before it was turned on, can book.
- Not held back: bookings made by the team or through MCP, and the manage link (move, cancel) of a booking.
- **A plain booking link in an email or ad stops working for such a calendar.** Send people to the form, or use a second
  calendar that no checked form leads to.

## Paid bookings

A calendar can charge for bookings (calendar → Settings → **Payment**). Pick an active one-time
product from Payments; "Free: no payment" turns it off.

**What the visitor sees**
- The booking page shows the price, and the button reads "Continue to payment · ₹999".
- After they pick a time and fill in their details, they go to the client's own Razorpay or Stripe
  checkout page for that product (the same checkout as Payments, so coupons, GST invoices and the
  Meta Purchase event work as usual).
- When they've paid, the thank-you redirect (`/pay/return`) opens the booking's manage page
  (time, Meet or Zoom link, reschedule and cancel).
- An email address is needed, because the checkout needs one.

**The hold**
- The time is held for 30 minutes as an appointment with status `pending_payment` ("Awaiting payment"
  in the appointments list). Nobody else can book it in that time, and round-robin counts the member
  as busy.
- The tick releases holds older than 30 minutes (`app.release_booking_holds()`, status `cancelled` and
  a contact note). Booking that calendar also releases its old holds first.
- If the checkout can't be started, the hold is released straight away and the visitor sees the error.

**When the payment comes in** (verified webhook or provider check marks the order paid)
- The `confirm_booking` trigger on `orders` sets the appointment to `booked`, adds a contact note and
  starts "Appointment booked" automations.
- From then on it's an ordinary booking: the confirmation and reminders go out from the tick (they
  only go to `booked` appointments), and the after-payment step adds the Google / Outlook event and
  the Meet or Zoom link (`syncPaidBooking`).
- If they pay after the hold ran out and someone else has taken the time since, the booking stays
  cancelled and a contact note asks the team to refund or book another time.

**What the team can do**
- An "Awaiting payment" appointment can be cancelled, or confirmed by hand ("Confirm booking (paid
  another way)").
- Paid calendars can't be booked through the MCP connector's `book_appointment` (it would skip the
  payment). Send the booking page link instead.

**When payment isn't working** (product archived, changed to a subscription, or no payment
account connected), bookings on that calendar are refused ("Online payment for this calendar isn't
working right now. Please contact us directly.") rather than booked for free.

**Database**
- `calendars.product_id` and `appointments.order_id`, both `ON DELETE SET NULL`.
- A second exclusion constraint (`appointments_no_overlap_held`) covers `booked` and `pending_payment`
  together. The original one stays as it was.
- `calendar_busy`, `calendar_team_busy` and `pick_calendar_member` treat holds as busy.
- Service-only functions (role `app_service`): `calendar_booking_price`, `link_booking_order`,
  `cancel_booking_hold`, `order_booking` and `release_booking_holds`.

## Assigning the lead (round robin)

On a round robin calendar the booked team member gets the lead, not just the appointment
(calendar → Settings → **Who takes these bookings** → **Assign the lead to the booked team member**).
Without this, a rep whose data scope is "assigned" would see the appointment but not the contact
in Contacts, its deal in Opportunities, or its conversations.

**The setting**

| Option | What happens |
|---|---|
| Only if the contact has no owner yet (default) | The member becomes the contact's owner when it has none, and the owner of its open deals that have none. An existing owner stays. |
| Always | The member becomes the contact's owner and the owner of its open deals, replacing anyone who owned them. |
| Off | Only the appointment is theirs (`appointments.assigned_user_id`), as before. |

When it's not Off, the member is always added to the contact's people (`contact_assignees`, role
`round_robin`). So even when someone else keeps ownership, the member can see the lead, its deals
and its conversations.

**Deal to assign** chooses which deals:
- A pipeline: the contact's open deal on that pipeline. Deals on other pipelines are left alone.
- "Open deals on any pipeline": all of the contact's open deals.

**When it happens** (`appointment_assign_lead` trigger on `appointments`, calling
`app.assign_booking_lead`)
- A booking page booking, as soon as it's booked.
- A paid booking, only once its payment confirms (`pending_payment` → `booked`), not while the
  time is held.
- A move that goes to another member: the visitor's reschedule link, or the team changing who has it.
  - The new member takes over from the old one, even with "only if no owner yet", when the old one
    owned the contact or deal.
  - The old member loses the `round_robin` place this gave them. A place someone was given by hand
    stays.
- A booking the team adds on a round robin calendar is treated the same way.
- Cancelling a booking doesn't take the lead back.

**A deal added after the booking** gets the member too (`opportunity_booking_owner` trigger on
`opportunities`). For example, an "Appointment booked" automation that runs "Create deal".
- It applies to a new open deal with no owner, for a contact with a booked round robin appointment
  made or moved in the last day.
- That calendar must assign leads, and the deal must be on its pipeline (any pipeline when none is
  chosen).

**Timeline**

A contact note records what changed, for example:
- "Round robin: Asha Rao is now the contact's owner and the owner of 1 open deal (booked on "Free
  consultation")."
- "Round robin: Asha Rao is now assigned to this contact (booked on "Free consultation"). The owner
  stays Ravi Kumar."

Changes to the contact and deal also show in the audit log, as any edit does.

**Database**
- Calendar columns:
  - `calendars.assign_lead` (`always` | `if_unowned` | `off`, default `if_unowned`).
  - `calendars.lead_pipeline_id`: foreign key to one of the account's own pipelines, cleared when the
    pipeline is deleted.
- The trigger functions run as the database, never for signed-in users. A problem in them never
  stops a booking.
- Tests:
  - `packages/core/test/round-robin-leads.test.ts`.
  - "round robin lead assignment" in `packages/db/test/rls.test.ts`, which checks that a rep with
    scope "assigned" sees the contact, deal and conversation.

## Visitors pick who they meet

A round robin calendar can let visitors choose the team member (calendar → Settings → **Who takes these
bookings** → **Visitors pick who they meet**). It's off by default.

- The booking page asks **Who would you like to meet?** with **Anyone available** (the usual round robin) and each
  team member by name. Picking someone shows only their open times.
- Only names are shown: a member with no name shows as "Team member". Emails never leave the server.
- The booking goes to the chosen person if they are still free at that time; otherwise the visitor is asked to pick
  another time ("… isn't free at that time any more").
- Lead assignment, reminders and the visitor's reschedule link work as for any round robin booking. A reschedule
  keeps the usual round robin choice and doesn't ask again.
- Collective and single calendars ignore the setting (saving them turns it off).
- MCP: `create_calendar` / `update_calendar` `team.visitors_pick_host`; `get_free_slots` returns `team` and takes
  `team_member_id`, which `book_appointment` takes too.

**Database**
- `calendars.visitor_picks_host` (boolean, default false).
- `app.get_public_calendar` adds each member's `name` (from `profiles.full_name`) only when it's on. Tests:
  `packages/core/test/calendar-host-pick.test.ts`.

## Who can host

The calendar view's and appointment list's person menus, "Book appointment", "Block off time" and a calendar's host and
team pickers list the client account's own team (`sub_account_members`), not the agency's. Someone from outside it is
listed only when they are already on one of the account's calendars (its host, or on its team) or appointments, so
nothing loses its host. To let another person from the agency host, add them under the account's Team first.

- `listHostCandidates` (`packages/core/src/calendars.ts`) is that list; `saveCalendarTeam`, `addCalendarBlock` and MCP
  `create_calendar` / `update_calendar` / `block_off_time` refuse anyone else. Whoever creates a calendar is its first
  host, so an agency admin who does stays listed until the host is changed.
- The person menus start on **Everyone**. A `user=` in the address for someone not in the menu is ignored
  (`withKnownPerson`).
- Conversations, note mentions, form notifications and WhatsApp numbers still offer the agency's team too
  (`listAccountTeam`).
- Tests: `packages/core/test/calendar-host-candidates.test.ts`, `apps/web/test/calendar-views.test.ts`.

## Collective calendars

A meeting with the whole team, for example a treatment-planning call with the doctor and the
coordinator (calendar → Settings → **Who takes these bookings** → **Collective**). It needs at least
two team members.

**Which times are offered**
- A time is offered only when every member is free and within their own hours (each member's own
  hours, or the calendar's).
- The calendar's own bookings and connected calendar block it, as on a one-person calendar.
- Each member's other bookings block it: their round robin bookings, bookings on other collective
  calendars they're on, and their own connected Google or Outlook calendar (My profile → Calendar).
- A collective booking makes every member busy on their other team calendars too, so a round robin
  calendar won't give one of them another booking at that time.

**Bookings**
- Who attends is the calendar's team: `appointments.assigned_user_id` stays empty, and there's no
  lead assignment (that's for round robin).
- Visitors' reschedule links offer only times the whole team is free.
- The database checks it again under the calendar's lock and the members' locks, so two pages open at
  once can't both book a member (`app.book_collective_appointment`, `app.collective_busy`;
  `app.reschedule_appointment_public` answers `taken`).

**Limits for now**
- A booking the team adds by hand ("Booking for a contact") isn't checked against members' other
  bookings. It's the team's choice, as with times outside the hours.
- The event goes to the calendar's own connected calendar (older connections only; new ones are made under My profile →
  Calendar), or its host's (the calendar's owner).
  Members aren't sent invitations, and reminders name the calendar's owner as the host.

**Database**
- `calendars.kind` takes `collective` (migration `0301_collective_calendars.sql`).
- `app.host_busy(user, from, to, except)` is whether a person has a booking then: one assigned to them
  or one on a collective calendar they're on. Round robin's `pick_calendar_member` and
  `calendar_team_busy` use it too.
- Tests: `packages/core/test/collective-calendars.test.ts`.

## Auto-record meetings

A switch in the calendar's settings (`auto_record_meetings`): the notetaker joins and records every booking with a Google Meet
link, and the recording follows the booking when it moves or is canceled. It shows on the contact under Call Recordings.
Off by default, and it counts only while the account has the notetaker (docs/NOTETAKER.md "Who may use it"); the switch is locked otherwise.
The notetaker's Google account is added to these bookings' Google Calendar events as a guest, without emails (docs/NOTETAKER.md "As a guest of the event").

## Booking messages

`runAppointmentReminders` (`packages/core/src/calendar-reminders.ts`) sends a calendar's booking messages by email and
WhatsApp, as the calendar's **Booking messages** card sets them: from the jobs tick for every booking, and for one
booking right after the visitor books (`/api/book`), moves or cancels it through the manage link (`after()`, via
`sendBookingMessagesNow` in `apps/web/src/lib/booking-messages.ts`), so a quick book / move / cancel still gets each email.
`app.appointment_messages_due` lists what's due (migration 0976):

- `confirmation` for a new booking, or `rescheduled` once it was moved (any move clears `reminders_sent`): one of the
  two per booking or move, within a day. "Rescheduled" uses the calendar's confirmation subject and text when they were
  changed, else "Rescheduled: … / Your booking has moved."
- `cancelled` (email only) within an hour of a cancellation by anyone, still in the future, and only for a booking that
  had its confirmation, so unpaid holds that are given back are never told. No manage link, and no cancel reason.
- `r:<minutes>` reminders, as before.

Each message is claimed first (`app.appointment_claim_message`, true only for the caller that marked it), so a crash
never sends twice and the tick and the visitor's request never both send it.

