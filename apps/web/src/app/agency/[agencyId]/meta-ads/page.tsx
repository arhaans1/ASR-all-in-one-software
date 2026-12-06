import {
  configFromLink,
  getSubAccountAccess,
  listAgencyMetaLinks,
  listMetaLaunches,
  listSubAccounts,
  metaClientState,
  metaConnectionStatus,
  PRESETS,
  selectionFrom,
  type MetaClientState,
} from "@asr/core";
import { ExternalLink, Megaphone, Plus, Settings2, Target } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, ButtonLink, buttonClass, Card, CardBody, CardHeader, cn, EmptyState, Field, PageHeader, table } from "@/components/ui";
import { asUser, requireAgency, startLoading } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { AdsDashboard, DashboardSkeleton } from "@/app/s/[subAccountId]/meta-ads/dashboard";
import { LAUNCH_STATUS } from "@/app/s/[subAccountId]/meta-ads/launch/status";
import { removeAgencyMetaAction, saveAgencyMetaAction } from "./actions";
import { LinkClientAccount } from "./link-row";

export const metadata = { title: "Meta Ads" };

const DOT: Record<MetaClientState, string> = { linked: "bg-success", not_linked: "bg-line-strong", token_issue: "bg-warning" };
const STATE_LABEL: Record<MetaClientState, string> = { linked: "Linked", not_linked: "Not linked", token_issue: "Connection problem" };

type Search = { client?: string; range?: string; since?: string; until?: string; tab?: string };

/**
 * The agency's Meta Ads view (docs/META_ADS.md "Agency view"): every client account on the left with its status,
 * the selected client's full dashboard on the right (one client at a time, so only one report is read from Meta),
 * with the app's own leads, sales and revenue next to Meta's spend, and its campaigns.
 */
