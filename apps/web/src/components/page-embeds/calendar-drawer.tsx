"use client";

import { Loader2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "../ui/button";
import { Input, Label, Select, Textarea } from "../ui/form";
import type { ButtonTargets } from "@asr/core";
import { Sheet } from "../ui/overlay";
import { createCalendarInPlaceAction } from "./actions";
import { usePageEmbeds } from "./embeds-context";

const DAYS = [
  ["mon", "Mon"],
  ["tue", "Tue"],
  ["wed", "Wed"],
  ["thu", "Thu"],
  ["fri", "Fri"],
  ["sat", "Sat"],
  ["sun", "Sun"],
] as const;

/**
 * "Create new calendar" inside the page builder (docs/FUNNELS.md "Create in place"): name, length, the days and hours
 * it's open (in the account's time zone), where the call happens and the confirmation. Saving creates the calendar
 * (listed under Calendars) and puts it on the page (a booking section, or with `popupButtons` a "Book a call" pop-up
 * those buttons open); on a funnel page a booking goes on to the next step.
 */
export function CalendarDrawer({ open, onOpenChange, sectionId, popupButtons }: { open: boolean; onOpenChange: (open: boolean) => void; sectionId?: string; popupButtons?: ButtonTargets }) {
  const embeds = usePageEmbeds();
  const [name, setName] = useState("Discovery call");
  const [duration, setDuration] = useState(30);
  const [days, setDays] = useState<Set<string>>(() => new Set(["mon", "tue", "wed", "thu", "fri"]));
  const [from, setFrom] = useState("10:00");
  const [to, setTo] = useState("18:00");
  const [location, setLocation] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, start] = useTransition();
  const funnel = embeds?.info?.funnel ?? null;

  const save = () =>
    start(async () => {
      if (!embeds) return;
      if (!days.size) return void toast.error("Pick at least one day.");
      if (from >= to) return void toast.error("The end time must be after the start time.");
      if (!(await embeds.saveFirst())) return;
      const weeklyHours = Object.fromEntries([...days].map((d) => [d, [{ start: from, end: to }]]));
      const res = await createCalendarInPlaceAction(embeds.subAccountId, embeds.pageId, {
        name: name.trim() || "Discovery call",
        durationMinutes: duration,
        location: location.trim() || null,
        confirmationMessage: confirmation.trim() || null,
        weeklyHours,
        sectionId,
        popupButtons,
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success(popupButtons ? "Calendar created: the button now opens it in a pop-up. It's listed under Calendars too." : "Calendar created and added. It's listed under Calendars too.");
      onOpenChange(false);
      embeds.reload();
    });

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Create a new calendar" description="Visitors pick a time right on the page. Bookings show under Calendars.">
      <div className="space-y-5" data-embed-drawer="calendar">
        <div>
          <Label htmlFor="embed-cal-name">Name</Label>
          <Input id="embed-cal-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </div>
        <div>
          <Label htmlFor="embed-cal-duration">Length</Label>
          <Select id="embed-cal-duration" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
            {[15, 20, 30, 45, 60, 90].map((m) => (
              <option key={m} value={m}>
                {m} minutes
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Open on</Label>
          <div className="flex flex-wrap gap-1.5">
            {DAYS.map(([d, label]) => (
              <button
                key={d}
                type="button"
                aria-pressed={days.has(d)}
                onClick={() => setDays((s) => (s.has(d) ? new Set([...s].filter((x) => x !== d)) : new Set([...s, d])))}
                className={days.has(d) ? "rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-on-brand" : "rounded-md border border-line px-2.5 py-1 text-xs text-muted"}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Input aria-label="From" type="time" value={from} onChange={(e) => setFrom(e.target.value)} className="w-32" />
            <span className="text-sm text-muted">to</span>
            <Input aria-label="To" type="time" value={to} onChange={(e) => setTo(e.target.value)} className="w-32" />
          </div>
          <p className="mt-1 text-xs text-muted">In the account&apos;s time zone. Change breaks, buffers and the team later under Calendars.</p>
        </div>
        <div>
          <Label htmlFor="embed-cal-location" hint="optional">Where</Label>
          <Input id="embed-cal-location" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Zoom link, phone call, office address…" />
        </div>
        <div>
          <Label htmlFor="embed-cal-confirmation">After booking</Label>
          {funnel?.nextUrl ? (
            <p className="mb-2 text-xs text-muted">On this funnel page, people go to the next step ({funnel.nextStepName}) once they&apos;ve booked.</p>
          ) : null}
          <Textarea id="embed-cal-confirmation" rows={2} value={confirmation} onChange={(e) => setConfirmation(e.target.value)} placeholder="You're booked! We've emailed you the details." />
        </div>
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || !embeds} data-embed-save>
            {busy ? <Loader2 className="animate-spin" /> : null} Save calendar
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
