"use client";

import type { CustomConversion, PickableAdAccount } from "@asr/core";
import { SetupSteps } from "@/components/setup-steps";
import { ConnectButton } from "@/components/connect-button";
import { RESULT_MODES, type ResultType } from "@asr/core/meta-ads-metrics";
import { Loader2, Plus, RefreshCw } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Button, Card, CardBody, CardHeader, cn, Field, Input, Label, Select } from "@/components/ui";
import {
  adAccountsAction,
  customConversionsAction,
  identityOptionsAction,
  linkAdAccountAction,
  refreshMetaAssetsAction,
  removeClientTokenAction,
  saveAccountSettingsAction,
  saveClientTokenAction,
  saveIdentityAction,
  unlinkAdAccountAction,
} from "./actions";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

type Link = {
  tokenHint: string | null;
  tokenSource?: string | null;
  tokenExpiresAt?: Date | null;
} | null;

/** A linked ad account, as the page passes it. */
type Account = {
  id: string;
  adAccountId: string;
  accountName: string | null;
  currency: string | null;
  source: string;
  resultType: string;
  resultEvents: string[];
  campaignFilter: string | null;
  pageId: string | null;
  pageName: string | null;
  instagramUserId: string | null;
  instagramUsername: string | null;
};

/** Until Meta approves ads_management in App Review, Facebook Login only works for people with a role on the app. */
function AppReviewNote() {
  return (
    <p className="rounded-md bg-warning/10 p-2 text-xs text-warning">
      Until Meta approves our app for ads_management (App Review), only people with a role on the ASR Media Pro app, and ad accounts in its business portfolio, can connect this way. Everyone else: use a system user token below, or ask your agency.
    </p>
  );
}

