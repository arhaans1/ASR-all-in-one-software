"use client";

import {
  buildUrlTags,
  CALL_TO_ACTIONS,
  checkLaunchInput,
  CONVERSION_EVENTS,
  CREATIVE_FEATURES,
  creativeFeatureOn,
  EU_COUNTRIES,
  LAUNCH_OBJECTIVES,
  OBJECTIVE_GOALS,
  PIXEL_GOALS,
  PLACEMENT_PLATFORMS,
  placementProblems,
  SPECIAL_AD_CATEGORIES,
  URL_MACROS,
  VIDEO_ONLY_POSITIONS,
  type LaunchObjective,
  type MetaLaunchInput,
  type PlacementPlatform,
} from "@asr/core/meta-ads-launch-spec";
import { Loader2, Rocket, Save, Search, ShieldCheck, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Card, CardBody, CardHeader, Checkbox, cn, Input, Label, Select, Textarea } from "@/components/ui";
import { builderDataAction, checkPlacementsAction, launchAction, saveLaunchDraftAction, searchLocationsAction, searchTargetingAction, type BuilderData } from "../actions";

type Input = MetaLaunchInput;
type Adset = Input["adset"];
type Ad = Input["ad"];
type Placements = { mode: "automatic" | "manual"; positions: Partial<Record<PlacementPlatform, string[]>>; devices: ("mobile" | "desktop")[] };
type Loc = { key: string; name: string; type: "country" | "region" | "city"; countryCode: string | null; label: string };

const toLocal = (iso: string | null | undefined) => (iso ? new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "");
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);
const AGES = Array.from({ length: 53 }, (_, i) => i + 13);

