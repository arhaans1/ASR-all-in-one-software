"use client";

import type { AdAccountSummary, CustomConversion } from "@asr/core";
import { RESULT_MODES, type ResultType } from "@asr/core/meta-ads-metrics";
import { Loader2, RefreshCw } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Button, Card, CardBody, CardHeader, Field, Input, Label, Select } from "@/components/ui";
import { adAccountsAction, customConversionsAction, identityOptionsAction, refreshMetaAssetsAction, removeClientTokenAction, saveClientTokenAction, saveIdentityAction, saveLinkAction, unlinkAction } from "./actions";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

type Link = {
  adAccountId: string | null;
  accountName: string | null;
  resultType: string;
  resultEvents: string[];
  campaignFilter: string | null;
  tokenHint: string | null;
  tokenSource?: string | null;
  tokenExpiresAt?: Date | null;
  pageId?: string | null;
  pageName?: string | null;
  instagramUserId?: string | null;
  instagramUsername?: string | null;
} | null;

/** Until Meta approves ads_management in App Review, Facebook Login only works for people with a role on the app. */
function AppReviewNote() {
  return (
    <p className="rounded-md bg-warning/10 p-2 text-xs text-warning">
      Until Meta approves our app for ads_management (App Review), only people with a role on the ASR Media Pro app, and ad accounts in its business portfolio, can connect this way. Everyone else: use a system user token below, or ask your agency.
    </p>
  );
}

