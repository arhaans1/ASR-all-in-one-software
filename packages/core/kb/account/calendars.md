---
title: Calendars
summary: Let people book time with you on a booking page, run one-person, round robin and collective team calendars, send reminders, sync with Google or Outlook, add Meet or Zoom links, take paid bookings and manage every appointment.
area: calendars
position: 120
---

Calendars let people book time with you. Each calendar has its own booking page, hours, rules and messages. Every booking creates or updates the contact automatically, and your team sees all appointments in one place. Open **Calendars** in the left menu.

The Calendars page has three tabs:

- **Calendar view**: a month, week or day grid of every appointment (the default once you have a calendar). In the week or day view, drag a booking to another time to move it (in the month view, to another day); confirm with **Move** and the visitor gets the rescheduled message.
- **Appointment list**: a table of appointments you can filter, sort and export.
- **Calendars**: one card per calendar, with its **Booking page**, **Appointments** and **Settings** links, its length, how many bookings are coming up and whether it is **Open** or **Paused**.

## Who can use it

- The account's plan must include the **Calendars** module, and you need access to it (permission "Open calendars").
- To book or move appointments for contacts you need **Book and move appointments**.
- Creating calendars and changing their settings is for admins: the account's owner and admins, and your agency's team. Others see the calendar cards and appointments but not the **Settings** link.
- People whose data access is limited to "assigned" records only see (and move) their own bookings and bookings of contacts they can see.
- All times on these pages are in the client account's time zone (set in account settings), not your device's.

## Create a calendar

1. Open **Calendars** and click **New calendar**.
2. Type a **Name**, for example "Free consultation".
3. Click **Create calendar**.

A new calendar starts open Monday to Friday 10:00 to 18:00 and Saturday 10:00 to 14:00, with 30-minute slots. Change anything on its settings page, then click **Save changes** at the top. Until you save, the **Share** card reminds you: "Save first so visitors see your changes."

## Calendar settings

Open a calendar's **Settings**. The top bar has the calendar name (click to rename), **Pause bookings** / **Resume bookings**, **Delete** and **Save changes**.

### Weekly hours

Set the open times for each day. A day can have up to 4 time ranges (for example 10:00 to 13:00 and 15:00 to 19:00). A day with no range shows "Closed". Times are in the calendar's time zone; visitors see them in their own time zone.

### Date-specific hours

For one-off changes like a late evening before a holiday or a half day:

1. Under **Date-specific hours**, pick a date and click **Add date**. It starts with that weekday's usual hours.
2. Change the times, add or remove ranges, or remove all ranges to close the day.

On that date these hours replace the weekly hours. Up to 4 ranges per date and 200 dates. Dates more than two days in the past are dropped when you save. For a full day off, use **Days off** instead (a day off always wins).

### Booking rules

| Setting | What it does | Limits |
|---|---|---|
| **Appointment length** | How long each booking is | 5 to 480 minutes |
| **Start times every** | How often a start time is offered (for example every 15 minutes) | 5 to 480 minutes |
| **Gap before each appointment** | Time kept free before each booking, for example to prepare. Times are only offered when this gap is free too | 0 to 240 minutes |
| **Gap after each appointment** | Time kept free after each booking, for example to write notes | 0 to 240 minutes |
| **Minimum notice** | How soon before a time someone can book it | 0 to 43,200 minutes (30 days) |
| **Bookable up to** | How far ahead people can book | 1 to 365 days ahead |
| **People per time** | 1 = one booking per time. More than 1 makes a group or class | 1 to 500 |
| **Other lengths visitors can pick** | Lets the visitor choose how long, for example 30 or 60 minutes. Type the other lengths in minutes, like "60, 90"; the appointment length is chosen first. Not for group calendars | Up to 4 lengths, 5 to 480 minutes |
| **Most bookings a day** | Once a day has this many bookings, the booking page shows no more times that day. Empty = no limit. You can still book over it yourself | 1 to 100 |
| **Look busy** | Hides a share of each day's open times on the booking page, always the same ones, so your calendar looks in demand. At least one time a day stays. Hidden times are still free; you can book them yourself. Not shown for group calendars | 0 (off) to 50 % |
| **Time zone** | The zone the hours are set in | |
| **Days off** | Holidays and leave: no bookings on these dates | up to 200 dates |