export default async function AgencyMetaAdsPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<Search> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  // Started while the access check runs (RLS applies).
  const load = startLoading(
    asUser((tx) => Promise.all([metaConnectionStatus(tx, agencyId), listSubAccounts(tx, agencyId), listAgencyMetaLinks(tx, agencyId)])),
  );
  const ctx = await requireAgency(agencyId);
  const owner = ctx.role !== "staff";
  const [status, subs, links] = await load();
  const now = new Date();
  const rows = subs.map((s) => {
    const link = links.find((l) => l.subAccountId === s.id) ?? null;
    return { sub: s, link, ...metaClientState(link, Boolean(status), now) };
  });
  // The selected client: from the address, else the first linked one, else the first.
  const selected = rows.find((r) => r.sub.id === sp.client) ?? rows.find((r) => r.state === "linked") ?? rows.find((r) => r.link?.adAccountId) ?? rows[0] ?? null;
  const selection = selectionFrom(sp);
  const tab = sp.tab === "campaigns" ? "campaigns" : "dashboard";
  const base = `/agency/${agencyId}/meta-ads`;
  /** Links keep the client, tab and dates unless one of them changes. */
  const hrefFor = (o: { client?: string; tab?: string; range?: string }) => {
    const q = new URLSearchParams();
    const client = o.client ?? selected?.sub.id;
    if (client) q.set("client", client);
    if ((o.tab ?? tab) === "campaigns") q.set("tab", "campaigns");
    if (o.range) q.set("range", o.range);
    else if (selection.preset !== "custom") q.set("range", selection.preset);
    else q.set("since", selection.since), q.set("until", selection.until);
    return `${base}?${q.toString()}`;
  };

  // The selected client's access (Meta Ads module, launch permission) and, on the Campaigns tab, its campaigns.
  const [access, launches] = selected
    ? await asUser((tx) =>
        Promise.all([getSubAccountAccess(tx, ctx.userId, selected.sub.id), tab === "campaigns" ? listMetaLaunches(tx, selected.sub.id) : Promise.resolve(null)]),
      )
    : [null, null];
  const canView = !!access && (access.level === "platform_admin" || access.modules.includes("meta_ads"));
  const canLaunch = !!access && (access.level === "platform_admin" || access.permissions.includes("meta_ads.launch"));
  const config = selected?.link ? configFromLink(selected.link) : null;
  const linked = rows.filter((r) => r.state === "linked").length;

  const connection = (
    <details className="group" open={!status}>
      <summary className={cn(buttonClass("secondary", "sm"), "cursor-pointer list-none")}>
        <Settings2 /> Connection{status ? ` · token …${status.tokenHint}` : ": not connected"}
      </summary>
      <Card className="mt-3 max-w-xl">
        <CardHeader title="Agency connection" description="Read-only Facebook and Instagram reporting through your own Meta Business system user. Free; nothing is changed in any ad account." />
        <CardBody className="space-y-3 text-sm">
          {owner ? (
            <ActionForm action={saveAgencyMetaAction.bind(null, agencyId)} className="space-y-3">
              <Field label={status ? "Replace token" : "System user access token"} name="token" type="password" required autoComplete="off" hint="ads_read" />
              <Field label="App secret" name="appSecret" type="password" autoComplete="off" hint="only if your Meta app requires it" />
              <p className="text-xs text-muted">Meta Business Settings → System users → Add → Assign assets: the clients' ad accounts (View performance) → Generate new token with ads_read.</p>
              <SubmitButton size="sm">Check and save</SubmitButton>
            </ActionForm>
          ) : (
            <p className="text-muted">Only the agency owner can change the connection.</p>
          )}
          {owner && status ? (
            <ActionForm action={removeAgencyMetaAction.bind(null, agencyId)}>
              <SubmitButton variant="ghost" size="sm" className="text-danger">Disconnect</SubmitButton>
            </ActionForm>
          ) : null}
        </CardBody>
      </Card>
    </details>
  );

  return (
    <>
      <PageHeader
        title="Meta Ads"
        description={`${linked} of ${rows.length} client account${rows.length === 1 ? "" : "s"} linked. Pick a client to see their ads next to the leads and sales recorded here.`}
      />
      <div className="mb-6">{connection}</div>
      {rows.length === 0 ? (
        <EmptyState icon={Target} title="No client accounts yet">Create a client account first, then link its Meta ad account here.</EmptyState>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,260px)_minmax(0,1fr)]">
          <nav aria-label="Client accounts" className="h-fit rounded-xl border border-line bg-surface p-1.5 lg:sticky lg:top-4">
            <ul className="max-h-[70vh] space-y-0.5 overflow-y-auto">
              {rows.map((r) => (
                <li key={r.sub.id}>
                  <Link
                    href={hrefFor({ client: r.sub.id })}
                    aria-current={selected?.sub.id === r.sub.id ? "page" : undefined}
                    className={cn("flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-sm", selected?.sub.id === r.sub.id ? "bg-brand-soft text-ink" : "text-ink hover:bg-surface-muted")}
                  >
                    <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", DOT[r.state])} aria-hidden />
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{r.sub.name}</span>
                      <span className="block truncate text-xs text-muted">
                        <span className="sr-only">{STATE_LABEL[r.state]}: </span>
                        {r.link?.adAccountId ? (r.link.accountName ?? r.link.adAccountId) : r.note}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          {selected ? (
            <section aria-label={selected.sub.name} className="min-w-0">
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="truncate text-lg font-semibold text-ink">{selected.sub.name}</h2>
                  <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
                    <Badge tone={selected.state === "linked" ? "success" : selected.state === "token_issue" ? "warning" : "neutral"}>{STATE_LABEL[selected.state]}</Badge>
                    {selected.link?.adAccountId ? (selected.link.accountName ?? selected.link.adAccountId) : null}
                    <span>· {selected.note}</span>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {status && !selected.link?.tokenHint && owner ? <LinkClientAccount agencyId={agencyId} subAccountId={selected.sub.id} current={selected.link?.adAccountId ?? null} /> : null}
                  {canView ? (
                    <Link href={`/s/${selected.sub.id}/meta-ads`} className={buttonClass("ghost", "sm")}>
                      Open in the account <ExternalLink />
                    </Link>
                  ) : null}
                  {canLaunch && config ? (
                    <ButtonLink href={`/s/${selected.sub.id}/meta-ads/launch/new`} size="sm">
                      <Plus /> New campaign
                    </ButtonLink>
                  ) : null}
                </div>
              </div>

              {!canView ? (
                <EmptyState icon={Target} title="Meta Ads isn't open to you in this account">Ask the agency owner to give you the Meta Ads module in this client account.</EmptyState>
              ) : !config ? (
                <EmptyState icon={Target} title="No ad account linked yet">
                  {status ? "Link one of your agency's ad accounts with the button above, or connect the client's own Meta in their Meta Ads settings." : "Connect your agency's Meta token (Connection, above), then link an ad account."}
                </EmptyState>
              ) : (
                <>
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <nav className="inline-flex rounded-lg bg-surface-muted p-1 text-sm font-medium" aria-label="Meta Ads">
                      {(
                        [
                          ["dashboard", "Dashboard"],
                          ["campaigns", "Campaigns"],
                        ] as const
                      ).map(([key, label]) => (
                        <Link key={key} href={hrefFor({ tab: key })} aria-current={tab === key ? "page" : undefined} className={cn("rounded-md px-3 py-1", tab === key ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}>
                          {label}
                        </Link>
                      ))}
                    </nav>
                    {tab === "dashboard" ? (
                      <nav className="flex flex-wrap gap-1.5" aria-label="Date range">
                        {PRESETS.map((p) => (
                          <Link
                            key={p.id}
                            href={hrefFor({ range: p.id })}
                            aria-current={selection.preset === p.id ? "page" : undefined}
                            className={cn("rounded-full border px-3 py-1 text-xs font-medium", selection.preset === p.id ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink")}
                          >
                            {p.label}
                          </Link>
                        ))}
                      </nav>
                    ) : null}
                  </div>
                  {tab === "dashboard" ? (
                    <Suspense key={`${selected.sub.id}:${JSON.stringify(selection)}`} fallback={<DashboardSkeleton />}>
                      <AdsDashboard subAccountId={selected.sub.id} config={config} selection={selection} audience="team" timeZone={selected.sub.timezone} appResults />
                    </Suspense>
                  ) : !launches?.length ? (
                    <EmptyState icon={Megaphone} title="No campaigns yet">
                      {canLaunch ? "Build a campaign with New campaign. It's created in Meta paused; nothing spends until someone activates it." : "Campaigns made from the app show here."}
                    </EmptyState>
                  ) : (
                    <div className={table.wrap}>
                      <table className={table.table}>
                        <thead className={table.head}>
                          <tr>
                            <th className={table.th}>Campaign</th>
                            <th className={table.th}>Status</th>
                            <th className={table.th}>Objective</th>
                            <th className={table.th}>Updated</th>
                          </tr>
                        </thead>
                        <tbody>
                          {launches.map((l) => (
                            <tr key={l.id} className={table.row}>
                              <td className={table.td}>
                                <Link href={`/s/${selected.sub.id}/meta-ads/launch/${l.id}`} className="font-medium text-ink hover:text-brand">
                                  {l.name}
                                </Link>
                                {l.error ? <span className="block max-w-md truncate text-xs text-danger">{l.error}</span> : null}
                              </td>
                              <td className={table.td}>
                                <Badge tone={LAUNCH_STATUS[l.status].tone}>{LAUNCH_STATUS[l.status].label}</Badge>
                              </td>
                              <td className={`${table.td} text-muted`}>{String(l.payload.campaign?.objective ?? "").replace("OUTCOME_", "").toLowerCase()}</td>
                              <td className={`${table.td} text-muted`}>{zoneTime(l.updatedAt, selected.sub.timezone)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </section>
          ) : null}
        </div>
      )}
    </>
  );
}