export function MetaSettings({
  subAccountId,
  link,
  accounts,
  selected,
  agencyConnected,
  agencyMember,
  loginEnabled = false,
  justConnected = false,
}: {
  subAccountId: string;
  link: Link;
  accounts: Account[];
  selected: string | null;
  agencyConnected: boolean;
  agencyMember: boolean;
  loginEnabled?: boolean;
  justConnected?: boolean;
}) {
  const [pickable, setPickable] = useState<PickableAdAccount[] | null>(null);
  const [current, setCurrent] = useState<string | null>(accounts.find((a) => a.id === selected)?.id ?? accounts[0]?.id ?? null);
  const [pending, start] = useTransition();
  const [identityOptions, setIdentityOptions] = useState<Options | null>(null);
  const ownToken = !!link?.tokenHint;
  const canPick = ownToken || (agencyMember && agencyConnected);
  const viaLogin = ownToken && link!.tokenSource === "facebook_login" && loginEnabled;
  const account = accounts.find((a) => a.id === current) ?? accounts[0] ?? null;
  // Agency members manage every linked account; a client admin manages the ones on their own connection.
  const canEdit = (a: Account) => agencyMember || a.source === "client";

  const loadPickable = () =>
    start(async () => {
      const r = await adAccountsAction(subAccountId);
      if (!r.ok) return void toast.error(r.error);
      setPickable(r.data);
    });
  // Back from Facebook (connect or "Refresh accounts"): show the ad accounts it now sees.
  useEffect(() => {
    if (justConnected && canPick) loadPickable();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** "Refresh accounts" for system-user and agency tokens: list everything again, skipping the cache. */
  const refresh = () =>
    start(async () => {
      const r = await refreshMetaAssetsAction(subAccountId, account?.id ?? null);
      if (!r.ok) return void toast.error(r.error);
      setPickable(r.data.pickable);
      if (r.data.linkedVisible) setIdentityOptions({ pages: r.data.pages, instagram: r.data.instagram });
      const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
      const ig = new Set([...r.data.instagram.map((a) => a.id), ...r.data.pages.flatMap((p) => (p.instagram ? [p.instagram.id] : []))]).size;
      const what = `${n(r.data.pickable.length, "ad account")}${r.data.linkedVisible ? `, ${n(r.data.pages.length, "Page")} and ${n(ig, "Instagram account")} for ${account?.accountName ?? account?.adAccountId}` : ""}`;
      if (r.data.linkedVisible === false) toast.warning(`Found ${what}, but not ${account?.accountName ?? "the selected ad account"}. Assign it to the token in Meta Business Settings, or unlink it.`);
      else toast.success(`Found ${what}.`);
    });
  const link1 = (a: PickableAdAccount) =>
    start(async () => {
      const r = await linkAdAccountAction(subAccountId, { adAccountId: a.id, source: a.source });
      if (!r.ok) return void toast.error(r.error);
      setCurrent(r.data);
      toast.success(`Linked ${a.name}. The dashboard now adds it in.`);
    });
  const unlink = (a: Account) =>
    start(async () => {
      if (!window.confirm(`Unlink ${a.accountName ?? a.adAccountId}? Its numbers leave the dashboard; campaigns made in it stay listed.`)) return;
      const r = await unlinkAdAccountAction(subAccountId, a.id);
      if (!r.ok) return void toast.error(r.error);
      if (current === a.id) setCurrent(accounts.find((x) => x.id !== a.id)?.id ?? null);
      toast.success("Unlinked.");
    });
  const unlinkedPickable = pickable?.filter((p) => !accounts.some((a) => a.adAccountId === p.id)) ?? null;

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader title="Meta connection" description="The dashboard only reads ad results. Campaigns are created only when someone launches one from Campaigns (paused until they activate it)." />
        <CardBody className="space-y-3 text-sm">
          {ownToken ? (
            <>
              <p className="text-ink">
                {link!.tokenSource === "facebook_login" ? "Connected with Facebook Login" : "Using your own Meta token"} (ending {link!.tokenHint}).
                {link!.tokenExpiresAt ? <span className="block text-xs text-muted">Works until {new Date(link!.tokenExpiresAt).toLocaleDateString("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium" })}; refresh before then.</span> : null}
              </p>
              <RefreshAccounts subAccountId={subAccountId} viaLogin={viaLogin} onRefresh={refresh} pending={pending} />
              {loginEnabled && !viaLogin ? (
                <a href={`/api/meta-ads/start?sub=${subAccountId}`} className="inline-block text-xs text-brand hover:underline">
                  Connect with Facebook instead
                </a>
              ) : null}
              <ActionForm action={removeClientTokenAction.bind(null, subAccountId)}>
                <SubmitButton variant="ghost" size="sm" className="text-danger" confirm="Disconnect Meta Ads for this account? Reports and ad tools stop until it's connected again.">{agencyConnected ? "Disconnect (ad accounts linked with it are unlinked)" : "Disconnect"}</SubmitButton>
              </ActionForm>
            </>
          ) : (
            <>
              <p className="text-muted">{agencyConnected ? "Using your agency's Meta connection." : "Your agency hasn't connected Meta yet."} You can connect your own too:</p>
              {canPick ? <RefreshAccounts subAccountId={subAccountId} viaLogin={false} onRefresh={refresh} pending={pending} /> : null}
              {loginEnabled ? (
                <div className="space-y-2 rounded-lg border border-line p-3">
                  <ConnectButton href={`/api/meta-ads/start?sub=${subAccountId}`} brand="facebook" provider="Facebook" size="sm">
                    Continue with Facebook
                  </ConnectButton>
                  <p className="text-xs text-muted">Pick your business, ad accounts, Page and Instagram account. Needed to create campaigns: ads_management, pages and Instagram access.</p>
                  <AppReviewNote />
                </div>
              ) : null}
              <ActionForm action={saveClientTokenAction.bind(null, subAccountId)} className="space-y-2">
                <Field label="System user access token" name="token" type="password" required autoComplete="off" hint="ads_read; ads_management to launch" />
                <SetupSteps
                  title="How to get a system user token"
                  steps={[
                    <>In Meta <strong className="text-ink">Business Settings</strong>, open <strong className="text-ink">System users</strong> and click <strong className="text-ink">Add</strong>.</>,
                    <>Click <strong className="text-ink">Assign assets</strong>: your ad accounts and Page. Full control lets you create campaigns; View performance is enough for the dashboard.</>,
                    <>Click <strong className="text-ink">Generate new token</strong> with ads_read. To create campaigns, also tick ads_management, pages_show_list and pages_read_engagement.</>,
                    <>Paste the token above and click <strong className="text-ink">Check and connect</strong>.</>,
                  ]}
                  footer="Free; nothing is billed through us."
                />
                <SubmitButton size="sm">Check and connect</SubmitButton>
              </ActionForm>
            </>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Ad accounts" description={accounts.length ? "The dashboard adds these up, or shows one at a time. Campaigns pick which one to launch in." : "Link the ad accounts this dashboard shows. You can link several."} />
        <CardBody className="space-y-4 text-sm">
          {accounts.length ? (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {accounts.map((a) => (
                <li key={a.id} className={cn("flex items-center gap-3 px-3 py-2", a.id === account?.id && accounts.length > 1 ? "bg-surface-muted" : null)}>
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setCurrent(a.id)} aria-pressed={a.id === account?.id}>
                    <span className="block truncate font-medium text-ink">{a.accountName ?? a.adAccountId}</span>
                    <span className="block truncate text-xs text-muted">
                      {a.adAccountId}
                      {a.currency ? ` · ${a.currency}` : ""}
                    </span>
                  </button>
                  <Badge tone={a.source === "client" ? "brand" : "neutral"}>{a.source === "client" ? "Own connection" : "Agency"}</Badge>
                  {canEdit(a) ? (
                    <Button variant="ghost" size="sm" className="text-danger" onClick={() => unlink(a)} disabled={pending}>
                      Unlink
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {accounts.length > 1 ? <p className="text-xs text-muted">Click an account to see its results settings and ad identity below.</p> : null}
          {!canPick ? (
            <p className="text-muted">
              {agencyMember
                ? "Connect the agency's Meta (Agency → Meta Ads) or this account's own to add ad accounts."
                : accounts.length
                  ? "Your agency manages these links."
                  : "Connect your own Meta token, or ask your agency to link your ad account."}
            </p>
          ) : unlinkedPickable === null ? (
            <Button variant="secondary" size="sm" onClick={loadPickable} disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : <Plus />} Add ad account
            </Button>
          ) : unlinkedPickable.length === 0 ? (
            <p className="text-muted">Every ad account these connections can see is linked. Added a new one in Meta? Use Refresh accounts.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Select aria-label="Ad account to add" defaultValue="" disabled={pending} onChange={(e) => {
                const p = unlinkedPickable.find((x) => `${x.source}:${x.id}` === e.target.value);
                if (p) link1(p);
              }} className="max-w-80">
                <option value="">Choose an ad account to add…</option>
                {unlinkedPickable.map((p) => (
                  <option key={`${p.source}:${p.id}`} value={`${p.source}:${p.id}`}>
                    {p.name}{p.business ? ` · ${p.business}` : ""}{p.active ? "" : " (inactive)"}{ownToken && agencyMember ? (p.source === "client" ? " · own connection" : " · agency") : ""}
                  </option>
                ))}
              </Select>
              <Button size="sm" variant="ghost" onClick={() => setPickable(null)}>Cancel</Button>
            </div>
          )}
        </CardBody>
      </Card>
      {account ? <ResultsCard key={account.id} subAccountId={subAccountId} account={account} editable={canEdit(account)} /> : null}
      {account ? <IdentityCard key={`id:${account.id}`} subAccountId={subAccountId} account={account} refreshed={identityOptions} /> : null}
    </div>
  );
}

/** What counts as a result for one linked ad account, and its optional campaign name filter. */
function ResultsCard({ subAccountId, account, editable }: { subAccountId: string; account: Account; editable: boolean }) {
  const [conversions, setConversions] = useState<CustomConversion[] | null>(null);
  const [mode, setMode] = useState<ResultType>((account.resultType as ResultType) ?? "auto");
  const [events, setEvents] = useState<string[]>(account.resultEvents?.length ? account.resultEvents : ["standard"]);
  const [filter, setFilter] = useState(account.campaignFilter ?? "");
  const [pending, start] = useTransition();
  const name = account.accountName ?? account.adAccountId;
  useEffect(() => {
    if (editable) void customConversionsAction(subAccountId, account.id).then((r) => setConversions(r.ok ? r.data : []));
  }, [subAccountId, account.id, editable]);
  const save = () =>
    start(async () => {
      const r = await saveAccountSettingsAction(subAccountId, account.id, { resultType: mode, resultEvents: events, campaignFilter: filter });
      if (!r.ok) return void toast.error(r.error);
      toast.success(`Saved for ${name}.`);
    });
  const modeLabel = RESULT_MODES.find((m) => m.id === mode)?.label ?? mode;
  return (
    <Card>
      <CardHeader title="Results" description={`What counts as a result in ${name}.`} />
      <CardBody className="space-y-4 text-sm">
        {!editable ? (
          <p className="text-muted">
            {modeLabel}
            {account.campaignFilter ? ` · campaigns containing “${account.campaignFilter}”` : ""}. Your agency manages this.
          </p>
        ) : (
          <>
            <div>
              <Label>What counts as a result</Label>
              <div className="space-y-1.5">
                {RESULT_MODES.map((m) => (
                  <label key={m.id} className="flex items-start gap-2">
                    <input type="radio" name={`meta-mode-${account.id}`} className="mt-1" checked={mode === m.id} onChange={() => setMode(m.id)} />
                    <span>
                      <span className="font-medium text-ink">{m.label}</span>
                      <span className="block text-xs text-muted">{m.note}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
            {mode !== "auto" ? (
              <div className="space-y-1">
                <Label>Count these events</Label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={events.includes("standard")} onChange={(e) => setEvents(e.target.checked ? [...events, "standard"] : events.filter((x) => x !== "standard"))} />
                  {mode === "schedule" ? "Schedule (standard event)" : "Purchase (standard event)"}
                </label>
                {(conversions ?? []).map((c) => (
                  <label key={c.id} className="flex items-center gap-2">
                    <input type="checkbox" checked={events.includes(`cc:${c.id}`)} onChange={(e) => setEvents(e.target.checked ? [...events, `cc:${c.id}`] : events.filter((x) => x !== `cc:${c.id}`))} />
                    {c.name} <span className="text-xs text-muted">(custom conversion)</span>
                  </label>
                ))}
              </div>
            ) : null}
            <div>
              <Label htmlFor={`meta-filter-${account.id}`} hint="optional">Only campaigns whose name contains</Label>
              <Input id={`meta-filter-${account.id}`} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="e.g. Dr Mehta" />
            </div>
            <Button size="sm" onClick={save} disabled={pending}>Save</Button>
          </>
        )}
      </CardBody>
    </Card>
  );
}

/**
 * "Refresh accounts": with Facebook Login it re-opens the picker so ad accounts, Pages and Instagram accounts newly added
 * to the business portfolio can be ticked; with a system-user or the agency's token it lists them again.
 */
function RefreshAccounts({ subAccountId, viaLogin, onRefresh, pending }: { subAccountId: string; viaLogin: boolean; onRefresh: () => void; pending: boolean }) {
  return (
    <div className="space-y-1">
      {viaLogin ? (
        <a href={`/api/meta-ads/start?sub=${subAccountId}&refresh=1`} className="inline-flex items-center gap-1.5 rounded-md border border-control-border px-2.5 py-1 text-sm font-medium text-ink hover:bg-surface-muted">
          <RefreshCw className="size-3.5" /> Refresh accounts
        </a>
      ) : (
        <Button variant="secondary" size="sm" onClick={onRefresh} disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Refresh accounts
        </Button>
      )}
      {viaLogin ? (
        <p className="text-xs text-muted">
          On Facebook, click <span className="font-medium text-ink">Edit settings</span> to add new Pages, businesses or ad accounts. This also renews the connection.
        </p>
      ) : (
        <p className="text-xs text-muted">
          Lists the ad accounts, Pages and Instagram accounts this token can use again. Added something new? Assign it to the system user in Meta Business Settings first.
        </p>
      )}
    </div>
  );
}

type Options = { pages: { id: string; name: string; instagram: { id: string; username: string | null } | null }[]; instagram: { id: string; username: string | null }[] };

/** The Facebook Page (and Instagram account) new campaigns run as; each campaign can still pick another. */
function IdentityCard({ subAccountId, account: link, refreshed }: { subAccountId: string; account: Account; refreshed: Options | null }) {
  const [options, setOptions] = useState<Options | null>(null);
  // "Refresh accounts" brought fresh Pages / Instagram accounts: open the picker with them.
  useEffect(() => {
    if (refreshed) setOptions(refreshed);
  }, [refreshed]);
  const [pageId, setPageId] = useState(link.pageId ?? "");
  const [igId, setIgId] = useState(link.instagramUserId ?? "");
  const [pending, start] = useTransition();
  const page = options?.pages.find((p) => p.id === pageId);
  const igChoices = options ? [...(page?.instagram ? [page.instagram] : []), ...options.instagram.filter((a) => a.id !== page?.instagram?.id)] : [];
  const load = () =>
    start(async () => {
      const r = await identityOptionsAction(subAccountId, link.adAccountId);
      if (!r.ok) return void toast.error(r.error);
      setOptions(r.data);
    });
  const save = () =>
    start(async () => {
      const ig = igChoices.find((a) => a.id === igId);
      const r = await saveIdentityAction(subAccountId, { pageId, pageName: page?.name ?? link.pageName ?? "", instagramUserId: igId || null, instagramUsername: ig?.username ?? null }, link.adAccountId);
      if (!r.ok) return void toast.error(r.error);
      toast.success(`Saved. New campaigns in ${link.accountName ?? link.adAccountId} run as this Page.`);
      setOptions(null);
    });
  return (
    <Card>
      <CardHeader title="Ad identity" description={`The Facebook Page (and Instagram account) campaigns in ${link.accountName ?? link.adAccountId} run as.`} />
      <CardBody className="space-y-3 text-sm">
        {link.pageId ? (
          <p className="text-ink">
            {link.pageName ?? link.pageId}
            {link.instagramUsername ? <span className="text-muted"> · Instagram @{link.instagramUsername}</span> : link.instagramUserId ? <span className="text-muted"> · Instagram account</span> : null}
          </p>
        ) : (
          <p className="text-muted">Not chosen yet.</p>
        )}
        {options === null ? (
          <Button variant="secondary" size="sm" onClick={load} disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : <RefreshCw />} {link.pageId ? "Change" : "Choose Page"}
          </Button>
        ) : (
          <>
            <div>
              <Label htmlFor="meta-page">Facebook Page</Label>
              <Select id="meta-page" value={pageId} onChange={(e) => (setPageId(e.target.value), setIgId(options.pages.find((p) => p.id === e.target.value)?.instagram?.id ?? ""))}>
                <option value="">Choose…</option>
                {options.pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
              {!options.pages.length ? <p className="mt-1 text-xs text-warning">Meta shows no Pages for this ad account. Assign the Page to the token in Meta Business Settings.</p> : null}
            </div>
            <div>
              <Label htmlFor="meta-ig" hint="optional">Instagram account</Label>
              <Select id="meta-ig" value={igId} onChange={(e) => setIgId(e.target.value)}>
                <option value="">Use the Page (no Instagram account)</option>
                {igChoices.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.username ? `@${a.username}` : a.id}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex gap-2">
              <Button size="sm" onClick={save} disabled={pending || !pageId}>Save</Button>
              <Button size="sm" variant="ghost" onClick={() => setOptions(null)}>Cancel</Button>
            </div>
          </>
        )}
      </CardBody>
    </Card>
  );
}