### Details

- **Description on the booking page** (optional, up to 1,000 characters).
- **Host on the booking page** (optional): the name and photo of the person they'll meet (paste an https:// photo link or click **Library**). It shows as "Your host" beside the description.
- **Location**: an address, phone number or a fixed video link.
- **Video meeting**: **No automatic meeting link**, **Google Meet link for every booking** or **Zoom link for every booking** (see "Google Meet and Zoom links" below).
- **Event title in connected calendars** (optional): the title of the event in the host's Google or Outlook calendar and of the Zoom meeting, such as `{{contact.name}} - Strategy call`. Click the buttons under the box to add the contact's name, first or last name, email or phone, or the calendar's name. Empty gives "Calendar name: contact's name". It applies to events made from then on.
- **Send calendar invite to the person who booked** (on by default): they get a normal Google or Outlook invite with the time and meeting link, at the email they booked with. It updates when the booking moves or goes to another team member, and is cancelled when the booking is. The host needs a connected calendar. The person sees the event's title and location, so keep private notes out of them.
- **Extra invitees** (optional): up to 20 emails, separated by commas, such as the business owner. They get every booking on this calendar in their own calendar, marked as free, so it never blocks their own availability or booking slots. Moves and cancellations reach them too. In the host's calendar this shows as a second event, marked free.
- **Payment**: **Free: no payment**, or pick an active one-time product from Payments to charge for bookings (see "Paid bookings").
- **Message after booking** (optional): shown on the confirmation, for example "Please arrive 10 minutes early."
- **Page after booking** (optional): a full https:// link, such as your own thank-you page. Free bookings from the calendar's booking link go straight there instead of seeing the confirmation. Paid bookings from the booking link ignore it (they go to the payment page, then their booking's page). On a funnel page you don't need it: the booking goes on to the funnel's next step (see below).
- **Tag contacts who book**: comma-separated tags added to everyone who books (up to 20).
- **Don't allow online booking for contacts tagged**: for example "disqualified". Use the tag your forms add to leads who are not a fit. These contacts see "We can't take this booking online. Please contact us directly."

### Booking questions

Extra questions on the booking form, after name, email and phone.

1. Under **Booking questions**, click **Add question**.
2. Type the question and choose **Short answer**, **Long answer** or **Pick from a list** (for a list, type the choices separated by commas).
3. Tick **Required** if it must be answered. Use the arrows to reorder.

Up to 10 questions. Short answers can be up to 500 characters, long answers up to 2,000. The answers are saved on the appointment with the wording of the question at that time, so changing a question later doesn't change old bookings. They show under "Answers" in the appointment lists and in the contact's "Booked ..." note.

## Who takes the bookings (team calendars)

The **Who takes these bookings** card offers three options:

- **One person (this calendar's hours)**: pick a **Host**, or **No one in particular**. The host's own connected Google or Outlook calendar blocks busy times and gets the bookings.
- **Round robin: share bookings among a team**: bookings are spread across team members.
- **Collective: the whole team attends every booking**: a time is offered only when every member is free and within their hours. Needs at least two members.

A team member is busy whenever they have a booking on any calendar, so nobody gets double-booked across calendars.

### Round robin settings

- **Who gets the next booking**:
  - **Optimize for availability**: the highest priority person who is free, then whoever was booked least recently.
  - **Equal distribution**: whoever has had the fewest bookings in the last 30 days.
- **Team members**: use **Add a team member** to add people from the client's team or your agency's team. Each member has a **Priority** (High, Medium or Low) and can have **Own hours** instead of the calendar's weekly hours.
- **Assign the lead to the booked team member**:
  - **Only if the contact has no owner yet** (default): the member becomes the contact's owner and the owner of its open deal, unless someone already owns them.
  - **Always (replaces the current owner)**.
  - **Off (only the booking is theirs)**: the contact and deals keep their owners. People who only see their own records won't see the lead.
  When this is not Off, the member is always added to the contact, so they can see the lead, its deals and its conversations even if someone else stays the owner.
- **Deal to assign**: **Open deals on any pipeline**, or the open deal on one pipeline. A deal an automation adds after the booking (for example "Create deal" on "Appointment booked") gets them too.

A contact note records each change, for example "Round robin: Asha Rao is now the contact's owner ...". Cancelling a booking doesn't take the lead back. When a visitor reschedules, the same person keeps it if they are free.

- **Visitors pick who they meet**: the booking page asks "Who would you like to meet?" with **Anyone available** and each team member's name (never their email). Picking someone shows only their open times, and the booking goes to them.

Click **Save** on the team card when done.

### Collective calendars

- Each member's other bookings and their own connected calendar block a time.
- A collective booking makes every member busy on their other calendars too.
- Visitors' reschedule links only offer times the whole team is free.
- The event goes to the connected calendar of the calendar's owner (or to the calendar's own older connection, if it still has one). Other members are not sent invitations; add them under **Extra invitees** if they should get one.

