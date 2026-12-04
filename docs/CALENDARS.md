# Calendars

Booking calendars, the public booking page and appointments. The ROADMAP's "Calendars and booking"
lines list what each part does; this file covers the parts that need more explanation.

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
