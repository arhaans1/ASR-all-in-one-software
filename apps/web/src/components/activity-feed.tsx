import type { AuditEntry } from "@asr/core";
import { History } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { zoneTime } from "@/lib/zone-time";
import { Avatar, EmptyState } from "./ui";

/** A timeline of audit entries. `olderHref` links to the next page when there may be more. */
export function ActivityFeed({
  entries,
  showClient = false,
  olderHref,
  compact = false,
  timeZone,
}: {
  entries: AuditEntry[];
  showClient?: boolean;
  olderHref?: string | null;
  compact?: boolean;
  /** The account's time zone (agency pages: the default, India). */
  timeZone?: string | null;
}) {
  if (entries.length === 0) {
    return compact ? (
      <p className="text-sm text-muted">No activity yet.</p>
    ) : (
      <EmptyState icon={History} title="No activity yet">
        Changes people make will show up here.
      </EmptyState>
    );
  }
  return (
    <div>
      <ol className="space-y-4">
        {entries.map((e) => {
          const who = e.impersonatorName ? `${e.impersonatorName} (logged in as ${e.actorName ?? "someone"})` : (e.actorName ?? "System");
          return (
            <li key={e.id} className="flex gap-3">
              <Avatar name={who} size="sm" />
              <div className="min-w-0 flex-1 text-sm">
                <p className="text-ink">
                  <span className="font-medium">{who}</span> {e.summary}
                  {e.label ? <span className="font-medium"> {e.label}</span> : null}
                  {e.changed.length ? <span className="text-muted"> ({e.changed.slice(0, 4).join(", ")}{e.changed.length > 4 ? "…" : ""})</span> : null}
                </p>
                <p className="text-xs text-muted">
                  <time dateTime={e.at.toISOString()}>{zoneTime(e.at, timeZone)}</time>
                  {showClient && e.subAccountName ? ` · ${e.subAccountName}` : ""}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
      {olderHref ? (
        <Link href={olderHref} className="mt-6 inline-block text-sm font-medium text-brand hover:underline">
          Older activity →
        </Link>
      ) : null}
    </div>
  );
}

/** Parses the `before` search param used for paging: the last entry's id (or a date, from older links). */
export function parseBefore(value: string | string[] | undefined): Date | string | undefined {
  if (typeof value !== "string") return undefined;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return value;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}
