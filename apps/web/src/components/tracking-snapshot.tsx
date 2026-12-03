import { TRACKING_FIELDS } from "@asr/core/tracking-fields";

/** Where a submission came from in a few words: the latest touch's source / campaign, else the page. */
export function trackingSource(tracking: Record<string, string>, meta: Record<string, string> = {}): string {
  const src = tracking.utm_source ?? meta.utm_source;
  const campaign = tracking.utm_campaign ?? meta.utm_campaign;
  if (src || campaign) return [src, campaign].filter(Boolean).join(" · ");
  if (tracking.fbclid) return "Facebook / Instagram ad";
  if (tracking.gclid) return "Google ad";
  const page = tracking.event_source_url ?? meta.page;
  try {
    return page ? new URL(page).pathname : "";
  } catch {
    return "";
  }
}

/** A submission's tracking snapshot (TRACKING_FIELDS order and labels), opened on demand. */
export function TrackingSnapshot({ tracking }: { tracking: Record<string, string> }) {
  const rows = TRACKING_FIELDS.filter((f) => tracking[f.key]);
  if (!rows.length) return <span className="text-xs text-muted">—</span>;
  return (
    <details className="text-xs" data-testid="tracking-snapshot">
      <summary className="cursor-pointer text-brand">Tracking ({rows.length})</summary>
      <dl className="mt-2 grid max-w-md grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        {rows.map((f) => (
          <div key={f.key} className="contents">
            <dt className="text-muted">{f.label}</dt>
            <dd className="break-all text-ink">{tracking[f.key]}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
