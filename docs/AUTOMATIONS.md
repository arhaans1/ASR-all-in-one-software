# Automations

The step catalog for AI tools is docs/AUTOMATIONS-MCP.md; the help article is `packages/core/kb/account/automations.md`.

## On the day of

"Wait until event time" set to "on the day of" (`wait-day.ts`) ends at the step's `time` in its `timezone`:

- **A fixed date**: at that time on that date. The date is kept as `YYYY-MM-DD`; older steps and AI apps may have saved a
  date-time, whose own time doesn't matter. It counts as passed only once that moment has.
- **An event** (webinar, appointment, funnel, custom value): at that time on the event's day, but skipped when the event has
  started by then (a 9:00 reminder for an 8:00 event).

## Notify team on WhatsApp

The "Notify team" step (`notify_team`) sends by email, WhatsApp or both. The code: the step's schema in
`packages/core/src/workflow-schema.ts`, the runner in `automations.ts`, the WhatsApp part in `team-whatsapp.ts`, team phone
numbers in `team-phones.ts`, the screen in `notify-whatsapp.tsx` next to the workflow builder, the database in migration
1522.

| Field | Meaning |
|---|---|
| `recipients` | admins (the account's own, not the agency's owners), host (the assigned closer, or the calendar's host when they're on the account), owner (the contact's, when on the account), members (`userIds`), emails (`emails`), phones (`phones`, up to 10 typed numbers) |
| `channel` | email (default), whatsapp, both |
| `whatsappVia` | qr (default): a number linked by QR code, the message as written; api: the official WhatsApp API |
| `whatsappNumber` | `default` or a QR number's id. An account has one API number, so there's nothing to choose there |
| `whatsappBackup` | none (default), or the other kind |
| `template`, `language`, `params`, `header`, `urlButtons` | the API's approved template; an empty `template` sends the message itself |

**Choosing the line.** Only the number picked in the step is used. If it isn't connected, was removed, or the API number's
registration is pending, nothing goes out on WhatsApp and the run's log says why. The other kind is used only when it's the
step's backup: when the first can't be used, a send fails, or the 24-hour window is closed.

**The 24-hour window.** API messages without a template need a message from that phone in the last 24 hours
(`app.team_whatsapp_last_inbound`). A teammate's reply to the API number is remembered on their last send
(`last_inbound_at`, by `app.record_inbound_message`) without making a contact.

**Recipients.** Phones come from My profile (`user_preferences.prefs.phone`), read with the sending number's country when they
have no country code (else the account's time zone, else India). One message per phone. `{{recipient.*}}` is filled for each
person, in email too; typed addresses and numbers have no name, so use `{{recipient.first_name | there}}`.

**Kept apart from customers.** Sends never touch `contacts`, `conversations` or `messages`, and Do not disturb or the plan's
WhatsApp count don't apply. `team_whatsapp_sends` keeps each one (admins read it; only the runner writes it) for the delivery
status, the window, and so that a reply from that phone within 30 days isn't taken for a new lead. Someone who is already a
contact keeps their conversation as before.

**Failures.** Nothing here throws: the next steps always run. The log line names each person skipped or failed and the
reason. When Meta reports a failure later, `app.update_message_status` adds its own `send_failed` line. The backup isn't tried
for those.

## Team phone numbers

`app.team_member_phones` lists who has a number (Team pages, the step's picker, MCP); `app.set_team_member_phone` changes it.
A person has one number for the whole app, so an admin sees and changes it only when that person works nowhere outside their
reach (`app.can_edit_member_phone`); for others only whether there is one. Changes are in the activity log without the number.

## Appointments

A run started by an appointment trigger is about **that** appointment: `workflow_enrollments.appointment_id`, set when the
run starts and passed on by "Start another automation". `{{appointment.*}}`, "Wait until event time", "Notify team",
"Update appointment status", deals and Meta events all ask `app.workflow_run_appointment(run)`, never "the contact's next
appointment". So a contact with two bookings has a run for each (one active run per workflow, contact and appointment;
`workflow_enrollments_live_key`), each with its own time, host and link.

- Runs that didn't start from an appointment use the contact's next booked one. Once such a run waits for an appointment,
  it stays with that one.
- A run waiting for its appointment follows it: moved, it waits for the new time; cancelled, the run ends there and no
  reminder goes out. Messages about a cancellation belong in a workflow with the "Appointment cancelled" trigger.
- With "Allow re-entry" off a contact still goes through a workflow once, whatever they book.
- Functions that start runs must use `ON CONFLICT DO NOTHING` without naming columns (`packages/db/test/booking-runs.test.ts`).

The calendar's own confirmations and reminders (docs/CALENDARS.md "Booking messages") go by appointment id too.
