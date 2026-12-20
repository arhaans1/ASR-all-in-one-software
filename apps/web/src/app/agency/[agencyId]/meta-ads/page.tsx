import {
  attributionModel,
  canConnectAgencyMeta,
  configFromAccount,
  getSubAccountAccess,
  listAgencyMetaAdAccounts,
  listAgencyMetaLinks,
  listMetaLaunches,
  listSubAccounts,
  metaClientState,
  metaAdsLoginEnabled,
  metaConnectionStatus,
  PRESETS,
  selectionFrom,
  type MetaClientState,
} from "@asr/core";
import { ExternalLink, Megaphone, Plus, Settings2, Target } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { SetupSteps } from "@/components/setup-steps";
import { ClientSwitcher } from "@/components/client-switcher";
import { Suspense } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConnectButton } from "@/components/connect-button";
import { Badge, ButtonLink, buttonClass, Card, CardBody, CardHeader, cn, EmptyState, Field, PageHeader, table } from "@/components/ui";
import { asUser, startLoading, requireAgencySection } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { AdsDashboard, DashboardSkeleton } from "@/app/s/[subAccountId]/meta-ads/dashboard";
import { CustomRange } from "@/components/ads-funnel/controls";
import { refreshMetaInsights } from "@/lib/ads-funnel";
import { BreakdownSkeleton, BreakdownTabs, breakdownHref, breakdownParams, MetaBreakdownView } from "@/components/meta-breakdown/view";
import { loadMetaView, MetaViews } from "@/components/meta-breakdown/views";
import { FunnelSkeleton, MetaFunnelView } from "@/components/meta-breakdown/funnel";
import { LAUNCH_STATUS } from "@/app/s/[subAccountId]/meta-ads/launch/status";
import { removeAgencyMetaAction, removeClientConnectionAction, saveAgencyMetaAction } from "./actions";
import { AccountFilter } from "@/app/s/[subAccountId]/meta-ads/account-filter";
import { LinkClientAccount, UnlinkClientAccount } from "./link-row";
import { AllClientsSummary, SUMMARY_SORTS, type SummarySort } from "./summary";

export const metadata = { title: "Meta Ads" };

const DOT: Record<MetaClientState, string> = { linked: "bg-success", not_linked: "bg-line-strong", token_issue: "bg-warning" };
const STATE_LABEL: Record<MetaClientState, string> = { linked: "Linked", not_linked: "Not linked", token_issue: "Connection problem" };

type Search = { client?: string; account?: string; range?: string; since?: string; until?: string; tab?: string; sort?: string; connect?: string; accounts?: string; msg?: string; touch?: string; level?: string; campaign?: string; adset?: string; ad?: string; pipeline?: string; q?: string; status?: string; view?: string; cards?: string; cols?: string };

/** What staff without "Connect Meta and link ad accounts" see instead of the connection's controls. */
const ASK_FOR_CONNECT = "Ask your agency owner for the Connect Meta permission.";

/**
 * The agency's Meta Ads view (docs/META_ADS.md "Agency view"): every client account on the left with its status,
 * the selected client's full dashboard on the right (one client at a time: its ad accounts added up, or one picked),
 * with the app's own leads, sales and revenue next to Meta's spend, and its campaigns. "All clients" (client=all) is
 * a summary of every client's spend, results, leads, sales and ROAS for the same dates.
 */