export function LaunchBuilder({ subAccountId, initial, id, adAccountId = null }: { subAccountId: string; initial: Input; id: string | null; /** The linked ad account to launch in (null: the first linked). */ adAccountId?: string | null }) {
  const router = useRouter();
  const [v, setV] = useState<Input>(initial);
  const [act, setAct] = useState<string | null>(adAccountId);
  const [data, setData] = useState<BuilderData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [metaCheck, setMetaCheck] = useState<{ unavailable: string[]; recommendations: string[] } | null | "none">(null);

  useEffect(() => {
    setData(null);
    void builderDataAction(subAccountId, act).then((r) => {
      if (!r.ok) return setLoadError(r.error);
      setData(r.data);
      setV((cur) =>
        cur.identity.pageId || !r.data.identity.pageId
          ? cur
          : { ...cur, identity: { pageId: r.data.identity.pageId!, pageName: r.data.identity.pageName ?? "", instagramUserId: r.data.identity.instagramUserId, instagramUsername: r.data.identity.instagramUsername } },
      );
    });
  }, [subAccountId, act]);

  /** Another ad account: its own Pages, Instagram accounts and pixels load, so the old picks are cleared. */
  const current = act ?? data?.adAccountId ?? null;
  const switchAccount = (next: string) => {
    if (next === current) return;
    setV((cur) => ({ ...cur, identity: { pageId: "", pageName: "", instagramUserId: null, instagramUsername: null }, adset: { ...cur.adset, pixelId: null } }));
    setMetaCheck(null);
    setAct(next);
  };

  const set = <K extends keyof Input>(k: K, patch: Partial<Input[K]>) => setV((cur) => ({ ...cur, [k]: { ...(cur[k] as object), ...patch } }));
  const adset = v.adset as Required<Adset>;
  const ad = v.ad as Required<Ad>;
  const checked = useMemo(() => checkLaunchInput(v), [v]);
  const problems = checked.ok ? [] : checked.problems;
  const currency = data?.account.currency ?? "INR";
  const objective = v.campaign.objective as LaunchObjective;
  const goals = OBJECTIVE_GOALS[objective];
  const eu = (adset.locations?.countries ?? []).some((c) => EU_COUNTRIES.has(c));

  const setObjective = (o: LaunchObjective) => {
    const g = OBJECTIVE_GOALS[o][0]!.id;
    setV((cur) => ({ ...cur, campaign: { ...cur.campaign, objective: o }, adset: { ...cur.adset, optimizationGoal: g, conversionEvent: PIXEL_GOALS.has(g) ? (cur.adset.conversionEvent ?? (o === "OUTCOME_LEADS" ? "LEAD" : "PURCHASE")) : null } }));
  };

  const save = (andLaunch: boolean) =>
    start(async () => {
      const r = await saveLaunchDraftAction(subAccountId, v, id, current);
      if (!r.ok) return void toast.error(r.error);
      if (!andLaunch) {
        toast.success(r.data.problems.length ? "Saved as a draft. Fix the highlighted items before creating it in Meta." : "Saved as a draft.");
        return router.push(`/s/${subAccountId}/meta-ads/launch/${r.data.id}`);
      }
      if (r.data.problems.length) return void toast.error(r.data.problems[0]!);
      const l = await launchAction(subAccountId, r.data.id);
      if (!l.ok) toast.error(l.error);
      else if (l.data.status === "failed") toast.error(l.data.error ?? "Meta refused the campaign.");
      else toast.success(l.data.status === "processing" ? "Uploading the video to Meta…" : "Created in Meta, paused. Check it, then activate.");
      router.push(`/s/${subAccountId}/meta-ads/launch/${r.data.id}`);
    });

  const checkWithMeta = () =>
    start(async () => {
      const r = await checkPlacementsAction(subAccountId, v, current);
      if (!r.ok) return void toast.error(r.error);
      setMetaCheck(r.data ?? "none");
    });

  if (loadError) return <p className="rounded-lg bg-warning/10 p-4 text-sm text-warning">{loadError}</p>;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-6">
        {/* ── Campaign ───────────────────────────────────────────── */}
        <Card>
          <CardHeader title="Campaign" description="What you want, and how much to spend." />
          <CardBody className="space-y-4 text-sm">
            {data && data.adAccounts.length > 1 ? (
              <div>
                <Label htmlFor="c-account">Ad account</Label>
                <Select id="c-account" value={current ?? ""} disabled={pending} onChange={(e) => switchAccount(e.target.value)}>
                  {data.adAccounts.map((a) => (
                    <option key={a.adAccountId} value={a.adAccountId}>
                      {a.name}
                      {a.currency ? ` · ${a.currency}` : ""}
                    </option>
                  ))}
                </Select>
                <p className="mt-1 text-xs text-muted">Pages, Instagram accounts and pixels below are this ad account&apos;s.</p>
              </div>
            ) : null}
            <div>
              <Label htmlFor="c-name">Campaign name</Label>
              <Input id="c-name" value={v.campaign.name} maxLength={200} onChange={(e) => set("campaign", { name: e.target.value })} />
            </div>
            <div>
              <Label>Objective</Label>
              <div className="grid gap-2 sm:grid-cols-2">
                {LAUNCH_OBJECTIVES.map((o) => (
                  <label key={o.id} className={cn("flex cursor-pointer gap-2 rounded-lg border p-3", objective === o.id ? "border-brand bg-brand-soft" : "border-line")}>
                    <input type="radio" name="objective" className="mt-1" checked={objective === o.id} onChange={() => setObjective(o.id)} />
                    <span>
                      <span className="font-medium text-ink">{o.label}</span>
                      <span className="block text-xs text-muted">{o.note}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div>
              <Label hint="declare it if your ads are about any of these">Special ad categories</Label>
              <div className="grid gap-1 sm:grid-cols-2">
                {SPECIAL_AD_CATEGORIES.map((c) => (
                  <Checkbox
                    key={c.id}
                    label={c.label}
                    checked={(v.campaign.specialAdCategories ?? []).includes(c.id)}
                    onChange={(e) => set("campaign", { specialAdCategories: e.target.checked ? [...(v.campaign.specialAdCategories ?? []), c.id] : (v.campaign.specialAdCategories ?? []).filter((x) => x !== c.id) })}
                  />
                ))}
              </div>
              {(v.campaign.specialAdCategories ?? []).length ? (
                <div className="mt-2">
                  <Label htmlFor="c-sac" hint="two-letter codes, comma separated">Countries the ads run in</Label>
                  <Input
                    id="c-sac"
                    value={(v.campaign.specialAdCategoryCountries ?? []).join(", ")}
                    placeholder="IN"
                    onChange={(e) => set("campaign", { specialAdCategoryCountries: e.target.value.toUpperCase().split(/[\s,]+/).filter((x) => /^[A-Z]{2}$/.test(x)) })}
                  />
                </div>
              ) : null}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <Label htmlFor="b-level">Budget</Label>
                <Select id="b-level" value={v.budget.level} onChange={(e) => set("budget", { level: e.target.value as "campaign" | "adset" })}>
                  <option value="campaign">Campaign budget (Advantage+)</option>
                  <option value="adset">Ad set budget</option>
                </Select>
              </div>
              <div>
                <Label htmlFor="b-type">Type</Label>
                <Select id="b-type" value={v.budget.type} onChange={(e) => set("budget", { type: e.target.value as "daily" | "lifetime" })}>
                  <option value="daily">Daily</option>
                  <option value="lifetime">Lifetime</option>
                </Select>
              </div>
              <div>
                <Label htmlFor="b-amt" hint={currency}>Amount</Label>
                <Input id="b-amt" type="number" min={1} step="0.01" value={v.budget.amount || ""} onChange={(e) => set("budget", { amount: Number(e.target.value) })} />
              </div>
            </div>
          </CardBody>
        </Card>

        {/* ── Ad set ─────────────────────────────────────────────── */}
        <Card>
          <CardHeader title="Ad set" description="Who sees it, when, and what Meta optimises for." />
          <CardBody className="space-y-4 text-sm">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="s-name">Ad set name</Label>
                <Input id="s-name" value={adset.name} maxLength={200} onChange={(e) => set("adset", { name: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="s-goal">Performance goal</Label>
                <Select id="s-goal" value={adset.optimizationGoal} onChange={(e) => set("adset", { optimizationGoal: e.target.value })}>
                  {goals.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.label}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            {PIXEL_GOALS.has(adset.optimizationGoal) ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="s-pixel">Pixel (dataset)</Label>
                  <Select id="s-pixel" value={adset.pixelId ?? ""} onChange={(e) => set("adset", { pixelId: e.target.value || null })}>
                    <option value="">Choose…</option>
                    {data?.pixels.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label htmlFor="s-event">Conversion event</Label>
                  <Select id="s-event" value={adset.conversionEvent ?? ""} onChange={(e) => set("adset", { conversionEvent: e.target.value || null })}>
                    <option value="">Choose…</option>
                    {CONVERSION_EVENTS.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.label}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="s-start" hint="empty: as soon as it's active">Start</Label>
                <Input id="s-start" type="datetime-local" value={toLocal(adset.startTime)} onChange={(e) => set("adset", { startTime: fromLocal(e.target.value) })} />
              </div>
              <div>
                <Label htmlFor="s-end" hint={v.budget.type === "lifetime" ? "required" : "optional"}>End</Label>
                <Input id="s-end" type="datetime-local" value={toLocal(adset.endTime)} onChange={(e) => set("adset", { endTime: fromLocal(e.target.value) })} />
              </div>
            </div>
            <LocationPicker subAccountId={subAccountId} adAccountId={current} value={adset.locations} onChange={(locations) => set("adset", { locations })} />
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <Label htmlFor="s-amin">Age from</Label>
                <Select id="s-amin" value={adset.ageMin} onChange={(e) => set("adset", { ageMin: Number(e.target.value) })}>
                  {AGES.filter((a) => a >= 18).map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="s-amax">to</Label>
                <Select id="s-amax" value={adset.ageMax} onChange={(e) => set("adset", { ageMax: Number(e.target.value) })}>
                  {AGES.filter((a) => a >= 18).map((a) => (
                    <option key={a} value={a}>
                      {a === 65 ? "65+" : a}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="s-gender">Gender</Label>
                <Select id="s-gender" value={adset.gender} onChange={(e) => set("adset", { gender: e.target.value as "all" | "male" | "female" })}>
                  <option value="all">All</option>
                  <option value="male">Men</option>
                  <option value="female">Women</option>
                </Select>
              </div>
            </div>
            <InterestPicker subAccountId={subAccountId} adAccountId={current} value={adset.interests ?? []} onChange={(interests) => set("adset", { interests })} />
            <Checkbox
              label="Advantage+ audience: let Meta reach beyond these settings when it's likely to get better results (age from 25 or lower, to 65+)"
              checked={!!adset.advantageAudience}
              onChange={(e) => set("adset", { advantageAudience: e.target.checked, ...(e.target.checked ? { ageMax: 65, ageMin: Math.min(adset.ageMin ?? 18, 25) } : {}) })}
            />
            {eu ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="s-payor">Paid for by (EU)</Label>
                  <Input id="s-payor" value={adset.dsaPayor ?? ""} maxLength={100} onChange={(e) => set("adset", { dsaPayor: e.target.value })} />
                </div>
                <div>
                  <Label htmlFor="s-benef">Beneficiary (EU)</Label>
                  <Input id="s-benef" value={adset.dsaBeneficiary ?? ""} maxLength={100} onChange={(e) => set("adset", { dsaBeneficiary: e.target.value })} />
                </div>
              </div>
            ) : null}
          </CardBody>
        </Card>

        {/* ── Placements ─────────────────────────────────────────── */}
        <Card>
          <CardHeader
            title="Placements"
            description="Where the ad shows."
            actions={
              <Button size="sm" variant="ghost" onClick={checkWithMeta} disabled={pending}>
                <ShieldCheck /> Check with Meta
              </Button>
            }
          />
          <CardBody className="space-y-3 text-sm">
            <PlacementPicker value={adset.placements} format={ad.format} onChange={(placements) => set("adset", { placements })} />
            {metaCheck === "none" ? <p className="text-xs text-muted">Meta couldn&apos;t check these placements right now; they&apos;re checked again when the ad set is created.</p> : null}
            {metaCheck && metaCheck !== "none" ? (
              <div className="space-y-1 text-xs">
                {metaCheck.unavailable.length ? <p className="text-warning">Meta won&apos;t use: {metaCheck.unavailable.join(", ")}.</p> : <p className="text-success">Meta accepts these placements for this goal.</p>}
                {metaCheck.recommendations.map((r) => (
                  <p key={r} className="text-muted">
                    {r}
                  </p>
                ))}
              </div>
            ) : null}
          </CardBody>
        </Card>

        {/* ── Ad ─────────────────────────────────────────────────── */}
        <Card>
          <CardHeader title="Ad" description="Identity, media, text and link." />
          <CardBody className="space-y-4 text-sm">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="a-page">Facebook Page</Label>
                <Select
                  id="a-page"
                  value={v.identity.pageId}
                  onChange={(e) => {
                    const p = data?.pages.find((x) => x.id === e.target.value);
                    set("identity", { pageId: e.target.value, pageName: p?.name ?? "", instagramUserId: p?.instagram?.id ?? null, instagramUsername: p?.instagram?.username ?? null });
                  }}
                >
                  <option value="">Choose…</option>
                  {v.identity.pageId && !data?.pages.some((p) => p.id === v.identity.pageId) ? <option value={v.identity.pageId}>{v.identity.pageName || v.identity.pageId}</option> : null}
                  {data?.pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="a-ig" hint="optional">Instagram account</Label>
                <Select
                  id="a-ig"
                  value={v.identity.instagramUserId ?? ""}
                  onChange={(e) => {
                    const all = [...(data?.pages.map((p) => p.instagram).filter(Boolean) ?? []), ...(data?.instagram ?? [])] as { id: string; username: string | null }[];
                    set("identity", { instagramUserId: e.target.value || null, instagramUsername: all.find((a) => a.id === e.target.value)?.username ?? null });
                  }}
                >
                  <option value="">Use the Facebook Page</option>
                  {[...new Map([...(data?.pages.map((p) => p.instagram).filter(Boolean) ?? []), ...(data?.instagram ?? [])].map((a) => [a!.id, a!])).values()].map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.username ? `@${a.username}` : a.id}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="a-name">Ad name</Label>
                <Input id="a-name" value={ad.name} maxLength={200} onChange={(e) => set("ad", { name: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="a-format">Format</Label>
                <Select id="a-format" value={ad.format} onChange={(e) => set("ad", { format: e.target.value as "image" | "video", mediaPath: "" })}>
                  <option value="image">Single image</option>
                  <option value="video">Single video</option>
                </Select>
              </div>
            </div>
            <MediaChooser data={data} format={ad.format} value={ad.mediaPath} subAccountId={subAccountId} onChange={(mediaPath) => set("ad", { mediaPath })} />
            <div>
              <Label htmlFor="a-text">Primary text</Label>
              <Textarea id="a-text" rows={4} maxLength={2200} value={ad.primaryText} onChange={(e) => set("ad", { primaryText: e.target.value })} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="a-head" hint="optional">Headline</Label>
                <Input id="a-head" maxLength={255} value={ad.headline ?? ""} onChange={(e) => set("ad", { headline: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="a-desc" hint="optional; not shown on Instagram">Description</Label>
                <Input id="a-desc" maxLength={255} value={ad.description ?? ""} onChange={(e) => set("ad", { description: e.target.value })} />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
              <div>
                <Label htmlFor="a-url">Website URL</Label>
                <Input id="a-url" type="url" placeholder="https://" value={ad.url} onChange={(e) => set("ad", { url: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="a-cta">Call to action</Label>
                <Select id="a-cta" value={ad.callToAction} onChange={(e) => set("ad", { callToAction: e.target.value })}>
                  {CALL_TO_ACTIONS.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            <UtmBuilder value={ad.utm} url={ad.url} onChange={(utm) => set("ad", { utm })} />
            <AdvantageCreative value={ad.advantageCreative} format={ad.format} onChange={(advantageCreative) => set("ad", { advantageCreative })} />
          </CardBody>
        </Card>
      </div>

      {/* ── Summary ──────────────────────────────────────────────── */}
      <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
        <Card>
          <CardHeader title="Ready to create?" description={data ? `${data.account.name} · ${currency}` : "Loading the ad account…"} />
          <CardBody className="space-y-3 text-sm">
            {problems.length ? (
              <ul className="list-disc space-y-1 pl-4 text-xs text-warning">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-success">Looks good. It&apos;s created paused: nothing spends until you activate it.</p>
            )}
            <div className="flex flex-col gap-2">
              <Button onClick={() => save(true)} disabled={pending || problems.length > 0 || !data}>
                {pending ? <Loader2 className="animate-spin" /> : <Rocket />} Create in Meta (paused)
              </Button>
              <Button variant="secondary" onClick={() => save(false)} disabled={pending}>
                <Save /> Save draft
              </Button>
            </div>
          </CardBody>
        </Card>
      </aside>
    </div>
  );
}

function Chips<T>({ items, label, onRemove }: { items: T[]; label: (t: T) => string; onRemove: (i: number) => void }) {
  if (!items.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {items.map((t, i) => (
        <span key={`${label(t)}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2 py-0.5 text-xs text-ink">
          {label(t)}
          <button type="button" aria-label={`Remove ${label(t)}`} onClick={() => onRemove(i)} className="text-muted hover:text-danger">
            <X className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

/** Search-as-you-type against an action, with a short pause between keystrokes. */
function useSearch<T>(search: (q: string) => Promise<{ ok: true; data: T[] } | { ok?: false; error: string }>) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<T[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) return setResults([]);
    const timer = setTimeout(() => {
      setBusy(true);
      void search(q).then((r) => {
        setBusy(false);
        if (r.ok) setResults(r.data);
        else toast.error(r.error);
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  return { q, setQ, results, busy, clear: () => (setQ(""), setResults([])) };
}

function LocationPicker({ subAccountId, adAccountId, value, onChange }: { subAccountId: string; adAccountId: string | null; value: Adset["locations"]; onChange: (v: Required<Adset>["locations"]) => void }) {
  const s = useSearch<Loc>((q) => searchLocationsAction(subAccountId, q, adAccountId));
  const loc = { countries: value?.countries ?? [], regions: value?.regions ?? [], cities: value?.cities ?? [] };
  const all = [...loc.countries.map((c) => ({ kind: "countries" as const, label: c })), ...loc.regions.map((r) => ({ kind: "regions" as const, label: r.name })), ...loc.cities.map((c) => ({ kind: "cities" as const, label: `${c.name}${c.radiusKm ? ` +${c.radiusKm} km` : ""}` }))];
  const add = (l: Loc) => {
    if (l.type === "country" && l.countryCode && !loc.countries.includes(l.countryCode)) onChange({ ...loc, countries: [...loc.countries, l.countryCode] });
    if (l.type === "region" && !loc.regions.some((r) => r.key === l.key)) onChange({ ...loc, regions: [...loc.regions, { key: l.key, name: l.label }] });
    if (l.type === "city" && !loc.cities.some((c) => c.key === l.key)) onChange({ ...loc, cities: [...loc.cities, { key: l.key, name: l.label, radiusKm: 25 }] });
    s.clear();
  };
  return (
    <div>
      <Label htmlFor="s-loc">Locations</Label>
      <div className="relative">
        <Search className="absolute top-2.5 left-2.5 size-4 text-muted" />
        <Input id="s-loc" className="pl-8" placeholder="Search countries, states or cities" value={s.q} onChange={(e) => s.setQ(e.target.value)} />
        {s.results.length ? (
          <ul className="absolute z-10 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-line bg-surface shadow-md">
            {s.results.map((l) => (
              <li key={`${l.type}-${l.key}`}>
                <button type="button" className="block w-full px-3 py-1.5 text-left text-sm hover:bg-surface-muted" onClick={() => add(l)}>
                  {l.label} <span className="text-xs text-muted">{l.type}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <Chips
        items={all}
        label={(x) => x.label}
        onRemove={(i) => {
          const x = all[i]!;
          const idx = all.slice(0, i).filter((y) => y.kind === x.kind).length;
          onChange({ ...loc, [x.kind]: (loc[x.kind] as unknown[]).filter((_, j) => j !== idx) } as Required<Adset>["locations"]);
        }}
      />
      {loc.cities.length ? <p className="mt-1 text-xs text-muted">Cities include a 25 km radius.</p> : null}
    </div>
  );
}

function InterestPicker({ subAccountId, adAccountId, value, onChange }: { subAccountId: string; adAccountId: string | null; value: NonNullable<Adset["interests"]>; onChange: (v: NonNullable<Adset["interests"]>) => void }) {
  const s = useSearch<{ id: string; name: string; type: string; path: string[]; audience: number | null }>((q) => searchTargetingAction(subAccountId, q, adAccountId));
  const KNOWN = ["interests", "behaviors", "life_events", "industries", "income", "family_statuses", "user_device", "user_os", "work_employers", "work_positions", "education_schools", "education_majors"];
  return (
    <div>
      <Label htmlFor="s-int" hint="optional">Detailed targeting (interests, behaviours, demographics)</Label>
      <div className="relative">
        <Search className="absolute top-2.5 left-2.5 size-4 text-muted" />
        <Input id="s-int" className="pl-8" placeholder="Search interests" value={s.q} onChange={(e) => s.setQ(e.target.value)} />
        {s.busy ? <Loader2 className="absolute top-2.5 right-2.5 size-4 animate-spin text-muted" /> : null}
        {s.results.length ? (
          <ul className="absolute z-10 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-line bg-surface shadow-md">
            {s.results
              .filter((r) => KNOWN.includes(r.type))
              .map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className="block w-full px-3 py-1.5 text-left text-sm hover:bg-surface-muted"
                    onClick={() => {
                      if (!value.some((x) => x.id === r.id)) onChange([...value, { id: r.id, name: r.name, type: r.type as "interests" }]);
                      s.clear();
                    }}
                  >
                    {r.name} <span className="text-xs text-muted">{r.path.slice(0, -1).join(" › ") || r.type}{r.audience ? ` · up to ${r.audience.toLocaleString("en-IN")}` : ""}</span>
                  </button>
                </li>
              ))}
          </ul>
        ) : null}
      </div>
      <Chips items={value} label={(x) => x.name} onRemove={(i) => onChange(value.filter((_, j) => j !== i))} />
    </div>
  );
}

function PlacementPicker({ value, format, onChange }: { value: Adset["placements"]; format: "image" | "video"; onChange: (v: Required<Adset>["placements"]) => void }) {
  const p: Placements = { mode: value?.mode ?? "automatic", positions: value?.positions ?? {}, devices: value?.devices ?? ["mobile", "desktop"] };
  const issues = placementProblems(p, format);
  const toggle = (platform: PlacementPlatform, pos: string, on: boolean) => {
    const cur = p.positions[platform] ?? [];
    onChange({ ...p, positions: { ...p.positions, [platform]: on ? [...cur, pos] : cur.filter((x) => x !== pos) } });
  };
  const selectAll = () => {
    const positions: Record<string, string[]> = {};
    for (const pl of PLACEMENT_PLATFORMS) positions[pl.id] = pl.positions.filter((x) => !("unsupported" in x) && !(format === "image" && VIDEO_ONLY_POSITIONS.has(`${pl.id}:${x.id}`)) && x.id !== "sponsored_messages").map((x) => x.id);
    onChange({ ...p, positions });
  };
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        {(["automatic", "manual"] as const).map((m) => (
          <label key={m} className={cn("flex cursor-pointer gap-2 rounded-lg border p-3", p.mode === m ? "border-brand bg-brand-soft" : "border-line")}>
            <input type="radio" name="placements" className="mt-1" checked={p.mode === m} onChange={() => onChange({ ...p, mode: m })} />
            <span>
              <span className="font-medium text-ink">{m === "automatic" ? "Advantage+ placements" : "Manual placements"}</span>
              <span className="block text-xs text-muted">{m === "automatic" ? "Meta shows the ad where it's likely to perform best (recommended)." : "Pick exactly where the ad shows."}</span>
            </span>
          </label>
        ))}
      </div>
      {p.mode === "manual" ? (
        <>
          <div className="flex flex-wrap items-center gap-4">
            <span className="text-xs font-medium text-muted">Devices</span>
            {(["mobile", "desktop"] as const).map((d) => (
              <Checkbox key={d} label={d === "mobile" ? "Mobile" : "Desktop"} checked={p.devices.includes(d)} onChange={(e) => onChange({ ...p, devices: e.target.checked ? [...p.devices, d] : p.devices.filter((x) => x !== d) })} />
            ))}
            <Button size="sm" variant="ghost" onClick={selectAll}>
              Select all
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {PLACEMENT_PLATFORMS.map((pl) => (
              <fieldset key={pl.id} className="rounded-lg border border-line p-3">
                <legend className="px-1 text-xs font-semibold text-ink">{pl.label}</legend>
                <div className="space-y-1">
                  {pl.positions.map((pos) => {
                    const unsupported = "unsupported" in pos ? (pos as { unsupported: string }).unsupported : null;
                    const videoOnly = format === "image" && VIDEO_ONLY_POSITIONS.has(`${pl.id}:${pos.id}`);
                    return (
                      <Checkbox
                        key={pos.id}
                        label={
                          <span title={unsupported ?? (videoOnly ? "Video ads only" : undefined)} className={cn(unsupported || videoOnly ? "text-subtle" : "")}>
                            {pos.label}
                            {videoOnly ? " (video only)" : ""}
                          </span>
                        }
                        disabled={!!unsupported || videoOnly}
                        checked={(p.positions[pl.id] ?? []).includes(pos.id)}
                        onChange={(e) => toggle(pl.id, pos.id, e.target.checked)}
                      />
                    );
                  })}
                </div>
              </fieldset>
            ))}
          </div>
          {issues.length ? (
            <ul className="list-disc pl-4 text-xs text-warning">
              {issues.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function MediaChooser({ data, format, value, subAccountId, onChange }: { data: BuilderData | null; format: "image" | "video"; value: string; subAccountId: string; onChange: (path: string) => void }) {
  const items = (data?.media ?? []).filter((m) => (format === "video" ? m.mime.startsWith("video/") : m.mime.startsWith("image/")));
  return (
    <div>
      <Label hint={format === "video" ? "MP4 or MOV from the Library" : "PNG, JPG or WebP from the Library (1080×1080 or larger works best)"}>{format === "video" ? "Video" : "Image"}</Label>
      {!data ? (
        <p className="text-xs text-muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-muted">
          No {format === "video" ? "videos" : "images"} yet.{" "}
          <a href={`/s/${subAccountId}/media`} target="_blank" rel="noreferrer" className="text-brand hover:underline">
            Upload in the Library →
          </a>
        </p>
      ) : (
        <ul className="grid max-h-72 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-5">
          {items.map((m) => (
            <li key={m.id}>
              <button type="button" onClick={() => onChange(m.path)} className={cn("block w-full overflow-hidden rounded-lg border text-left", value === m.path ? "border-brand ring-2 ring-brand" : "border-line hover:border-brand")}>
                {m.mime.startsWith("video/") ? (
                  <video src={m.url} muted preload="metadata" className="aspect-square w-full bg-surface-muted object-cover" />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={m.url} alt={m.name} loading="lazy" className="aspect-square w-full bg-surface-muted object-cover" />
                )}
                <span className="block truncate px-1.5 py-0.5 text-[11px] text-muted">{m.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function UtmBuilder({ value, url, onChange }: { value: Ad["utm"]; url: string; onChange: (v: NonNullable<Ad["utm"]>) => void }) {
  const u = { source: "", medium: "", campaign: "", content: "", term: "", ids: true, extra: [] as { key: string; value: string }[], ...(value ?? {}) };
  const [focus, setFocus] = useState<"source" | "medium" | "campaign" | "content" | "term">("campaign");
  const tags = buildUrlTags(u);
  return (
    <details className="rounded-lg border border-line p-3" open>
      <summary className="cursor-pointer text-sm font-medium text-ink">URL parameters (UTM)</summary>
      <div className="mt-3 space-y-3">
        <div className="grid gap-2 sm:grid-cols-5">
          {(["source", "medium", "campaign", "content", "term"] as const).map((k) => (
            <div key={k}>
              <Label htmlFor={`utm-${k}`}>utm_{k}</Label>
              <Input id={`utm-${k}`} value={u[k]} onFocus={() => setFocus(k)} onChange={(e) => onChange({ ...u, [k]: e.target.value })} />
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">Insert into utm_{focus}:</span>
          {URL_MACROS.map((m) => (
            <button key={m} type="button" className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-[11px] hover:bg-brand-soft" onClick={() => onChange({ ...u, [focus]: `${u[focus]}${m}` })}>
              {m}
            </button>
          ))}
        </div>
        <Checkbox
          label="Add the campaign, ad set and ad ids and names, the placement and the app (Facebook, Instagram…)"
          checked={u.ids !== false}
          onChange={(e) => onChange({ ...u, ids: e.target.checked })}
        />
        {u.extra.map((e, i) => (
          <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2">
            <Input aria-label="Parameter" placeholder="parameter" value={e.key} onChange={(ev) => onChange({ ...u, extra: u.extra.map((x, j) => (j === i ? { ...x, key: ev.target.value } : x)) })} />
            <Input aria-label="Value" placeholder="value" value={e.value} onChange={(ev) => onChange({ ...u, extra: u.extra.map((x, j) => (j === i ? { ...x, value: ev.target.value } : x)) })} />
            <Button size="sm" variant="ghost" aria-label="Remove" onClick={() => onChange({ ...u, extra: u.extra.filter((_, j) => j !== i) })}>
              <X />
            </Button>
          </div>
        ))}
        {u.extra.length < 10 ? (
          <Button size="sm" variant="ghost" onClick={() => onChange({ ...u, extra: [...u.extra, { key: "", value: "" }] })}>
            Add parameter
          </Button>
        ) : null}
        <p className="break-all rounded bg-surface-muted p-2 font-mono text-[11px] text-muted">
          {url || "https://your-site.com"}
          {tags ? `${(url || "").includes("?") ? "&" : "?"}${tags}` : ""}
        </p>
      </div>
    </details>
  );
}

function AdvantageCreative({ value, format, onChange }: { value: Ad["advantageCreative"]; format: "image" | "video"; onChange: (v: NonNullable<Ad["advantageCreative"]>) => void }) {
  const a = { enabled: false, features: {} as Record<string, boolean>, music: false, ...(value ?? {}) };
  const list = CREATIVE_FEATURES.filter((f) => (f.formats as readonly string[]).includes(format));
  return (
    <div className="rounded-lg border border-line p-3">
      <Checkbox
        label={<span className="font-medium text-ink">Advantage+ creative enhancements</span>}
        checked={a.enabled}
        onChange={(e) => onChange({ ...a, enabled: e.target.checked })}
      />
      <p className="mt-1 text-xs text-muted">Meta can adjust your ad per person and placement. Off: every enhancement is explicitly turned off (Meta turns several on by default).</p>
      {a.enabled ? (
        <div className="mt-3 grid gap-1 sm:grid-cols-2">
          {list.map((f) => (
            <Checkbox key={f.key} label={f.label} checked={creativeFeatureOn(a, f.key)} onChange={(e) => onChange({ ...a, features: { ...a.features, [f.key]: e.target.checked } })} />
          ))}
          <Checkbox label="Add music" checked={a.music} onChange={(e) => onChange({ ...a, music: e.target.checked })} />
        </div>
      ) : null}
    </div>
  );
}
