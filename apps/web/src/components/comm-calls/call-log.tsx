"use client";

import { describeCall, type CallablePerson, type CallLogEntry, type CallRecordingEntry } from "@asr/core/comm-calls-client";
import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing } from "lucide-react";
import { Avatar, cn, EmptyState } from "@/components/ui";
import { useCalls } from "./call-dock";
import { CallRecordingPart, useRecordingUpdates } from "./call-recordings";
import { callableFor, clientSideOf } from "./chat-extensions";

// The same clock as the chat's times (India), so the server and the browser agree.
const WHEN = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/**
 * The Calls tab (docs/COMM-HUB.md "Calls, callbacks and voice notes"): a client account's calls, newest first. The
 * agency's team sees every call with this client and can call the client's person back; the client's people see the
 * calls they were on, and call back the person it was with (or their Account Manager, when that one doesn't take calls).
 * On the agency's side each recorded call also has its recording and transcript; the client's page never reads them.
 */
export function CallLog({ entries, me, subAccountId, side, people = [], recordings = [], callable = true }: {
  entries: CallLogEntry[];
  me: string;
  subAccountId: string;
  side: "agency" | "client";
  /** The client's side: whom they can call (nobody: no Call back). */
  people?: CallablePerson[];
  /** The agency's side only (RLS gives nobody else any): these calls' recordings, newest first. */
  recordings?: CallRecordingEntry[];
  /** false: only a list, no Call back. */
  callable?: boolean;
}) {
  const calls = useCalls();
  useRecordingUpdates(recordings);
  if (!entries.length) {
    return (
      <EmptyState icon={Phone} title="No calls yet">
        {side === "agency" ? "Calls with this client show up here, with missed ones at a glance." : "Calls with your team show up here."}
      </EmptyState>
    );
  }
  const otherOf = (c: CallLogEntry) => (c.caller.id === me ? c.callee : c.caller);
  const callBack = (c: CallLogEntry) => {
    if (!calls || !callable) return null;
    if (side === "agency") {
      const p = clientSideOf(c);
      return () => void calls.callClient(subAccountId, p.id, { name: p.name });
    }
    const p = callableFor(people, otherOf(c).id);
    return p ? () => void calls.placeCall(subAccountId, { name: p.name, calleeId: p.id, manager: p.manager }) : null;
  };
  return (
    <ul className="mx-auto max-w-3xl divide-y divide-line rounded-xl border border-line bg-surface" data-call-log>
      {entries.map((c) => {
        const d = describeCall(c, me);
        const other = c.caller.id === me ? c.callee : c.callee.id === me ? c.caller : side === "agency" ? clientSideOf(c) : c.caller;
        const Icon = d.missed ? PhoneMissed : d.outgoing ? PhoneOutgoing : c.status === "ended" ? PhoneIncoming : Phone;
        const again = callBack(c);
        // Stopped and started again, or taken over by a teammate: several, in the order they were made.
        const recorded = recordings.filter((r) => r.callId === c.id).reverse();
        return (
          <li key={c.id} className="px-3 py-2.5 sm:px-4" data-call-entry={c.status}>
            <div className="flex items-center gap-3">
              <Avatar name={other.name} size="md" />
              <div className="min-w-0 flex-1">
                <p className={cn("truncate text-sm font-medium", d.missed ? "text-danger" : "text-ink")}>{d.title}</p>
                <p className="flex items-center gap-1.5 text-xs text-muted">
                  <Icon className={cn("size-3.5 shrink-0", d.missed && "text-danger")} aria-hidden />
                  <span>{d.detail}</span>
                  <span className="text-subtle">· {WHEN.format(new Date(c.createdAt))}</span>
                </p>
              </div>
              {again ? (
                <button
                  type="button"
                  onClick={again}
                  disabled={calls?.busy}
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-success/10 text-success hover:bg-success/20 disabled:opacity-50"
                  aria-label={`Call ${side === "agency" ? clientSideOf(c).name : callableFor(people, otherOf(c).id)?.name} back`}
                  data-call-back
                >
                  <Phone className="size-4" />
                </button>
              ) : null}
            </div>
            {recorded.map((r, i) => (
              <CallRecordingPart key={r.id} entry={r} part={recorded.length > 1 ? i + 1 : null} />
            ))}
          </li>
        );
      })}
    </ul>
  );
}
