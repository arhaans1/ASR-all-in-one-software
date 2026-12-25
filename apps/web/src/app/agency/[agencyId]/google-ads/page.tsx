import {
  assignmentsByCustomer,
  canConnectAgencyGoogleAds,
  formatCustomerId,
  getAgencyGoogleAdsConnection,
  googleAdsEnabled,
  listAgencyGoogleAdsLinkedAccounts,
  listAgencyGoogleAdsManagers,
  listAgencyManagerClients,
  listSubAccounts,
  type GoogleAdsAccountInfo,
} from "@asr/core";
import { MousePointerClick } from "lucide-react";
import { Suspense } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConnectButton } from "@/components/connect-button";
import { RowLink } from "@/components/row-link";
import { Badge, Card, CardBody, CardHeader, cn, EmptyState, PageHeader, Select, table } from "@/components/ui";
import { asUser, requireAgencySection, startLoading } from "@/lib/session";
import { disconnectAgencyGoogleAdsAction, setManagerAction, unlinkGoogleAdsAccountAction } from "./actions";
import { AssignGoogleAdsAccount } from "./assign";

export const metadata = { title: "Google Ads" };

type Search = { connect?: string; accounts?: string; msg?: string };

/** What staff without "Connect Google Ads and link ad accounts" see instead of the connection's controls. */
const ASK_FOR_CONNECT = "Ask your agency owner for the Connect Google Ads permission.";

/**
 * The agency's Google Ads tab (docs/GOOGLE_ADS.md "Agency tab"): connect the agency's Google Ads manager (MCC) account
 * once, pick which manager is the login-customer-id, assign the MCC's client accounts to client accounts, and see every
 * linked account, including ones clients connected with their own Google sign-in.
 */