export function MetaSettings({ subAccountId, link, agencyConnected, agencyMember, loginEnabled = false, justConnected = false }: { subAccountId: string; link: Link; agencyConnected: boolean; agencyMember: boolean; loginEnabled?: boolean; justConnected?: boolean }) {
  const [accounts, setAccounts] = useState<AdAccountSummary[] | null>(null);
  const [conversions, setConversions] = useState<CustomConversion[]>([]);
  const [accountId, setAccountId] = useState(link?.adAccountId ?? "");
  const [mode, setMode] = useState<ResultType>((link?.resultType as ResultType) ?? "auto");
  const [events, setEvents] = useState<string[]>(link?.resultEvents?.length ? link.resultEvents : ["standard"]);
  const [filter, setFilter] = useState(link?.campaignFilter ?? "");
  const [pending, start] = useTransition();
  const [identityOptions, setIdentityOptions] = useState<Options | null>(null);
  const ownToken = !!link?.tokenHint;
  const canPick = ownToken || (agencyMember && agencyConnected);
  const viaLogin = ownToken && link!.tokenSource === "facebook_login" && loginEnabled;

  const loadConversions = (id: string) =>
    void customConversionsAction(subAccountId, id).then((r) => (r.ok ? setConversions(r.data) : setConversions([])));
  const loadAccounts = () =>
    start(async () => {
      const r = await adAccountsAction(subAccountId);
      if (!r.ok) return void toast.error(r.error);
      setAccounts(r.data);
      if (accountId) loadConversions(accountId);
    });
  // Back from Facebook (connect or "Refresh accounts"): show the ad accounts it now sees.
  useEffect(() => {
    if (justConnected && canPick) loadAccounts();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** "Refresh accounts" for system-user and agency tokens: list everything again, skipping the cache. */
  const refresh = () =>
    start(async () => {
      const r = await refreshMetaAssetsAction(subAccountId);
      if (!r.ok) return void toast.error(r.error);
      setAccounts(r.data.accounts);
      if (r.data.linkedVisible) setIdentityOptions({ pages: r.data.pages, instagram: r.data.instagram });
      if (accountId) loadConversions(accountId);
      const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
      const ig = new Set([...r.data.instagram.map((a) => a.id), ...r.data.pages.flatMap((p) => (p.instagram ? [p.instagram.id] : []))]).size;
      const what = `${n(r.data.accounts.length, "ad account")}${r.data.linkedVisible ? `, ${n(r.data.pages.length, "Page")} and ${n(ig, "Instagram account")}` : ""}`;
      if (r.data.linkedVisible === false) toast.warning(`Found ${what}, but not the linked ad account. Assign it to the token in Meta Business Settings, or pick another.`);
      else toast.success(`Found ${what}.`);
    });
  const save = () =>
    start(async () => {
      const acc = accounts?.find((a) => a.id === accountId);
      const r = await saveLinkAction(subAccountId, { adAccountId: accountId, accountName: acc?.name ?? link?.accountName ?? "", resultType: mode, resultEvents: events, campaignFilter: filter });
      if (!r.ok) return void toast.error(r.error);
      toast.success("Saved. The dashboard now shows this ad account.");
    });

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
                <SubmitButton variant="ghost" size="sm" className="text-danger">{agencyConnected ? "Disconnect (use the agency's connection)" : "Disconnect"}</SubmitButton>
              </ActionForm>
            </>
          ) : (
            <>
              <p className="text-muted">{agencyConnected ? "Using your agency's Meta connection." : "Your agency hasn't connected Meta yet."} You can connect your own instead:</p>
              {canPick ? <RefreshAccounts subAccountId={subAccountId} viaLogin={false} onRefresh={refresh} pending={pending} /> : null}
              {loginEnabled ? (
                <div className="space-y-2 rounded-lg border border-line p-3">
                  <a href={`/api/meta-ads/start?sub=${subAccountId}`} className="inline-flex items-center gap-2 rounded-md bg-[#1877F2] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90">
                    Continue with Facebook
                  </a>
                  <p className="text-xs text-muted">Pick your business, ad account, Page and Instagram account. Needed to create campaigns: ads_management, pages and Instagram access.</p>
                  <AppReviewNote />
                </div>
              ) : null}
              <ActionForm action={saveClientTokenAction.bind(null, subAccountId)} className="space-y-2">
                <Field label="System user access token" name="token" type="password" required autoComplete="off" hint="ads_read; ads_management to launch" />
                <p className="text-xs text-muted">
                  Meta Business Settings → System users → Add → Assign assets: your ad account and Page (full control to create campaigns, View performance for the dashboard only) → Generate new token with ads_read, plus ads_management, pages_show_list and pages_read_engagement to create campaigns. Free; nothing is billed through us.
                </p>
                <SubmitButton size="sm">Check and connect</SubmitButton>
              </ActionForm>
            </>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Ad account" description={link?.adAccountId ? `Showing ${link.accountName ?? link.adAccountId}` : "Pick the ad account this dashboard shows."} />
        <CardBody className="space-y-4 text-sm">
          {!canPick ? (
            <p className="text-muted">{link?.adAccountId ? "Your agency manages this link." : "Connect your own Meta token, or ask your agency to link your ad account."}</p>
          ) : accounts === null ? (
            <Button variant="secondary" size="sm" onClick={loadAccounts} disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : <RefreshCw />} {link?.adAccountId ? "Change ad account or results" : "Choose ad account"}
            </Button>
          ) : (
            <>
              <div>
                <Label htmlFor="meta-acc">Ad account</Label>
                <Select
                  id="meta-acc"
                  value={accountId}
                  onChange={(e) => {
                    setAccountId(e.target.value);
                    if (e.target.value) loadConversions(e.target.value);
                  }}
                >
                  <option value="">Choose…</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}{a.business ? ` · ${a.business}` : ""}{a.active ? "" : " (inactive)"}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label>What counts as a result</Label>
                <div className="space-y-1.5">
                  {RESULT_MODES.map((m) => (
                    <label key={m.id} className="flex items-start gap-2">
                      <input type="radio" name="meta-mode" className="mt-1" checked={mode === m.id} onChange={() => setMode(m.id)} />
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
                  {conversions.map((c) => (
                    <label key={c.id} className="flex items-center gap-2">
                      <input type="checkbox" checked={events.includes(`cc:${c.id}`)} onChange={(e) => setEvents(e.target.checked ? [...events, `cc:${c.id}`] : events.filter((x) => x !== `cc:${c.id}`))} />
                      {c.name} <span className="text-xs text-muted">(custom conversion)</span>
                    </label>
                  ))}
                </div>
              ) : null}
              <div>
                <Label htmlFor="meta-filter" hint="optional">Only campaigns whose name contains</Label>
                <Input id="meta-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="e.g. Dr Mehta" />
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={save} disabled={pending || !accountId}>Save</Button>
                <Button size="sm" variant="ghost" onClick={() => setAccounts(null)}>Cancel</Button>
              </div>
            </>
          )}
          {link?.adAccountId && canPick ? (
            <ActionForm action={unlinkAction.bind(null, subAccountId)}>
              <SubmitButton variant="ghost" size="sm" className="text-danger">Unlink ad account</SubmitButton>
            </ActionForm>
          ) : null}
        </CardBody>
      </Card>
      {link?.adAccountId ? <IdentityCard subAccountId={subAccountId} link={link} refreshed={identityOptions} /> : null}
    </div>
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
        <a href={`/api/meta-ads/start?sub=${subAccountId}&refresh=1`} className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-sm font-medium text-ink hover:bg-surface-muted">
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
function IdentityCard({ subAccountId, link, refreshed }: { subAccountId: string; link: NonNullable<Link>; refreshed: Options | null }) {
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
      const r = await identityOptionsAction(subAccountId);
      if (!r.ok) return void toast.error(r.error);
      setOptions(r.data);
    });
  const save = () =>
    start(async () => {
      const ig = igChoices.find((a) => a.id === igId);
      const r = await saveIdentityAction(subAccountId, { pageId, pageName: page?.name ?? link.pageName ?? "", instagramUserId: igId || null, instagramUsername: ig?.username ?? null });
      if (!r.ok) return void toast.error(r.error);
      toast.success("Saved. New campaigns run as this Page.");
      setOptions(null);
    });
  return (
    <Card>
      <CardHeader title="Ad identity" description="The Facebook Page (and Instagram account) your campaigns run as." />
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
