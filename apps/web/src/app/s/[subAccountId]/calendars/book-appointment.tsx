"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { FormDialog } from "@/components/form-dialog";
import { Checkbox, Field, Label, SelectField, Textarea } from "@/components/ui";
import { bookAppointmentAction } from "./actions";

type CalendarChoice = { id: string; name: string; kind: string; durationMinutes: number; seatsPerSlot?: number; status: string };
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
  iconOnly,
  open,
  onOpenChange,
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
  /** A "+" named "Book appointment" (the contact page's Appointments card). */
  iconOnly?: boolean;
  /** Opened from elsewhere too (the contact page's "Book" quick action). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [cal, setCal] = useState(calendarId ?? calendars[0]?.id ?? "");
  const [repeat, setRepeat] = useState("");
  const picked = calendars.find((c) => c.id === cal);
  if (!calendars.length) return null;
  return (
    <FormDialog
      trigger={iconOnly ? <Plus className="size-4" aria-hidden /> : "Book appointment"}
      triggerLabel={iconOnly ? "Book appointment" : undefined}
      triggerVariant={iconOnly ? "ghost" : triggerVariant}
      triggerSize={iconOnly ? "icon" : "md"}
      plusIcon={!iconOnly}
      open={open}
      onOpenChange={onOpenChange}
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
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="Date" name="date" type="date" min={today} defaultValue={today} required />
        <Field label="Time" name="time" type="time" step={300} required />
        {/* Any length for the team; a group time keeps the calendar's own. */}
        {(picked?.seatsPerSlot ?? 1) > 1 ? null : (
          <Field key={cal} label="Length (min)" name="durationMinutes" type="number" min={5} max={480} step={5} defaultValue={picked?.durationMinutes ?? 30} required />
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <SelectField label="Repeat" name="repeatEvery" value={repeat} onChange={(e) => setRepeat(e.target.value)}>
          <option value="">Doesn&apos;t repeat</option>
          <option value="week">Every week</option>
          <option value="2weeks">Every 2 weeks</option>
          <option value="4weeks">Every 4 weeks</option>
          <option value="month">Every month</option>
        </SelectField>
        {repeat ? <Field label="Bookings in all" name="repeatTimes" type="number" min={2} max={12} defaultValue={4} required hint="2 to 12" /> : null}
      </div>
      {repeat ? (
        <p className="-mt-2 text-xs text-muted-foreground">
          The same time each time. If any of them clashes, nothing is booked. The confirmation goes out once; each booking gets its reminders.
        </p>
      ) : null}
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