export default async function AgencyMetaAdsPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<Search> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  // Started while the access check runs (RLS applies).
  const load = startLoading(
    asUser((tx) => Promise.all([metaConnectionStatus(tx, agencyId), listSubAccounts(tx, agencyId), listAgencyMetaLinks(tx, agencyId), listAgencyMetaAdAccounts(tx, agencyId)])),
  );
  const ctx = await requireAgencySection(agencyId, "meta_ads");
  // The agency's owners and roles with "Connect Meta and link ad accounts" (docs/META_ADS.md "Agency view").
  const canConnect = canConnectAgencyMeta(ctx);
  const loginEnabled = metaAdsLoginEnabled();
  const [status, subs, links, allAccounts] = await load();
  const now = new Date();
  // A Facebook Login token lasts about 60 days: warn in its last 10.
  const expiresSoon = !!status?.tokenExpiresAt && status.tokenExpiresAt.getTime() - now.getTime() < 10 * 86_400_000;
  const notice =
    sp.connect === "ok"
      ? { tone: "success", text: `Connected with Facebook. It can see ${sp.accounts ?? "0"} ad account(s); link them to clients below.` }
      : sp.connect === "error"
        ? { tone: "danger", text: sp.msg ? sp.msg.slice(0, 200) : "Couldn't connect with Facebook. Try again." }
        : sp.connect === "cancelled"
          ? { tone: "warning", text: "Facebook Login was cancelled." }
          : null;
  const nameOf = (a: { accountName: string | null; adAccountId: string }) => a.accountName ?? a.adAccountId;
  const rows = subs.map((s) => {
    const link = links.find((l) => l.subAccountId === s.id) ?? null;
    const accounts = allAccounts.filter((a) => a.subAccountId === s.id);
    const summary = accounts.length > 1 ? `${accounts.length} ad accounts` : accounts[0] ? nameOf(accounts[0]) : null;
    return { sub: s, link, accounts, summary, ...metaClientState(link, Boolean(status), now, accounts) };
  });
  const all = sp.client === "all" && rows.length > 0;
  const sort: SummarySort = (SUMMARY_SORTS as readonly string[]).includes(sp.sort ?? "") ? (sp.sort as SummarySort) : "spend";
  // The selected client: from the address, else the first linked one, else the first (none on "All clients").
  const selected = all ? null : rows.find((r) => r.sub.id === sp.client) ?? rows.find((r) => r.state === "linked") ?? rows.find((r) => r.accounts.length) ?? rows[0] ?? null;
  const selection = selectionFrom(sp);
  const touch = attributionModel(sp.touch);
  const tab = sp.tab === "campaigns" ? "campaigns" : "dashboard";
  const base = `/agency/${agencyId}/meta-ads`;
  /** Links keep the client, tab and dates unless one of them changes. */
  const picked = selected?.accounts.find((a) => a.id === sp.account) ?? null;
  const hrefFor = (o: { client?: string; tab?: string; range?: string; account?: string | null; sort?: SummarySort }) => {
    const q = new URLSearchParams();
    const client = o.client ?? (all ? "all" : selected?.sub.id);
    if (client) q.set("client", client);
    if (client === "all" && (o.sort ?? sort) !== "spend") q.set("sort", o.sort ?? sort);
    // The account filter belongs to the selected client.
    const account = client === "all" ? null : o.account !== undefined ? o.account : !o.client || o.client === selected?.sub.id ? (picked?.id ?? null) : null;
    if (account) q.set("account", account);
    if (client !== "all" && (o.tab ?? tab) === "campaigns") q.set("tab", "campaigns");
    if (o.range) q.set("range", o.range);
    else if (selection.preset !== "custom") q.set("range", selection.preset);
    else q.set("since", selection.since), q.set("until", selection.until);
    if (touch !== "first") q.set("touch", touch);
    // The chosen view (cards and columns) stays for the same client, on the Overview too.
    if (client !== "all" && client === selected?.sub.id && (o.tab ?? tab) === "dashboard" && !bp.level) {
      if (bp.view) q.set("view", bp.view);
      if (bp.cards) q.set("cards", bp.cards);
      if (bp.cols) q.set("cols", bp.cols);
    }
    // The drill-down's view stays for the same client (its campaign or ad set filter only for the same accounts).
    if (client !== "all" && client === selected?.sub.id && (o.tab ?? tab) === "dashboard" && bp.level) {
      q.set("level", bp.level);
      if (bp.status === "active") q.set("status", "active");
      if (bp.sort !== "spend") q.set("sort", bp.sort);
      if (bp.view) q.set("view", bp.view);
      if (bp.cards) q.set("cards", bp.cards);
      if (bp.cols) q.set("cols", bp.cols);
      if (o.account === undefined) {
        if (bp.campaign) q.set("campaign", bp.campaign);
        if (bp.adset) q.set("adset", bp.adset);
        if (bp.ad) q.set("ad", bp.ad);
        if (bp.q) q.set("q", bp.q);
      }
      if (bp.pipeline) q.set("pipeline", bp.pipeline);
    }
    return `${base}?${q.toString()}`;
  };
  const bp = breakdownParams(selected ? sp : {});

  // The selected client's access (Meta Ads module, launch permission) and, on the Campaigns tab, its campaigns.
  const [access, launches] = selected
    ? await asUser((tx) =>
        Promise.all([getSubAccountAccess(tx, ctx.userId, selected.sub.id), tab === "campaigns" ? listMetaLaunches(tx, selected.sub.id) : Promise.resolve(null)]),
      )
    : [null, null];
  const canView = !!access && (access.level === "platform_admin" || access.modules.includes("meta_ads"));
  // Shared views on this client need "Connect and change Meta Ads" there (RLS checks it again).
  const canShareViews = !!access && (access.level === "platform_admin" || access.permissions.includes("meta_ads.manage"));
  // The selected client's KPI cards and table columns (its saved views, as the person: RLS).
  const metaView = selected && canView && tab === "dashboard" ? await loadMetaView(selected.sub.id, bp) : null;
  const canLaunch = !!access && (access.level === "platform_admin" || access.permissions.includes("meta_ads.launch"));
  const shown = selected ? (picked ? [picked] : selected.accounts).map((a) => ({ id: a.id, source: a.source, name: nameOf(a), config: configFromAccount(a) })) : [];
  // Meta's stored daily numbers for the shown accounts are refreshed after the page is sent, if they're stale.
  if (canView && tab === "dashboard") refreshMetaInsights(shown.map((a) => a.id));
  const linked = rows.filter((r) => r.state === "linked").length;
  const drillHref = breakdownHref(
    base,
    {
      client: selected?.sub.id,
      account: picked?.id,
      range: selection.preset !== "custom" ? selection.preset : null,
      since: selection.preset === "custom" ? selection.since : null,
      until: selection.preset === "custom" ? selection.until : null,
      touch: touch !== "first" ? touch : null,
    },
    bp,
  );

  const ranges = (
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
      <CustomRange since={selection.since} until={selection.until} active={selection.preset === "custom"} />
    </nav>
  );

  const connection = (
    <details id="meta-connection" className="group scroll-mt-4" open={!status}>
      <summary className={cn(buttonClass("secondary", "sm"), "cursor-pointer list-none")}>
        <Settings2 /> Connection{status ? (status.tokenSource === "facebook_login" ? " · Facebook Login" : ` · token …${status.tokenHint}`) : ": not connected"}
      </summary>
      <Card className="mt-3 max-w-xl">
        <CardHeader title="Agency connection" description="Facebook and Instagram reporting for your clients' ad accounts, through your own Meta Business system user or your Facebook login. Free; nothing is changed in any ad account." />
        <CardBody className="space-y-3 text-sm">
          {status?.tokenSource === "facebook_login" ? (
            <p className={cn("rounded-lg p-3", expiresSoon ? "bg-warning/10 text-warning" : "bg-surface-muted text-muted")}>
              Connected with Facebook Login (token …{status.tokenHint}).
              {status.tokenExpiresAt ? ` It lasts until ${status.tokenExpiresAt.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}; continue with Facebook again before then, or save a system user token, which doesn't expire.` : null}
            </p>
          ) : null}
          {canConnect && loginEnabled ? (
            <div className="space-y-1.5">
              <ConnectButton href={`/api/meta-ads/start?agency=${agencyId}`} brand="facebook" provider="Facebook" size="sm">
                {status?.tokenSource === "facebook_login" ? "Reconnect with Facebook" : "Continue with Facebook"}
              </ConnectButton>
              <p className="text-xs text-muted">Uses your own Facebook login and the ad accounts your business portfolio gives you. Or paste a system user token below.</p>
            </div>
          ) : null}
          {canConnect ? (
            <ActionForm action={saveAgencyMetaAction.bind(null, agencyId)} className="space-y-3">
              <Field label={status ? "Replace token" : "System user access token"} name="token" type="password" required autoComplete="off" hint="ads_read" />
              <Field label="App secret" name="appSecret" type="password" autoComplete="off" hint="only if your Meta app requires it" />
              <SetupSteps
                title="How to get a system user token"
                steps={[
                  <>In Meta <strong className="text-ink">Business Settings</strong>, open <strong className="text-ink">System users</strong> and click <strong className="text-ink">Add</strong>.</>,
                  <>Click <strong className="text-ink">Assign assets</strong>: your clients&apos; ad accounts, with View performance.</>,
                  <>Click <strong className="text-ink">Generate new token</strong> with ads_read, paste it above and click <strong className="text-ink">Check and save</strong>.</>,
                ]}
              />
              <SubmitButton size="sm">Check and save</SubmitButton>
            </ActionForm>
          ) : (
            <p className="text-muted">{ASK_FOR_CONNECT}</p>
          )}
          {canConnect && status ? (
            <ActionForm action={removeAgencyMetaAction.bind(null, agencyId)}>
              <SubmitButton variant="ghost" size="sm" className="text-danger" confirm="Disconnect the agency's Meta connection? Client ad accounts linked through it are unlinked.">Disconnect</SubmitButton>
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
      {notice ? <p className={cn("mb-4 rounded-lg p-3 text-sm", notice.tone === "success" ? "bg-success/10 text-success" : notice.tone === "danger" ? "bg-danger/10 text-danger" : "bg-warning/10 text-warning")}>{notice.text}</p> : null}
      <div className="mb-6">{connection}</div>
      {rows.length === 0 ? (
        <EmptyState icon={Target} title="No client accounts yet">Create a client account first, then link its Meta ad account here.</EmptyState>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,260px)_minmax(0,1fr)] lg:gap-6">
          <ClientSwitcher
            label="Client accounts"
            selected={all ? "all" : (selected?.sub.id ?? null)}
            allHref={hrefFor({ client: "all" })}
            filters={[{ key: "linked", label: "Linked" }]}
            clients={rows.map((r) => ({
              id: r.sub.id,
              name: r.sub.name,
              subtitle: r.summary ?? r.note,
              status: STATE_LABEL[r.state],
              dot: DOT[r.state],
              href: hrefFor({ client: r.sub.id }),
              tags: r.state === "linked" ? ["linked"] : [],
            }))}
          />

          {all ? (
            <section aria-label="All clients" className="min-w-0">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold text-ink">All clients</h2>
                {ranges}
              </div>
              {!status && !allAccounts.some((a) => a.source === "client") ? (
                // Nothing can be read from Meta without the agency's token (no client has its own connection either).
                <EmptyState icon={Target} title="Meta isn't connected yet">
                  <span className="block">Connect your agency&apos;s Meta token, then link each client&apos;s ad account to see everyone&apos;s spend and results here.</span>
                  {canConnect ? (
                    <a href="#meta-connection" className={cn(buttonClass("primary", "sm"), "mt-3")}>
                      <Settings2 /> Connect Meta
                    </a>
                  ) : (
                    <span className="mt-2 block">{ASK_FOR_CONNECT}</span>
                  )}
                </EmptyState>
              ) : (
                <>
                  {!status ? (
                    <p className="mb-4 rounded-lg bg-warning/10 p-3 text-sm text-warning">
                      Your agency&apos;s Meta token isn&apos;t connected, so only clients with their own Meta connection are shown.
                    </p>
                  ) : null}
                  <Suspense key={`all:${JSON.stringify(selection)}`} fallback={<DashboardSkeleton />}>
                    <AllClientsSummary agencyId={agencyId} selection={selection} sort={sort} clientHref={(id) => hrefFor({ client: id })} sortHref={(s) => hrefFor({ sort: s })} />
                  </Suspense>
                </>
              )}
            </section>
          ) : selected ? (
            <section aria-label={selected.sub.name} className="min-w-0">
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="truncate text-lg font-semibold text-ink">{selected.sub.name}</h2>
                  <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
                    <Badge tone={selected.state === "linked" ? "success" : selected.state === "token_issue" ? "warning" : "neutral"}>{STATE_LABEL[selected.state]}</Badge>
                    <span>{selected.note}</span>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {status && canConnect ? <LinkClientAccount agencyId={agencyId} subAccountId={selected.sub.id} linked={selected.accounts.map((a) => a.adAccountId)} /> : null}
                  {canConnect && selected.link?.tokenHint ? (
                    <ActionForm action={removeClientConnectionAction.bind(null, agencyId, selected.sub.id)}>
                      <SubmitButton variant="ghost" size="sm" className="text-danger" confirm="Disconnect this client's own Meta connection? Ad accounts linked through it are unlinked. Nothing changes in Meta.">
                        Disconnect client&apos;s Meta
                      </SubmitButton>
                    </ActionForm>
                  ) : null}
                  {canView ? (
                    <Link href={`/s/${selected.sub.id}/meta-ads`} className={buttonClass("ghost", "sm")}>
                      Open in the account <ExternalLink />
                    </Link>
                  ) : null}
                  {canLaunch && shown.length ? (
                    <ButtonLink href={`/s/${selected.sub.id}/meta-ads/launch/new${picked ? `?account=${picked.adAccountId}` : ""}`} size="sm">
                      <Plus /> New campaign
                    </ButtonLink>
                  ) : null}
                </div>
              </div>

              {!canView ? (
                <EmptyState icon={Target} title="Meta Ads isn't open to you in this account">Ask the agency owner to give you the Meta Ads module in this client account.</EmptyState>
              ) : !shown.length ? (
                <EmptyState icon={Target} title="No ad account linked yet">
                  {status
                    ? // Only a self-managed client connects its own Meta (app.can_client_meta; docs/META_ADS.md).
                      `Link one of your agency's ad accounts with the button above${selected.sub.management === "self" ? ", or connect the client's own Meta in their Meta Ads settings" : ""}.`
                    : "Connect your agency's Meta token (Connection, above), then link an ad account."}
                </EmptyState>
              ) : (
                <>
                  <details className="mb-4 rounded-lg border border-line bg-surface text-sm">
                    <summary className="cursor-pointer px-3 py-2 text-muted hover:text-ink">
                      Ad accounts ({selected.accounts.length}): {selected.accounts.map(nameOf).join(", ")}
                    </summary>
                    <ul className="divide-y divide-line border-t border-line">
                      {selected.accounts.map((a) => (
                        <li key={a.id} className="flex items-center gap-3 px-3 py-2">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-ink">{nameOf(a)}</span>
                            <span className="block truncate text-xs text-muted">
                              {a.adAccountId}
                              {a.currency ? ` · ${a.currency}` : ""}
                            </span>
                          </span>
                          <Badge tone={a.source === "client" ? "brand" : "neutral"}>{a.source === "client" ? "Client's connection" : "Agency"}</Badge>
                          {canConnect ? <UnlinkClientAccount agencyId={agencyId} subAccountId={selected.sub.id} accountRowId={a.id} name={nameOf(a)} /> : null}
                        </li>
                      ))}
                    </ul>
                  </details>
                  {tab === "dashboard" ? <AccountFilter accounts={selected.accounts.map((a) => ({ id: a.id, name: nameOf(a) }))} selected={picked?.id ?? null} href={(account) => hrefFor({ account })} /> : null}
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
                    {tab === "dashboard" ? ranges : null}
                  </div>
                  {tab === "dashboard" ? (
                    <>
                      <div className="mb-3">
                        <BreakdownTabs level={bp.level} href={drillHref} />
                      </div>
                      {metaView && bp.level !== "creative" && bp.level !== "funnel" ? (
                        <div className="mb-5">
                          <MetaViews
                            subAccountId={selected.sub.id}
                            views={metaView.views}
                            choice={metaView.choice}
                            canShare={canShareViews}
                            focus={bp.level ? "columns" : "cards"}
                            custom={metaView.custom}
                            stages={metaView.stages}
                            preview={{ since: selection.since, until: selection.until, touch, adAccountIds: shown.map((a) => a.config.accountId) }}
                          />
                        </div>
                      ) : null}
                      {bp.level === "funnel" ? (
                        <Suspense key={`funnel:${selected.sub.id}:${picked?.id ?? "all"}:${touch}:${JSON.stringify(selection)}:${JSON.stringify(bp)}`} fallback={<FunnelSkeleton />}>
                          <MetaFunnelView subAccountId={selected.sub.id} adAccountIds={shown.map((a) => a.config.accountId)} matchedOnly={!!picked && selected.accounts.length > 1} range={selection} touch={touch} params={bp} />
                        </Suspense>
                      ) : bp.level ? (
                        <Suspense key={`${selected.sub.id}:${picked?.id ?? "all"}:${touch}:${JSON.stringify(selection)}:${JSON.stringify(bp)}:${metaView?.choice.layout.columns.join() ?? ""}`} fallback={<BreakdownSkeleton />}>
                          <MetaBreakdownView subAccountId={selected.sub.id} adAccountIds={shown.map((a) => a.config.accountId)} range={selection} touch={touch} params={{ ...bp, level: bp.level }} href={drillHref} columns={metaView?.choice.layout.columns} custom={metaView?.custom} />
                        </Suspense>
                      ) : (
                        <Suspense key={`${selected.sub.id}:${picked?.id ?? "all"}:${touch}:${JSON.stringify(selection)}:${metaView?.choice.layout.cards.join() ?? ""}`} fallback={<DashboardSkeleton />}>
                          <AdsDashboard subAccountId={selected.sub.id} accounts={shown} selection={selection} audience="team" timeZone={selected.sub.timezone} touch={touch} cards={metaView?.choice.layout.cards} viewName={metaView?.choice.name} custom={metaView?.custom} />
                        </Suspense>
                      )}
                    </>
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
