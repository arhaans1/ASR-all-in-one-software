"use client";

import { commMoment, commQuoteLabel, commQuoteOf, commReadBy, type CommConversation, type CommMessage, type CommMessageInfo } from "@asr/core/comm-hub-client";
import { CheckCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { commMessageInfoAction } from "./actions";
import { Ticks, ZONE } from "./message-parts";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * "Message info" on your own message (docs/COMM-HUB.md "Ticks and message info"): who read it and when, and who hasn't
 * yet. Read again whenever a receipt for its topic arrives, so it stays live while it's open.
 */
export function MessageInfoDialog({ m, conv, onClose }: { m: CommMessage; conv: CommConversation; onClose: () => void }) {
  const [info, setInfo] = useState<CommMessageInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  // What the ticks already know: a change in it is what's worth asking again for.
  const known = conv.people.filter((p) => commReadBy(m, p.id, conv.reads)).length + conv.people.filter((p) => p.last_seen_at && Date.parse(p.last_seen_at) >= Date.parse(m.createdAt)).length * 1000;
  useEffect(() => {
    let gone = false;
    void commMessageInfoAction(m.id).then((r) => {
      if (gone) return;
      if (r.ok) (setInfo(r.data), setError(null));
      else setError(r.error);
    });
    return () => void (gone = true);
  }, [m.id, known]);
  const read = info?.people.filter((p) => p.read) ?? [];
  const waiting = info?.people.filter((p) => !p.read) ?? [];
  const one = info?.people.length === 1;
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())} title="Message info" description={info ? (one ? (read.length ? "Read" : "Not read yet") : `Read by ${read.length} of ${info.people.length}`) : "Who has read this message"}>
      <div className="space-y-4" data-message-info>
        <blockquote className="line-clamp-3 rounded-xl border border-bubble-own-line bg-bubble-own px-3 py-2 text-sm [overflow-wrap:anywhere] text-ink">{commQuoteLabel(commQuoteOf(m))}</blockquote>
        <p className="text-xs text-muted">Sent {commMoment(m.createdAt, { timeZone: ZONE })}</p>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        {!info && !error ? <p className="py-4 text-center text-sm text-muted">Loading…</p> : null}
        {read.length ? (
          <section aria-label="Read by" data-info-read>
            <h3 className="mb-1 flex items-center gap-1.5 text-sm font-medium text-ink"><CheckCheck className="size-4 text-tick-read" aria-hidden /> Read by</h3>
            <ul>{read.map((p) => <Person key={p.id} p={p} note={p.read_at ? cap(commMoment(p.read_at, { timeZone: ZONE })) : "Read"} />)}</ul>
          </section>
        ) : null}
        {waiting.length ? (
          <section aria-label="Not read yet" data-info-waiting>
            <h3 className="mb-1 text-sm font-medium text-ink">Not read yet</h3>
            <ul>{waiting.map((p) => <Person key={p.id} p={p} note={p.delivered ? "Delivered" : "Sent"} tick={p.delivered ? "delivered" : "sent"} />)}</ul>
          </section>
        ) : null}
        {info && !info.people.length ? <p className="text-sm text-muted">Nobody else is in this chat yet.</p> : null}
      </div>
    </Dialog>
  );
}

function Person({ p, note, tick }: { p: CommMessageInfo["people"][number]; note: string; tick?: "sent" | "delivered" }) {
  return (
    <li className="flex items-center gap-2 py-1.5">
      <Avatar name={p.name} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-ink">{p.name}</span>
        {p.label ? <span className="block truncate text-xs text-muted">{p.label}</span> : null}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted">{note}{tick ? <Ticks tick={tick} /> : null}</span>
    </li>
  );
}
