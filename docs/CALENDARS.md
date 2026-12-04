# Calendars

Booking calendars, the public booking page and appointments. The ROADMAP's "Calendars and booking"
lines list what each part does; this file covers the parts that need more explanation.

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