## Group bookings (classes and workshops)

Set **People per time** above 1 on a one-person calendar. Visitors then book a seat, and the booking page shows "N left" under each time until it is full. The same person can't take two seats at one time, and cancelling gives the seat back. You can't lower the seats below what a coming time already has.

Group bookings use one shared meeting link: put it in **Location** and choose **No automatic meeting link** (per-booking Meet or Zoom links are refused for group calendars). Group bookings don't work on round robin calendars.

## Share your booking page

The **Share** card on the settings page has:

- **Booking link**: copy and send it, or click **Open booking page**.
- **Embed code**: an iframe to paste into any website.
- The booking page shows the account's logo (**Settings** › **Logo**) and business name at the top. Without a logo it shows the name's first letter in the brand kit's first colour.
- You can also add a **Booking calendar** section to one of your pages (see [Funnels and websites](/help/funnels-and-websites)).

Visitors pick a day on the month calendar and a time (shown in their own time zone), enter their name, email, phone (with a country picker) and any booking questions, then click **Confirm booking**. Their time zone is picked up from their device; they can click it to search for another (a city or "GMT+5:30"). On a computer your logo, the host and the meeting's details sit on the left, beside the month and the day's times; on a phone it's one column with large buttons, and **Confirm booking** stays at the bottom of the screen. They see "You're booked!" with the date and time, the meeting link, **Add to calendar** (Google, Outlook or an Apple Calendar file) and a link to change the booking. Inside a funnel, the booking calendar takes the funnel's look (colours, fonts, buttons and corners). If a calendar is paused, visitors see "This calendar isn't taking bookings right now."

### Booking menus (one link for several calendars)

To share one link for several calendars, for example all your services, open **Calendars** › the **Calendars** tab › **Booking menus** › **New booking menu**. Give it a name and an optional description, tick the calendars to show (up to 20), put them in order with the arrows, and click **Create menu**. Copy its link (or its QR code) and share it.

Visitors see your logo, the menu's name and a card for each calendar with its length, price and description. Clicking a card opens that calendar's booking page. Paused calendars are hidden until you open them again. Untick **Live** to turn the link off for a while, or **Delete** the menu (the calendars stay). Everyone with Calendars can see and copy the links; admins create and change them.

### Fill in the visitor's details

Add the visitor's details to the booking link and the form is already filled in, so they don't type them again: `?name=Asha%20Rao&email=asha@example.com&phone=%2B919876543210`. Booking questions work too, by their label in snake_case (for example `whats_your_budget=50000`). The visitor can still change anything before they book.

- In emails and automations, use merge fields: `https://your-booking-link?name={{contact.name}}&email={{contact.email}}`.
- In [Conversations](/help/conversations), booking links from the **Links** menu already include the contact's name, email and phone.
- For the embed, add the details to the iframe's `src`. A booking calendar on a funnel page reads them from the page's own link.

### Booking calendar inside a funnel

When the booking calendar is on a funnel's page, people who book go straight to the funnel's **next step** (usually your thank-you page with your own instructions) instead of seeing "You're booked!". The next step is the first step after the booking page that's published: a page, or a checkout or link step. A call-booking funnel's "Not a fit" page is skipped, so its booking page goes to the confirmation page. There's nothing to set up: change the order of the steps and the booking follows.

