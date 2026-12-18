"use client";

import { CheckCircle2, Users } from "lucide-react";
import { useState, useTransition } from "react";
import { rsvpAction } from "./actions";
import { eMuted, ePrimary, eSecondary } from "./styles";

/** RSVP to one date of an event (docs/COMMUNITY.md "Event RSVPs and live rooms"); reminders then go to members who RSVP'd. */
export function RsvpButton({ sub, eventId, at, going: first, rsvps: count, limit }: { sub: string; eventId: string; at: string; going: boolean; rsvps: number; limit: number | null }) {
  const [going, setGoing] = useState(first);
  const [rsvps, setRsvps] = useState(count);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const full = !going && limit !== null && rsvps >= limit;
  const toggle = () =>
    start(async () => {
      setError(null);
      const r = await rsvpAction(sub, eventId, at, !going);
      if ("error" in r) return setError(r.error ?? null);
      setGoing(r.going);
      setRsvps(r.rsvps);
    });
  return (
    <div data-rsvp>
      <button type="button" onClick={toggle} disabled={pending || full} aria-pressed={going} className={`w-full ${going ? eSecondary : ePrimary}`}>
        {going ? <CheckCircle2 className="size-4 text-[var(--success)]" aria-hidden="true" /> : <Users className="size-4" aria-hidden="true" />}
        {going ? "You're going · Cancel RSVP" : full ? "It's full" : "RSVP: I'm going"}
      </button>
      <p className={`mt-2 text-center text-sm ${eMuted}`} aria-live="polite">
        {rsvps} going{limit ? ` · ${Math.max(0, limit - rsvps)} of ${limit} spots left` : ""}
      </p>
      {error ? (
        <p role="alert" className="mt-1 text-center text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
