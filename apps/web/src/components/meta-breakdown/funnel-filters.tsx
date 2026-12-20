"use client";

import { useRouter } from "next/navigation";
import { useHref } from "@/components/ads-funnel/controls";
import { Select } from "@/components/ui";

type Option = { id: string; name: string; parent: string | null };

/** The funnel's filters: campaign → ad set → ad, and the pipeline whose stages are shown (`?campaign=&adset=&ad=&pipeline=`). */
export function FunnelFilters({
  campaigns,
  adsets,
  ads,
  campaign,
  adset,
  ad,
  pipelines,
  pipeline,
}: {
  campaigns: Option[];
  adsets: Option[];
  ads: Option[];
  campaign: string | null;
  adset: string | null;
  ad: string | null;
  pipelines: { id: string; name: string }[];
  /** The pipeline shown, or "all". */
  pipeline: string;
}) {
  const href = useHref();
  const router = useRouter();
  const go = (set: Record<string, string | null>) => router.push(href(set), { scroll: false });
  const shownAdsets = campaign ? adsets.filter((a) => a.parent === campaign) : adsets;
  const shownAds = adset ? ads.filter((a) => a.parent === adset) : campaign ? ads.filter((a) => shownAdsets.some((s) => s.id === a.parent)) : ads;
  const cls = "h-8 w-full min-w-0 py-0 text-xs sm:w-48";
  return (
    <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-end print:hidden" data-funnel-filters="">
      <label className="grid gap-1 text-xs font-medium text-muted">
        Campaign
        <Select value={campaign ?? ""} onChange={(e) => go({ campaign: e.target.value || null, adset: null, ad: null })} className={cls} data-funnel-filter="campaign">
          <option value="">All campaigns</option>
          {campaigns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </label>
      <label className="grid gap-1 text-xs font-medium text-muted">
        Ad set
        <Select value={adset ?? ""} onChange={(e) => go({ adset: e.target.value || null, ad: null })} className={cls} data-funnel-filter="adset">
          <option value="">All ad sets</option>
          {shownAdsets.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      </label>
      <label className="grid gap-1 text-xs font-medium text-muted">
        Ad
        <Select value={ad ?? ""} onChange={(e) => go({ ad: e.target.value || null })} className={cls} data-funnel-filter="ad">
          <option value="">All ads</option>
          {shownAds.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      </label>
      <label className="grid gap-1 text-xs font-medium text-muted">
        Pipeline
        <Select value={pipeline} onChange={(e) => go({ pipeline: e.target.value || null })} className={cls} data-funnel-filter="pipeline">
          {pipelines.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value="all">All pipelines (no stages)</option>
        </Select>
      </label>
      {campaign || adset || ad ? (
        <button type="button" onClick={() => go({ campaign: null, adset: null, ad: null })} className="h-8 justify-self-start rounded-full border border-line px-3 text-xs text-muted hover:text-ink" data-clear-filter="">
          Clear filter
        </button>
      ) : null}
    </div>
  );
}