- The same calendar's own booking link still shows "You're booked!" (or its **Page after booking**, if set).
- If there's no published step after the booking page, people see "You're booked!" as usual.
- On your own domain, people stay on it.
- Paid bookings open the payment window first, then go to the funnel's next step once paid.
- The next step shows the booked time at the top ("Your booking", with the date and time in their own time zone) and **Add to calendar** buttons (Google, Outlook, Apple). The same happens on your **Page after booking** if it's one of your pages. The confirmation email or WhatsApp has the link to change the booking.

### "Please fill in our application form first"

If a form with the **AI answer check** on sends people to this calendar, only people who passed can book (see [Forms](/help/forms)). Anyone else sees this message. To let someone in, open their response in the form's **Submissions** and click **Approve anyway**, or book for them yourself.

## Block off time

To stop bookings at times you or a teammate can't take them (a day off, lunch, a training), open **Calendars** › the **Calendar** tab › **Block off time**. Choose a team member (every calendar they're on) or one calendar, add an optional title, and pick the date and times, or tick **All day** and choose the first and last day. Click **Block time**.

Booking pages stop offering that time straight away; on team calendars, round robin offers it with someone else. Your team can still book over it. Blocked time shows striped in the calendar view; click it to see the details or **Remove** it. Everyone with Calendars can block their own time; admins can block any calendar or anyone's time.

## Booking messages and the manage link

The **Booking messages** card sends confirmations and reminders from your own email and WhatsApp, with a link to cancel or reschedule. It is off until you turn on a channel.

The confirmation goes out within seconds of booking. After a reschedule the visitor gets a **Rescheduled** message with the new time (your confirmation text, if you changed it). When a booking is cancelled, by the visitor or by your team, they get a short **Cancelled** email (email only, without your cancel reason).

1. Tick **Send by email** and/or choose **Send by WhatsApp**: **Don't send**, **WhatsApp (QR-linked number)** or **WhatsApp API (approved templates)**. WhatsApp goes to the phone number the visitor enters.
2. Keep **Confirmation right after booking (and after a reschedule)** ticked if you want it.
3. Under **Reminders before the start**, use **+ Add reminder** (up to 3, from 15 minutes to 14 days before; the default is 1 day and 1 hour).
4. Edit the **Email subject** and **Message** for the confirmation and the reminder. For the WhatsApp API, pick the approved **WhatsApp confirmation template** and **WhatsApp reminder template**.
5. Choose whether **Visitors can reschedule** and **Visitors can cancel**, and set **No changes within** (hours before the start, 0 to 168, default 2).
6. Click save on the card.

Merge fields you can use: `{{first_name}}`, `{{calendar}}`, `{{date_time}}`, `{{location}}`, `{{meeting_link}}`, `{{host_name}}`, `{{manage_link}}` (the cancel / reschedule link) and `{{business}}`.

Email needs built-in email or a connected email account (Conversations → Channels). WhatsApp needs a linked QR number or the connected WhatsApp API. See [Email channels](/help/email-channels) and [WhatsApp](/help/whatsapp).

When a visitor cancels or picks a new time through their link, it shows in your appointments and in the contact's notes. When cancelling they can give a reason (optional). It shows as **Cancel reason** on the appointment and in the contact's note. Your team can add one too when they click **Cancel appointment**. Use it in automations as `{{appointment.cancel_reason}}`. After a reschedule, the confirmation's **Add to calendar** links keep the Google Meet or Zoom link.

## Sync with Google or Outlook

Everyone connects their own calendar in one place: your name at the bottom of the sidebar → **My profile** → **Calendar**. Each person connects their Google Calendar or Outlook once. It's used for every calendar they host, including round robin teams. Busy times there aren't offered to people booking you, and bookings you host are added, moved and removed there.

**Connect Google Calendar** there takes you to Google's own approval screen for ASR. If you connected Google Calendar earlier through Composio (the service also used for Zoom; its screen named Composio), it keeps working the same way, with busy times, events and Meet links, until you click **Reconnect Google Calendar** (which moves it to ASR's own Google connection) or **Disconnect**.

