import { canManage, FUNNEL_KINDS, FUNNEL_TEMPLATES, funnelListHealthAll, listFolders, listFunnelCopyTargets, listFunnelsOverview, nextEventStart, pickedDates, type FunnelKind } from "@asr/core";
import { Filter } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/ui";
import { startReport, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";
import { CreateFunnel } from "./create-funnel";
import { FunnelsBrowser, type BrowserFunnel } from "./funnels-browser";

export const metadata = { title: "Funnels" };

/**
 * The Funnels list (docs/FUNNELS.md "Funnels list and folders"; mockup 03): folders, a KPI strip, search, filters, sort,
 * list and grid views. Everything loads once; switching folders, searching and sorting happen in the browser.
 */
export default async function FunnelsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateSearch> }) {
  const { subAccountId } = await params;
  const data = startReport(subAccountId, await searchParams, (range) =>
    asUser(async (tx) => {
      const [list, folders] = await Promise.all([listFunnelsOverview(tx, subAccountId, typeof range === "number" ? { days: range } : { range }), listFolders(tx, subAccountId, "funnel").catch(() => [])]);
      return { list, folders };
    }),
  );
  const ctx = await requireModule(subAccountId, "funnels");
  const { data: { list, folders }, dates } = await data();
  const admin = canManage(ctx.level);
  // Live funnels with a problem (unpublished or placeholder pages, a checkout that can't take payments): a few batched
  // queries for the whole list, in their own transaction so the list still shows if they fail. Only admins can see
  // the connected gateways, so only they get the gateway check.
  const [health, copyTargets] = await Promise.all([
    list.some((f) => f.status === "published")
      ? asUser((tx) => funnelListHealthAll(tx, subAccountId, { gateways: admin })).catch(() => ({}) as Record<string, string[]>)
      : Promise.resolve({} as Record<string, string[]>),
    admin ? asUser((tx) => listFunnelCopyTargets(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId })).catch(() => []) : Promise.resolve([]),
  ]);
  const available = Object.keys(FUNNEL_TEMPLATES) as FunnelKind[];
  const scaffolds = available.filter((k) => !FUNNEL_TEMPLATES[k]?.ready);
  const create = admin ? <CreateFunnel subAccountId={subAccountId} available={available} scaffolds={scaffolds} defaultStart={nextEventStart()} /> : null;
  const rows: BrowserFunnel[] = list.map((f) => ({
    id: f.id,
    name: f.name,
    type: f.type,
    typeLabel: f.typeLabel,
    status: f.status,
    folderId: f.folderId,
    updatedAt: f.updatedAt.toISOString(),
    steps: f.steps,
    firstPageId: f.firstPageId,
    firstSlug: f.firstSlug,
    firstIsHtml: f.firstIsHtml,
    domain: f.domain,
    pages: f.pages,
    visitors: f.visitors,
    optIns: f.optIns,
    sales: f.sales,
    revenue: f.revenue,
    health: health[f.id] ?? null,
  }));
  return (
    <>
      <PageHeader title="Funnels" description="Your funnels, their steps and how they're doing." />
      {list.length === 0 && folders.length === 0 ? (
        <EmptyState icon={Filter} title="No funnels yet" action={create}>
          {admin ? "Create a free webinar funnel to start: registration and thank-you pages, reminders, follow-ups and a pipeline." : "Ask an admin to create one."}
        </EmptyState>
      ) : (
        <FunnelsBrowser
          subAccountId={subAccountId}
          funnels={rows}
          folders={folders.map((f) => ({ id: f.id, name: f.name, count: f.count }))}
          types={Object.entries(FUNNEL_KINDS).map(([key, v]) => ({ key, label: v.label }))}
          admin={admin}
          create={create}
          copyTargets={copyTargets}
          dates={pickedDates(dates)}
        />
      )}
    </>
  );
}
