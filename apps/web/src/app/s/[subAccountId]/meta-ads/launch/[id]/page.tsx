import { adsManagerUrl, getMetaLaunch, labelOf, metaClientForAdAccount, metaLaunchLiveStatus, PLACEMENT_PLATFORMS } from "@asr/core";
import { ExternalLink } from "lucide-react";
import { notFound } from "next/navigation";
import { Badge, ButtonLink, Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asUser } from "@/lib/session";
import { requireLaunchPage } from "../guard";
import { LAUNCH_STATUS } from "../status";
import { LaunchControls } from "./controls";

export const metadata = { title: "Meta campaign" };

const STEPS = [
  { id: "media", label: "Media uploaded" },
  { id: "campaign", label: "Campaign" },
  { id: "adset", label: "Ad set" },
  { id: "creative", label: "Creative" },
  { id: "ad", label: "Ad" },
] as const;

export default async function LaunchDetailPage({ params }: { params: Promise<{ subAccountId: string; id: string }> }) {
  const { subAccountId, id } = await params;
  await requireLaunchPage(subAccountId);
  const launch = await asUser((tx) => getMetaLaunch(tx, subAccountId, id)).catch(() => null);
  if (!launch) notFound();
  const base = `/s/${subAccountId}/meta-ads`;
  const live = launch.ids.campaign
    ? await asUser(async (tx) => {
        const client = await metaClientForAdAccount(tx, subAccountId, launch.adAccountId).catch(() => null);
        return client ? metaLaunchLiveStatus(client, launch).catch(() => null) : null;
      })
    : null;
  const manager = adsManagerUrl(launch.adAccountId, launch.ids.campaign);
  const st = LAUNCH_STATUS[launch.status];
  const done = (step: (typeof STEPS)[number]["id"]) =>
    step === "media" ? !!(launch.ids.imageHash || launch.ids.video) : !!launch.ids[step];
  const p = launch.payload;
  const blame = Array.isArray(launch.errorDetail?.blame) ? (launch.errorDetail.blame as unknown[]).flat(2).filter((x): x is string => typeof x === "string").slice(0, 5) : [];

  return (
    <div className="space-y-6">
      <PageHeader
        title={launch.name}
        description={`${p.campaign.objective.replace("OUTCOME_", "").toLowerCase()} · ${p.budget.type} ${p.budget.level === "campaign" ? "campaign" : "ad set"} budget ${p.budget.amount}`}
        actions={<ButtonLink href={`${base}?tab=campaigns`} variant="ghost">Back to campaigns</ButtonLink>}
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Status" actions={<Badge tone={st.tone}>{st.label}</Badge>} />
            <CardBody className="space-y-4 text-sm">
              <ol className="grid gap-2 sm:grid-cols-5">
                {STEPS.map((s) => (
                  <li key={s.id} className={`rounded-lg border px-3 py-2 text-xs ${done(s.id) ? "border-success/40 bg-success/10 text-success" : launch.status === "failed" && launch.step === s.id ? "border-danger/40 bg-danger/10 text-danger" : "border-line text-muted"}`}>
                    {s.label}
                  </li>
                ))}
              </ol>
              {launch.error ? (
                <div className="space-y-1 rounded-lg bg-danger/10 p-3 text-danger">
                  <p className="font-medium">{launch.error}</p>
                  {blame.length ? <p className="text-xs">Field: {blame.join(", ")}</p> : null}
                  {launch.errorDetail?.fbtraceId ? <p className="text-xs opacity-80">Meta reference (fbtrace_id): {launch.errorDetail.fbtraceId}</p> : null}
                </div>
              ) : null}
              {live ? (
                <dl className="grid gap-2 text-xs sm:grid-cols-3">
                  <div><dt className="text-muted">Campaign in Meta</dt><dd className="font-medium text-ink">{live.campaign ?? "—"}</dd></div>
                  <div><dt className="text-muted">Ad set</dt><dd className="font-medium text-ink">{live.adset ?? "—"}</dd></div>
                  <div><dt className="text-muted">Ad</dt><dd className="font-medium text-ink">{live.ad ?? "—"}</dd></div>
                </dl>
              ) : null}
              {live?.review.length ? (
                <ul className="list-disc pl-4 text-xs text-warning">
                  {live.review.map((r) => <li key={r}>{r}</li>)}
                </ul>
              ) : null}
              {manager ? (
                <a href={manager} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-brand hover:underline">
                  Open in Ads Manager <ExternalLink className="size-3.5" />
                </a>
              ) : null}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Settings" />
            <CardBody className="grid gap-3 text-sm sm:grid-cols-2">
              <Row k="Ad set" v={p.adset.name} />
              <Row k="Ad" v={p.ad.name} />
              <Row k="Page" v={p.identity.pageName || p.identity.pageId} />
              <Row k="Instagram" v={p.identity.instagramUsername ? `@${p.identity.instagramUsername}` : "Facebook Page"} />
              <Row k="Ages" v={`${p.adset.ageMin}–${p.adset.ageMax === 65 ? "65+" : p.adset.ageMax}${p.adset.advantageAudience ? " (Advantage+ audience)" : ""}`} />
              <Row k="Placements" v={p.adset.placements?.mode === "manual" ? "Manual" : "Advantage+"} />
              <Row k="Link" v={p.ad.url} />
              <Row k="Advantage+ creative" v={p.ad.advantageCreative?.enabled ? "On (chosen features)" : "Off"} />
            </CardBody>
          </Card>

          {launch.effectivePlacements ? (
            <Card>
              <CardHeader title="Where Meta will show it" description="The placements Meta accepted for this ad set." />
              <CardBody className="grid gap-3 text-sm sm:grid-cols-2">
                {PLACEMENT_PLATFORMS.map((pl) => {
                  const list = launch.effectivePlacements?.[pl.id] ?? [];
                  return list.length ? (
                    <div key={pl.id}>
                      <p className="text-xs font-semibold text-ink">{pl.label}</p>
                      <p className="text-xs text-muted">{list.map((x) => labelOf(pl.id, x)).join(", ")}</p>
                    </div>
                  ) : null;
                })}
              </CardBody>
            </Card>
          ) : null}
        </div>
        <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
          <LaunchControls subAccountId={subAccountId} launch={launch} />
        </aside>
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string | null | undefined }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted">{k}</p>
      <p className="truncate text-ink">{v || "—"}</p>
    </div>
  );
}