A calendar's settings show this under **Sync with Google or Outlook**: each host, with **Google Calendar connected**, **Outlook / Microsoft 365 connected** or **Not connected yet**, and a link to **My profile → Calendar**. You can only connect your own calendar, so ask the other hosts to connect theirs from their own login.

Some older calendars were connected to Google or Outlook on their own settings page. Those keep working: the card shows the connected account, "Last synced ..." and a **Disconnect** button, or **Needs attention** if something went wrong. New bookings go to that account until you disconnect it; after that, hosts' own calendars are used. It can't be connected there again.

Two-way moves: if the host moves a booked event in their Google or Outlook calendar, the booking moves too (checked every 10 minutes for upcoming bookings). Reminders restart for the new time and a note is added. A move onto another booking is refused with a note. Deleting the event there leaves the booking as it is. (Not with a Google Calendar still connected through Composio: reschedule the booking here instead, or reconnect Google Calendar.)

If you see "Calendar sync isn't switched on yet", the sign-in apps haven't been set up on the platform. Ask your agency.

## Google Meet and Zoom links

- **Google Meet**: the link is made in the host's Google Calendar and added to the event, the confirmation page and messages (`{{meeting_link}}`). Every host must connect Google under **My profile → Calendar**. The settings page tells you who still needs to connect.
- **Zoom**: each host clicks **Connect Zoom** under **My profile → Calendar** (Zoom's approval screen names Composio, the service used to connect it). The meeting is made in the host's own Zoom account. The join link goes on the confirmation page, in messages and in the calendar event; only the host sees the start link (**Start Zoom** in the appointment details). Meetings over 40 minutes need a paid Zoom plan. Zoom meetings move and are deleted along with the booking.

## Record meetings automatically

Your agency first turns the notetaker on for your account. Then turn on **Auto-record meetings** in the calendar's settings, and the notetaker joins every booking that has a Google Meet link. It
records the sound, writes down who said what, and makes a summary with action items and key decisions.

- Bookings already made are recorded too. If a booking moves or is cancelled, its recording follows.
- The notetaker asks to join when the meeting starts. **If you see it ask, press Admit in Google Meet to let it in.**
- With Google Calendar connected, the notetaker's Google account is added as a guest of the booking's event, so it can usually come in by itself. Nobody gets an email about that.
- Everyone sees it in the meeting. Tell people they're being recorded: in many places the law asks for it.
- You find the recording on the contact's page, under **Call Recordings**.
- Zoom meetings aren't recorded.

## Paid bookings

1. Create an active one-time product in [Payments](/help/payments).
2. In calendar settings, choose it under **Payment** and save.

The booking page shows the price and the button reads "Continue to payment". After picking a time, the visitor goes to your own Razorpay or Stripe checkout (coupons and GST invoices work as usual). An email address is required.

- The time is held for 30 minutes as "Awaiting payment". Nobody else can book it. If they don't pay in time, it is released and cancelled with a note.
- Once paid, the booking is confirmed: messages, the calendar event, the meeting link and "Appointment booked" automations start then. After paying, the visitor goes to the product's own page, or their booking's page.
- If someone pays after the hold ran out and the time was taken, the booking stays cancelled and a note asks your team to refund or rebook.
- You can cancel an "Awaiting payment" appointment, or confirm it by hand with **Confirm booking (paid another way)**.
- If the product is archived, changed to a subscription, or no payment account is connected, bookings are refused with "Online payment for this calendar isn't working right now. Please contact us directly." rather than taken for free.

## View and manage appointments

### Calendar view

- Switch between month, week and day with **Today** and the previous / next arrows.
- Each calendar has its own colour. To choose it, open the calendar → **Settings** → **Details** → **Colour in the Calendar view** and pick a colour (or **Automatic**), then **Save**. **Colour by** lets you colour by calendar or by user (grey for nobody).
- Click calendar chips to show only those calendars, and use the person menu to see one person's (or unassigned) bookings.
- A month day shows three bookings and "+N more". Cancelled bookings are struck through, no-shows are faded.
- The week and day grids run from 12 AM to midnight and fill the window; scroll inside the grid (the day names stay on top). They open at 8 AM, or at your first earlier booking, or an hour before now when today is shown.
- Up to 2,000 appointments show per view. Filter by calendar or person to see the rest.

### Appointment list

The assigned person is who the booking is with: the calendar's host, or on a round robin calendar the team member who got it.

Columns: date and time, contact, calendar, assigned person, meeting link, status and created date. Filter by **Upcoming**, **Past**, **Any time**, a preset such as **Today**, **This week** or **Last month**, or **Custom dates…**, by calendar, by person and by status, or **Search by contact** (name, email or phone; 4 or more digits match a phone number however it was written). Click a column header to sort. 50 per page. **Export CSV** downloads every matching row (up to 20,000).

Filters are kept in the page address, so you can bookmark a view or share it with your team.

### Appointment details

Click any appointment to open its details: contact, email, phone, calendar, person, meeting link, location, notes, booking answers, how it was booked and when. From there:

- **Reschedule**: pick a **New date** and **New time**. The length stays the same. Your team isn't held to the booking hours or notice, but a clash with another booking (or a full group time) is refused. Reminders go out again, and the Google / Outlook event and Zoom meeting move. Only booked appointments can be moved.
- **Change who it's with** (round robin calendars): pick another person from the calendar's team. The time stays the same. Someone who already has a booking on this calendar at that time can't be picked. The contact gets a note, the lead follows the new person (as set in **Assign the lead to the booked team member**), and the event in their Google / Outlook calendar and the Zoom meeting move to them. If the meeting link changes, you'll see "The meeting link changed too": send the person the new one (their reminders have it).
- **Mark completed**, **Mark no-show**, **Cancel appointment** or **Mark booked again**.
- **Start Zoom** (the host only).

Each calendar's settings page also has an **Appointments** card with the next 90 days.

## Book an appointment for a contact

1. Click **Book appointment** on the Calendars page (or in the Appointments card on a contact's page).
2. Pick the **Calendar** and the **Contact**. On a round robin calendar, pick who it's **With**.
3. Set the **Date**, **Time** (in the account's time zone) and **Length (min)**, and add notes if you like. The length starts at the calendar's own; change it for a longer or shorter meeting (5 to 480 minutes). Group calendars keep their own length.
4. To book a series (weekly sessions, for example), pick how often in **Repeat** (every week, 2 weeks, 4 weeks or month) and how many **Bookings in all** (2 to 12).
5. Untick **Send them the booking confirmation** if you don't want it sent.
6. Click **Book**.

Booking hours, notice and the booking window don't apply here, and paused calendars can be booked. Paid calendars take no payment this way. A clash with another booking is still refused. Reminders, the "Appointment booked" automation, the Google / Outlook event and the meeting link work as for any booking, and the contact gets a note.

### Repeat bookings

Each booking in a series is at the same time of day. A booking on the 31st moves to the last day of shorter months. If any one of them clashes with another booking, nothing is booked and you're told which one clashed. The confirmation goes out once, for the first booking. Every booking still gets its own reminders, Google / Outlook event and meeting link. The "Appointment booked" automation starts once for the series. Each booking can be moved or cancelled on its own afterwards.

## How it connects

- **Contacts**: every booking creates or updates the contact (matched by email, then phone), adds your tags and a "Booked ..." note. See [Contacts](/help/contacts).
- **Automations**: triggers "Appointment booked", "Appointment marked no-show", "Appointment completed (call done)", "Appointment cancelled" and "Appointment rescheduled", the "Update appointment status" step, "Wait until event time" before a booking, and `{{appointment.start_time}}` merge fields. See [Automations](/help/automations).
- **Forms**: disqualify rules can tag leads, and calendars can refuse bookings from tagged contacts. See [Forms](/help/forms).
- **Pages and funnels**: the **Booking calendar** section and funnel booking steps. See [Funnels and websites](/help/funnels-and-websites).
- **Payments**: paid bookings use your products and checkout. See [Payments](/help/payments).
- **Meta tracking**: a booking made by a visitor sends a Schedule event when tracking is set up.
- **Reporting and goals**: appointment reports and "Appointments booked" / "Appointments completed" goals. See [Reporting](/help/reporting) and [Goals](/help/goals).

## Use it from AI apps (MCP)

- `list_calendars`: the account's calendars, with their booking questions.
- `export_csv` with `kind: "appointments"`: the same CSV as **Export** on the appointment list (`range` upcoming, past, all or custom `from` / `to`, `calendar_ids`, `status`, `q`).
- `get_calendar`: every setting of one calendar, its team and its messages.
- `book_appointment_for_contact`: book an existing contact at any time, like Book for a contact (needs Book and move appointments).
- `disconnect_calendar_sync`: disconnect a calendar's own (older) Google / Outlook connection.
- `create_calendar`: creates a calendar with any settings in one call (or updates one with the same name).
- `update_calendar`: changes only the settings you give (hours, rules, team, messages, payment, calendar invites, extra invitees, status and more).
- `set_calendar_booking_questions`, `set_calendar_date_hours`, `set_calendar_seats`: set one setting each.
- `list_appointments`: appointments between two dates (default the next 14 days), for one calendar or contact.
- `get_free_slots`: the open times on a calendar for a date or a range of dates, in any time zone: the same times the booking page offers.
- `book_appointment`: books a free time on an active calendar, just like the booking page: the Google Meet or Zoom link, the event in your connected calendar, and the usual confirmation and reminders with the person's reschedule / cancel link. Paid calendars are refused: send the booking link instead.
- `change_appointment_host`: changes who a round robin appointment is with, at the same time. Its calendar event and Zoom meeting move to the new person.
- `list_booking_menus`, `save_booking_menu`, `delete_booking_menu`: booking menus, one link for several calendars.
- `list_blocked_times`, `block_off_time`, `delete_blocked_time`: time booking pages leave out.
- `set_appointment_status`: marks an appointment completed, no-show, cancelled or booked. Cancelling removes the event from your connected calendar.
- `delete_appointment`: deletes an appointment for good, and its event in your connected calendar. Nothing is sent to the person.
- `get_appointment_report`: appointment numbers for reporting.

## Troubleshooting

- **"Only admins can create calendars."** / **"Only admins can change calendar settings."**: ask the account owner, an admin or your agency.
- **"You don't have permission to book appointments."**: you need "Book and move appointments".
- **"That time clashes with another booking on this calendar."** Pick another time, or move the other booking first.
- **"Only booked appointments can be moved."** Cancelled, completed or no-show appointments can't be rescheduled. Mark it booked again first if needed.
- **"Pick who it's with: this calendar shares bookings across a team."** Choose a team member on round robin calendars.
- **"Pick an active product from Payments."** / **"Bookings are paid with a one-time product, not a subscription or instalments."** Choose a different product for **Payment**.
- **"Pick an approved WhatsApp template for the confirmation or the reminders, or choose another way to send."** The WhatsApp API needs approved templates.
- **Visitors see "That time isn't available any more. Please pick another." or "Someone just booked that time."** Someone else took it a moment earlier.
- **Visitors see "You've already booked this time."** On group calendars, the same person can't book two seats at one time.
- **No times show on the booking page** ("No times are available right now"): check weekly hours, days off, minimum notice, **Bookable up to**, the host's connected calendar (busy times block slots) and, for collective calendars, that every member is free.
- **The person who booked got no calendar invite**: check that **Send calendar invite to the person who booked** is on, that the host's calendar is connected under **My profile → Calendar**, and that the contact has a valid email. Ask them to look in spam too. Bookings made before this was available don't get one.
- **No Meet or Zoom link**: the settings page names who still needs to connect Google or Zoom under **My profile → Calendar**.
- **A meeting wasn't recorded**: open the contact's **Call Recordings** to see why. Most often nobody pressed **Admit**, or the booking had no Google Meet link.
- **Reminders aren't going out**: turn on **Send by email** or WhatsApp in **Booking messages**, and make sure an email account or WhatsApp number is connected.
- **Deleting a calendar** deletes its appointments too. Contacts stay.
