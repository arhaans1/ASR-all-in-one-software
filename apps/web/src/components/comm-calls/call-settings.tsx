"use client";

import { CALL_DAY_LABELS, CALL_DAYS, DEFAULT_CALL_HOURS, formatCallHours, type CallDay, type CallSettings } from "@asr/core/comm-calls-client";
import { Phone } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button, Checkbox, cn, Input, Label, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { saveCallSettingsAction } from "./actions";

/** Common time zones first, then everything the browser knows. */
function timeZones(current: string): string[] {
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return [...new Set([current, "Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "UTC", ...all])];
}

/**
 * "Enable client voice calls" and office hours for one teammate (docs/COMM-HUB.md "Calling settings"): the person
 * themselves, or the owner / someone who manages the team. Calls are in the app only; no phone numbers.
 */
export function CallSettingsButton({ agencyId, userId, name, settings }: { agencyId: string; userId: string; name: string; settings: CallSettings | null }) {
  const router = useRouter();
  // What the row shows: the saved settings right away after Save, and the server's copy whenever a fresh one arrives.
  const [shown, setShown] = useState<CallSettings | null>(settings);
  const [fromServer, setFromServer] = useState(settings);
  if (settings !== fromServer) {
    setFromServer(settings);
    setShown(settings);
  }
  const start = shown ?? { ...DEFAULT_CALL_HOURS, userId, enabled: false, status: "online" as const };
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(start.enabled);
  const [days, setDays] = useState<CallDay[]>(start.days);
  const [from, setFrom] = useState(start.from);
  const [to, setTo] = useState(start.to);
  const [timezone, setTimezone] = useState(start.timezone);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const zones = useMemo(() => (open ? timeZones(timezone) : [timezone]), [open, timezone]);
  const toggleDay = (d: CallDay) => setDays((xs) => (xs.includes(d) ? xs.filter((x) => x !== d) : CALL_DAYS.filter((x) => x === d || xs.includes(x))));

  return (
    <>
      <button type="button" onClick={() => {
        // Open with what's saved now (the dialog's own edits from an earlier, cancelled open don't linger).
        setEnabled(start.enabled);
        setDays(start.days);
        setFrom(start.from);
        setTo(start.to);
        setTimezone(start.timezone);
        setError(null);
        setOpen(true);
      }} className="inline-flex items-center gap-1.5 text-left text-xs text-muted hover:text-ink" data-call-settings={userId}>
        <Phone className={cn("size-3.5 shrink-0", shown?.enabled ? "text-success" : "text-subtle")} aria-hidden />
        <span>{shown?.enabled ? formatCallHours(shown) : "Off"}</span>
        <span className="font-medium text-brand">Edit</span>
      </button>
      <Dialog open={open} onOpenChange={setOpen} title={`Client calls · ${name}`} description="Clients call their Account Manager from Team Chat, in the app. No phone numbers are used or shown.">
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setPending(true);
            const r = await saveCallSettingsAction({ agencyId, userId, enabled, days, from, to, timezone });
            setPending(false);
            if (!r.ok) return setError(r.error);
            setError(null);
            setShown({ userId, enabled, days: [...days], from, to, timezone, status: shown?.status ?? "online" });
            setOpen(false);
            router.refresh();
          }}
        >
          <Checkbox label="Enable client voice calls" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} name="enabled" />
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium text-ink">Office hours</legend>
            <div className="flex flex-wrap gap-1.5">
              {CALL_DAYS.map((d) => (
                <button key={d} type="button" aria-pressed={days.includes(d)} onClick={() => toggleDay(d)}
                  className={cn("h-8 rounded-lg border px-2.5 text-xs font-medium", days.includes(d) ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink")}>
                  {CALL_DAY_LABELS[d]}
                </button>
              ))}
            </div>
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="call-from">From</Label>
              <Input id="call-from" type="time" value={from} onChange={(e) => setFrom(e.target.value)} required />
            </div>
            <div>
              <Label htmlFor="call-to">To</Label>
              <Input id="call-to" type="time" value={to} onChange={(e) => setTo(e.target.value)} required />
            </div>
          </div>
          <div>
            <Label htmlFor="call-tz">Time zone</Label>
            <Select id="call-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </Select>
          </div>
          <p className="text-xs text-muted">Outside these hours, or when set to Busy or Offline (in the Client Hub), clients can ask for a callback or send a voice note instead.</p>
          {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
