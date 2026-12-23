/**
 * Filters on the deals board and list (docs/CONTACTS.md "Deal filters"), like GoHighLevel's opportunity filters:
 * owner, the contact's tag, source and value range (when it was added is in the address: getBoard's `added`). They narrow the deals already on screen
 * (the pipeline and status), so the stage totals and the count follow them. Browser-safe: no database imports.
 */

export type DealFilter = {
  /** An owner's name, or "none" for deals without one. */
  owner?: string;
  /** One of the contact's tags (any case). */
  tag?: string;
  /** The contact's source, or "none". */
  source?: string;
  minValue?: number;
  maxValue?: number;
};

type FilterableDeal = {
  ownerName: string | null;
  tags: string[];
  source: string | null;
  value: number;
};

/** How many filters are set (for the "Filters (2)" button). */
export function dealFilterCount(f: DealFilter): number {
  return [f.owner, f.tag, f.source, f.minValue, f.maxValue].filter((v) => v !== undefined && v !== "").length;
}

/** Whether a deal passes every filter that's set. */
export function dealMatches(d: FilterableDeal, f: DealFilter): boolean {
  if (f.owner) {
    if (f.owner === "none" ? d.ownerName !== null : d.ownerName !== f.owner) return false;
  }
  if (f.tag) {
    const t = f.tag.toLowerCase();
    if (!d.tags.some((x) => x.toLowerCase() === t)) return false;
  }
  if (f.source) {
    if (f.source === "none" ? Boolean(d.source) : d.source !== f.source) return false;
  }
  if (f.minValue !== undefined && d.value < f.minValue) return false;
  if (f.maxValue !== undefined && d.value > f.maxValue) return false;
  return true;
}

/** Stages with only the matching deals, their totals recounted. Returns the same stages when no filter is set. */
export function filterStages<D extends FilterableDeal, S extends { total: number; opportunities: D[] }>(stages: S[], f: DealFilter): S[] {
  if (dealFilterCount(f) === 0) return stages;
  return stages.map((s) => {
    const opportunities = s.opportunities.filter((d) => dealMatches(d, f));
    return { ...s, opportunities, total: opportunities.reduce((sum, d) => sum + d.value, 0) };
  });
}

/** The choices the filters offer, from the deals on screen: owners, tags and sources, sorted, each once. */
export function dealFilterOptions(stages: { opportunities: FilterableDeal[] }[]) {
  const owners = new Set<string>();
  const tags = new Map<string, string>();
  const sources = new Set<string>();
  let noOwner = false;
  let noSource = false;
  for (const s of stages)
    for (const d of s.opportunities) {
      if (d.ownerName) owners.add(d.ownerName);
      else noOwner = true;
      for (const t of d.tags) if (!tags.has(t.toLowerCase())) tags.set(t.toLowerCase(), t);
      if (d.source) sources.add(d.source);
      else noSource = true;
    }
  const sort = (a: string, b: string) => a.localeCompare(b);
  return { owners: [...owners].sort(sort), noOwner, tags: [...tags.values()].sort(sort), sources: [...sources].sort(sort), noSource };
}
