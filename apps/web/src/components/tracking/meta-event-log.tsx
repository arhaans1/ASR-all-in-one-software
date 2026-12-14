import type { MetaEventLogEntry } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge } from "@/components/ui";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";

const TONE = { sent: "success", failed: "danger", skipped: "warning" } as const;
const SOURCE: Record<string, string> = { workflow: "automation", auto: "automatic", browser_relay: "browser" };

/**
 * Conversions API events we sent, skipped or failed, from every source (automatic, automation,
 * browser relay; no customer data: only which kinds of information matched). `datasets` names the dataset per line; `subAccountId` links contacts.
 */
export function MetaEventLogList({ entries, datasets, subAccountId, showContact = true, timeZone }: { timeZone?: string | null; entries: MetaEventLogEntry[]; datasets?: Record<string, string>; subAccountId: string; showContact?: boolean }) {
  if (!entries.length) return <p className="text-sm text-muted">No events yet. Automatic events (form submits, bookings, payments, webinar sign-ups), automations with a “Send Meta event” step and page events from window.asrTracking.event show up here.</p>;
  return (
    <ul className="divide-y divide-line text-sm">
      {entries.map((e) => (
        <li key={e.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2.5">
          <div className="min-w-0">
            <p className="text-ink">
              <span className="font-medium">{e.eventName}</span>
              <span className="text-muted">
                {" "}· {SOURCE[e.source] ?? e.source}
                {datasets && e.datasetId && datasets[e.datasetId] ? ` · ${datasets[e.datasetId]}` : ""}
                {e.matchKeys.length ? ` · matched on ${e.matchKeys.join(", ")}` : ""}
              </span>
            </p>
            {e.error ? <p className="mt-0.5 text-xs text-muted">{e.error}</p> : null}
            <p className="mt-0.5 text-xs text-muted">
              <time dateTime={e.createdAt.toISOString()}>{zoneTime(e.createdAt, timeZone, SHORT_TIME)}</time>
              {e.eventId ? ` · event id ${e.eventId.length > 48 ? `${e.eventId.slice(0, 48)}…` : e.eventId}` : ""}
              {e.fbtraceId ? ` · fbtrace ${e.fbtraceId}` : ""}
              {showContact && e.contactId ? (
                <>
                  {" · "}
                  <Link href={`/s/${subAccountId}/contacts/${e.contactId}`} className="hover:text-ink hover:underline">contact</Link>
                </>
              ) : null}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {e.test ? <Badge tone="neutral">Test mode</Badge> : null}
            <Badge tone={TONE[e.status]}>{e.status}</Badge>
          </div>
        </li>
      ))}
    </ul>
  );
}
