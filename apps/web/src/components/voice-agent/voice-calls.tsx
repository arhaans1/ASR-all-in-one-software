"use client";

import { formatCallDuration, type CallRecordingEntry } from "@asr/core/comm-calls-client";
import type { VoiceCallEntry, VoiceUsage } from "@asr/core/voice-agent-client";
import { Phone, PhoneIncoming, PhoneOutgoing } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { CallRecordingPart, useRecordingUpdates } from "@/components/comm-calls/call-recordings";
import { Badge, Button, Card, CardBody, CardHeader } from "@/components/ui";
import { useVoiceAgent } from "./voice-dock";

const WHEN = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const LABEL = { inbound: "Called in", outbound: "Called them", test: "Test call" } as const;
const MISSED = { missed: "No answer", declined: "Declined", failed: "Didn't connect" } as const;

/** Calls with the voice Account Manager, for the agency: what was said, decided and promised, with the recording and transcript. */
export function VoiceCallList({ calls, recordings, showAccount = false }: { calls: VoiceCallEntry[]; recordings: CallRecordingEntry[]; showAccount?: boolean }) {
  const router = useRouter();
  useRecordingUpdates(recordings);
  const waiting = calls.some((c) => c.status === "active" || c.status === "ringing" || c.status === "starting" || c.summaryStatus === "pending" || c.summaryStatus === "processing");
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => document.visibilityState === "visible" && router.refresh(), 8000);
    return () => clearInterval(t);
  }, [waiting, router]);
  return (
    <ul className="divide-y divide-line rounded-xl border border-line bg-surface" data-voice-calls>
      {calls.map((c) => {
        const Icon = c.direction === "outbound" ? PhoneOutgoing : c.direction === "inbound" ? PhoneIncoming : Phone;
        const recording = recordings.find((r) => r.id === c.recordingId);
        return (
          <li key={c.id} className="px-3 py-3 sm:px-4" data-voice-call={c.status}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Icon className="size-4 shrink-0 text-muted" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink">{showAccount && c.account ? `${c.person}, ${c.account}` : c.person}</p>
                <p className="text-xs text-muted">{[LABEL[c.direction], c.durationS ? formatCallDuration(c.durationS * 1000) : null, WHEN.format(new Date(c.createdAt))].filter(Boolean).join(" · ")}</p>
              </div>
              {c.status === "active" ? <Badge tone="success">On the call now</Badge> : c.status === "ringing" ? <Badge tone="brand">Ringing</Badge> : c.status in MISSED && !c.durationS ? <Badge tone="warning">{MISSED[c.status as keyof typeof MISSED]}</Badge> : null}
            </div>
            {c.purpose ? <p className="mt-2 text-sm break-words text-muted sm:ml-7">Why: {c.purpose}</p> : null}
            {c.summary ? <p className="mt-2 text-sm break-words whitespace-pre-wrap text-ink sm:ml-7" data-voice-summary>{c.summary}</p> : null}
            {c.summaryStatus === "pending" || c.summaryStatus === "processing" ? <p className="mt-2 text-sm text-muted sm:ml-7">Writing the summary…</p> : null}
            {c.summaryStatus === "failed" ? <p className="mt-2 text-sm text-danger sm:ml-7">{c.summaryError ?? "The summary couldn't be written."}</p> : null}
            {[["To do", c.actionItems.map((a) => (a.owner ? `${a.text} (${a.owner})` : a.text))], ["Decided", c.decisions], ["Notes", c.notes]].map(([title, items]) =>
              items!.length ? (
                <div key={title as string} className="mt-2 text-sm sm:ml-7">
                  <p className="font-medium text-ink">{title}</p>
                  <ul className="list-disc pl-5 text-ink">
                    {(items as string[]).map((t, i) => <li key={i} className="break-words">{t}</li>)}
                  </ul>
                </div>
              ) : null,
            )}
            {recording ? <CallRecordingPart entry={recording} part={null} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** The agency's own practice call. */
export function TestCallButton({ agencyId, name, ready }: { agencyId: string; name: string; ready: boolean }) {
  const voice = useVoiceAgent();
  return (
    <Button type="button" onClick={() => voice?.test(agencyId, name)} disabled={!ready || !voice || voice.busy} title={ready ? undefined : "Connect a voice provider first"} data-voice-test>
      <Phone /> Test call
    </Button>
  );
}

/** Minutes used this month, per client account. The provider bills the key's owner; these are only for keeping an eye on it. */
export function VoiceUsageCard({ usage, calls, recordings }: { usage: VoiceUsage[]; calls: VoiceCallEntry[]; recordings: CallRecordingEntry[] }) {
  const minutes = (s: number) => `${(s / 60).toLocaleString("en-IN", { maximumFractionDigits: 1 })} min`;
  return (
    <Card id="calls">
      <CardHeader title="Calls and minutes" description="This month, per client account. Your voice provider bills you for the minutes; we don't." />
      <CardBody className="space-y-4">
        {usage.length ? (
          <table className="w-full text-sm" data-voice-usage>
            <thead className="text-left text-xs text-muted">
              <tr><th className="py-1 font-medium">Account</th><th className="py-1 text-right font-medium">Calls</th><th className="py-1 text-right font-medium">Time</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {usage.map((u) => (
                <tr key={u.id ?? "test"}><td className="py-2 pr-3 break-words text-ink">{u.name}</td><td className="py-2 text-right tabular-nums">{u.calls}</td><td className="py-2 text-right tabular-nums">{minutes(u.seconds)}</td></tr>
              ))}
              {usage.length > 1 ? <tr className="font-medium text-ink"><td className="py-2">Total</td><td className="py-2 text-right tabular-nums">{usage.reduce((n, u) => n + u.calls, 0)}</td><td className="py-2 text-right tabular-nums">{minutes(usage.reduce((n, u) => n + u.seconds, 0))}</td></tr> : null}
            </tbody>
          </table>
        ) : (
          <p className="text-sm text-muted">No calls this month.</p>
        )}
        {calls.length ? <VoiceCallList calls={calls} recordings={recordings} showAccount /> : null}
      </CardBody>
    </Card>
  );
}
