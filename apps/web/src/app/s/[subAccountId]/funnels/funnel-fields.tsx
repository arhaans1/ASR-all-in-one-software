"use client";

import { ymdInZone, zonedTimeToUtc } from "@asr/core/availability";
import { Input, Label, Select } from "@/components/ui";

export const ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "America/Los_Angeles", "Australia/Sydney", "UTC"];

/** "YYYY-MM-DDTHH:mm" of an instant in a time zone (for a datetime-local input). */
export function localInZone(iso: string, tz: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${ymdInZone(d, tz)}T${time}`;
}

/** Date and time in a time zone, stored as an ISO instant. */
export function EventTimeField({ value, timezone, onChange }: { value: string; timezone: string; onChange: (iso: string, timezone: string) => void }) {
  const zones = ZONES.includes(timezone) ? ZONES : [timezone, ...ZONES];
  return (
    <div>
      <Label htmlFor="event-start">Webinar date and time</Label>
      <div className="flex gap-2">
        <Input
          id="event-start"
          type="datetime-local"
          value={localInZone(value, timezone)}
          onChange={(e) => {
            const [ymd, hhmm] = e.target.value.split("T");
            if (ymd && hhmm) onChange(zonedTimeToUtc(ymd, hhmm, timezone).toISOString(), timezone);
          }}
        />
        <Select
          aria-label="Time zone"
          value={timezone}
          onChange={(e) => {
            // Keep the same wall-clock time in the new zone.
            const local = localInZone(value, timezone);
            const [ymd, hhmm] = local.split("T");
            onChange(ymd && hhmm ? zonedTimeToUtc(ymd, hhmm, e.target.value).toISOString() : value, e.target.value);
          }}
          className="w-auto"
        >
          {zones.map((z) => (
            <option key={z} value={z}>
              {z.replace("_", " ")}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}
