"use client";

import { useState } from "react";
import { FormDialog } from "@/components/form-dialog";
import { Checkbox, Field, Label, SelectField, Textarea } from "@/components/ui";
import { bookAppointmentAction } from "./actions";

type CalendarChoice = { id: string; name: string; kind: string; durationMinutes: number; status: string };
type ContactChoice = { id: string; name: string; detail: string };

/**
 * "Book appointment": the team books a time for a contact on any of the account's calendars (paused ones too).
 * The time is in the client account's time zone; clashes with other bookings are refused.
 */
export function BookAppointmentButton({
  subAccountId,
  calendars,
  contacts,
  hosts,
  contactId,
  calendarId,
  today,
  tz,
  triggerVariant = "primary",
}: {
  subAccountId: string;
  calendars: CalendarChoice[];
  /** Left out when booking from a contact's page (`contactId` given). */
  contacts?: ContactChoice[];
  hosts: { userId: string; name: string }[];
  contactId?: string;
  calendarId?: string;
  /** YYYY-MM-DD in the account's time zone. */
  today: string;
  tz: string;
  triggerVariant?: "primary" | "secondary";
}) {
  const [cal, setCal] = useState(calendarId ?? calendars[0]?.id ?? "");
  const picked = calendars.find((c) => c.id === cal);
  if (!calendars.length) return null;
  return (
    <FormDialog
      trigger="Book appointment"
      triggerVariant={triggerVariant}
      title="Book appointment"
      description={`For a contact, at a time you agree with them (${tz}). Booking hours and notice don't apply here, but it can't clash with another booking.`}
      action={bookAppointmentAction.bind(null, subAccountId)}
      submitLabel="Book"
    >
      <SelectField label="Calendar" name="calendarId" value={cal} onChange={(e) => setCal(e.target.value)} required>
        {calendars.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} ({c.durationMinutes} min){c.status === "paused" ? " · paused" : ""}
          </option>
        ))}
      </SelectField>
      {contactId ? (
        <input type="hidden" name="contactId" value={contactId} />
      ) : (
        <SelectField label="Contact" name="contactId" defaultValue="" required>
          <option value="" disabled>
            Pick a contact
          </option>
          {(contacts ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.detail ? ` (${c.detail})` : ""}
            </option>
          ))}
        </SelectField>
      )}
      {picked?.kind === "round_robin" ? (
        <SelectField label="With" name="hostUserId" defaultValue="" required>
          <option value="" disabled>
            Pick a team member
          </option>
          {hosts.map((h) => (
            <option key={h.userId} value={h.userId}>
              {h.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date" name="date" type="date" min={today} defaultValue={today} required />
        <Field label="Time" name="time" type="time" step={300} required />
      </div>
      <div>
        <Label htmlFor="book-notes" hint="optional">
          Notes
        </Label>
        <Textarea id="book-notes" name="notes" rows={2} maxLength={2000} />
      </div>
      <Checkbox name="sendConfirmation" label="Send them the booking confirmation" defaultChecked />
    </FormDialog>
  );
}
