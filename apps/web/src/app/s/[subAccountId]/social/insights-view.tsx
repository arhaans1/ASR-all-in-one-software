import type { SocialInsights } from "@asr/db";

const nf = new Intl.NumberFormat("en-IN");
export const fmtCount = (n: number | null | undefined) => (typeof n === "number" ? nf.format(n) : "–");

/** The numbers Meta shared for one published post (null: not available for this post or this API version). */
export const INSIGHT_FIELDS: { key: keyof SocialInsights & string; label: string }[] = [
  { key: "reach", label: "Reach" },
  { key: "impressions", label: "Impressions" },
  { key: "engagement", label: "Engagement" },
  { key: "likes", label: "Likes" },
  { key: "comments", label: "Comments" },
  { key: "shares", label: "Shares" },
  { key: "saves", label: "Saves" },
  { key: "clicks", label: "Clicks" },
];

export function InsightStats({ insights }: { insights: SocialInsights | null }) {
  if (!insights) return <p className="text-xs text-muted">Numbers appear within an hour of posting.</p>;
  const shown = INSIGHT_FIELDS.filter((f) => typeof insights[f.key] === "number");
  return (
    <div className="space-y-1">
      {shown.length ? (
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {shown.map((f) => (
            <div key={f.key} className="rounded-lg bg-surface-muted px-3 py-2">
              <dt className="text-xs text-muted">{f.label}</dt>
              <dd className="text-sm font-semibold tabular-nums text-ink">{fmtCount(insights[f.key] as number)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-xs text-muted">Meta hasn&apos;t shared numbers for this post yet.</p>
      )}
      {insights.error ? <p className="text-xs text-warning">Last refresh didn&apos;t work: {insights.error}</p> : null}
    </div>
  );
}