export default async function AgencyGoogleAdsPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<Search> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  // Started while the access check runs (RLS applies).
  const load = startLoading(asUser((tx) => Promise.all([getAgencyGoogleAdsConnection(tx, agencyId), listSubAccounts(tx, agencyId), listAgencyGoogleAdsLinkedAccounts(tx, agencyId)])));
  const ctx = await requireAgencySection(agencyId, "google_ads");
  const canConnect = canConnectAgencyGoogleAds(ctx);
  const enabled = googleAdsEnabled();
  const [connection, subs, linked] = await load();
  const clients = subs.map((s) => ({ id: s.id, name: s.name }));
  const notice =
    sp.connect === "ok"
      ? { tone: "success", text: `Connected with Google. It can open ${sp.accounts ?? "0"} manager account(s).` }
      : sp.connect === "error"
        ? { tone: "danger", text: sp.msg ? sp.msg.slice(0, 200) : "Couldn't connect with Google. Try again." }
        : sp.connect === "cancelled"
          ? { tone: "warning", text: "Google sign-in was cancelled." }
          : null;

  return (
    <>
      <PageHeader title="Google Ads" description="Connect the agency's Google Ads manager (MCC) account once, then assign its accounts to client accounts. Search, Display, Performance Max and YouTube are all reported." />
      {notice ? <p className={cn("mb-4 rounded-lg p-3 text-sm", notice.tone === "success" ? "bg-success/10 text-success" : notice.tone === "danger" ? "bg-danger/10 text-danger" : "bg-warning/10 text-warning")}>{notice.text}</p> : null}
      <div className="grid gap-5">
        <Card>
          <CardHeader title="Manager account" description="The agency's Google sign-in with access to its Google Ads manager (MCC) account. No developer token is needed." />
          <CardBody className="grid gap-3">
            {connection ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-ink">
                  Connected{connection.googleEmail ? ` as ${connection.googleEmail}` : ""}
                  {connection.loginCustomerId ? (
                    <>
                      {" "}
                      · manager <span className="font-medium">{connection.managerName ?? "MCC"}</span> <span className="text-muted">({formatCustomerId(connection.loginCustomerId)})</span>
                    </>
                  ) : (
                    <span className="text-warning"> · pick the manager account below</span>
                  )}
                </p>
                {canConnect ? (
                  <div className="flex gap-2">
                    {enabled ? (
                      <ConnectButton href={`/api/google-ads/start?agency=${agencyId}`} brand="google" size="sm">
                        Reconnect
                      </ConnectButton>
                    ) : null}
                    <ActionForm action={disconnectAgencyGoogleAdsAction.bind(null, agencyId)}>
                      <SubmitButton variant="secondary" size="sm" confirm="Disconnect the agency's Google Ads? Accounts assigned to clients stay linked but stop updating until it's connected again.">
                        Disconnect
                      </SubmitButton>
                    </ActionForm>
                  </div>
                ) : null}
              </div>
            ) : canConnect ? (
              enabled ? (
                <ConnectButton href={`/api/google-ads/start?agency=${agencyId}`} brand="google">
                  Connect Google Ads
                </ConnectButton>
              ) : (
                <p className="text-sm text-muted">Google sign-in for Google Ads isn&apos;t set up on this server yet (GOOGLE_MARKETING_OAUTH_CLIENT_ID and _SECRET).</p>
              )
            ) : (
              <p className="text-sm text-muted">Not connected. {ASK_FOR_CONNECT}</p>
            )}
            {connection && canConnect ? (
              <Suspense fallback={null}>
                <ManagerPicker agencyId={agencyId} current={connection.loginCustomerId} />
              </Suspense>
            ) : null}
          </CardBody>
        </Card>

        {connection?.loginCustomerId && canConnect ? (
          <Suspense fallback={<div className="h-40 animate-pulse rounded-xl border border-line bg-surface-muted" aria-label="Loading the manager account's accounts" />}>
            <ManagerClients agencyId={agencyId} clients={clients} linked={linked} />
          </Suspense>
        ) : null}

        <Card>
          <CardHeader title="Linked accounts" description="Every Google Ads account linked to a client account: assigned from the manager account, or connected by the client with its own Google sign-in." />
          {linked.length ? (
            <div className="overflow-x-auto">
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>Client account</th>
                    <th className={table.th}>Google Ads account</th>
                    <th className={table.th}>Currency</th>
                    <th className={table.th}>Linked through</th>
                    {canConnect ? (
                      <th className={table.th}>
                        <span className="sr-only">Unlink</span>
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {linked.map((a) => (
                    <tr data-click-row="" key={a.id} className={table.row}>
                      <td className={table.td}>
                        <RowLink href={`/s/${a.subAccountId}/google-ads`} className="font-medium text-ink hover:text-brand">
                          {a.subAccountName}
                        </RowLink>
                      </td>
                      <td className={table.td}>
                        {a.accountName ?? formatCustomerId(a.customerId)}
                        <span className="block text-xs text-muted">{formatCustomerId(a.customerId)}</span>
                      </td>
                      <td className={`${table.td} text-muted`}>{a.currency ?? "—"}</td>
                      <td className={table.td}>
                        <Badge tone={a.source === "agency" ? "brand" : "neutral"}>{a.source === "agency" ? "Agency MCC" : "Client's own sign-in"}</Badge>
                      </td>
                      {canConnect ? (
                        <td className={`${table.td} text-right`}>
                          <ActionForm action={unlinkGoogleAdsAccountAction.bind(null, agencyId)}>
                            <input type="hidden" name="id" value={a.id} />
                            <input type="hidden" name="subAccountId" value={a.subAccountId} />
                            <SubmitButton variant="ghost" size="sm" className="text-danger" confirm={`Unlink ${a.accountName ?? a.customerId} from ${a.subAccountName}?`}>
                              Unlink
                            </SubmitButton>
                          </ActionForm>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <CardBody>
              <EmptyState icon={MousePointerClick} title="No Google Ads accounts linked yet">
                {connection ? "Assign the manager account's accounts to client accounts above." : "Connect the agency's manager account, or let clients connect their own in Google Ads → Settings."}
              </EmptyState>
            </CardBody>
          )}
        </Card>
      </div>
    </>
  );
}

/** "Which manager account?": shown when the sign-in opens more than one, or none is picked yet. Reads Google. */
async function ManagerPicker({ agencyId, current }: { agencyId: string; current: string | null }) {
  let managers: GoogleAdsAccountInfo[];
  try {
    managers = await asUser((tx) => listAgencyGoogleAdsManagers(tx, agencyId));
  } catch (error) {
    return <p className="text-sm text-danger">{error instanceof Error ? error.message.slice(0, 200) : "Couldn't read Google Ads."}</p>;
  }
  if (!managers.length) return <p className="text-sm text-warning">This Google sign-in can&apos;t open a manager (MCC) account. Reconnect with a Google user that has access to the agency&apos;s MCC.</p>;
  if (managers.length === 1 && current === managers[0]!.customerId) return null;
  return (
    <ActionForm action={setManagerAction.bind(null, agencyId)} className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1 text-sm">
        <span className="font-medium text-ink">Manager account</span>
        <Select name="manager" defaultValue={current ?? ""} className="max-w-80">
          {current ? null : <option value="">Choose…</option>}
          {managers.map((m) => (
            <option key={m.customerId} value={m.customerId}>
              {m.name} · {formatCustomerId(m.customerId)}
            </option>
          ))}
        </Select>
      </label>
      <SubmitButton size="sm">Save</SubmitButton>
    </ActionForm>
  );
}

/** The manager account's client accounts with who each is assigned to, and "Assign to a client…". Reads Google. */
async function ManagerClients({ agencyId, clients, linked }: { agencyId: string; clients: { id: string; name: string }[]; linked: { customerId: string; subAccountId: string; subAccountName: string }[] }) {
  let accounts: GoogleAdsAccountInfo[];
  try {
    accounts = await asUser((tx) => listAgencyManagerClients(tx, agencyId));
  } catch (error) {
    return <p className="rounded-lg bg-danger/10 p-3 text-sm text-danger">{error instanceof Error ? error.message.slice(0, 200) : "Couldn't read Google Ads."}</p>;
  }
  const byCustomer = assignmentsByCustomer(linked);
  const nameOf = new Map(linked.map((l) => [l.subAccountId, l.subAccountName]));
  return (
    <Card>
      <CardHeader title="Manager account's accounts" description={`${accounts.length} account${accounts.length === 1 ? "" : "s"} under the MCC. Assign each to the client account it belongs to.`} />
      {accounts.length ? (
        <div className="overflow-x-auto">
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Account</th>
                <th className={table.th}>Currency</th>
                <th className={table.th}>Assigned to</th>
                <th className={table.th}>
                  <span className="sr-only">Assign</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => {
                const assigned = byCustomer.get(a.customerId) ?? [];
                return (
                  <tr key={a.customerId} className={table.row}>
                    <td className={table.td}>
                      <span className="font-medium text-ink">{a.name}</span>
                      <span className="block text-xs text-muted">{formatCustomerId(a.customerId)}</span>
                    </td>
                    <td className={`${table.td} text-muted`}>{a.currency ?? "—"}</td>
                    <td className={table.td}>{assigned.length ? <span className="flex flex-wrap gap-1">{assigned.map((id) => <Badge key={id}>{nameOf.get(id) ?? "Client"}</Badge>)}</span> : <span className="text-muted">Not assigned</span>}</td>
                    <td className={`${table.td} text-right`}>
                      <AssignGoogleAdsAccount agencyId={agencyId} customerId={a.customerId} name={a.name} clients={clients} assigned={assigned} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <CardBody>
          <p className="text-sm text-muted">No enabled client accounts under this manager account.</p>
        </CardBody>
      )}
    </Card>
  );
}
