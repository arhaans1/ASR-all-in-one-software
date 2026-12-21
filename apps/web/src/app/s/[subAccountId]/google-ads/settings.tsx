import { formatCustomerId, type ClientGoogleAdsConnection, type GoogleAdsAccount } from "@asr/core";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConnectButton } from "@/components/connect-button";
import { Badge, Card, CardBody, CardHeader, table } from "@/components/ui";
import { disconnectGoogleAdsAction, unlinkGoogleAdsAction } from "./actions";
import { GoogleAdsLinkPicker } from "./link-picker";

/**
 * Google Ads → Settings: the account's own Google sign-in (for accounts outside the agency's manager account) and the
 * linked customer accounts, whichever connection reads them (docs/GOOGLE_ADS.md "Linking").
 */
export function GoogleAdsSettings({ subAccountId, connection, accounts, agencyConnected, agencyMember, enabled }: { subAccountId: string; connection: ClientGoogleAdsConnection | null; accounts: GoogleAdsAccount[]; agencyConnected: boolean; agencyMember: boolean; enabled: boolean }) {
  const own = !!connection?.tokenHint;
  return (
    <div className="grid gap-5">
      <Card>
        <CardHeader
          title="Linked Google Ads accounts"
          description={agencyMember && agencyConnected ? "Link accounts under the agency's manager (MCC) account, or ones this account's own Google sign-in can see." : "Accounts whose numbers show on the dashboard. Search, Display, Performance Max and YouTube campaigns are all included."}
          actions={own || (agencyMember && agencyConnected) ? <GoogleAdsLinkPicker subAccountId={subAccountId} linked={accounts.map((a) => a.customerId)} /> : null}
        />
        {accounts.length ? (
          <div className="overflow-x-auto">
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Account</th>
                  <th className={table.th}>Currency</th>
                  <th className={table.th}>Read with</th>
                  <th className={table.th}>
                    <span className="sr-only">Unlink</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id} className={table.row}>
                    <td className={table.td}>
                      <span className="font-medium text-ink">{a.accountName ?? formatCustomerId(a.customerId)}</span>
                      <span className="block text-xs text-muted">{formatCustomerId(a.customerId)}</span>
                    </td>
                    <td className={`${table.td} text-muted`}>{a.currency ?? "—"}</td>
                    <td className={table.td}>
                      <Badge tone={a.source === "agency" ? "brand" : "neutral"}>{a.source === "agency" ? "Agency MCC" : "Own sign-in"}</Badge>
                    </td>
                    <td className={`${table.td} text-right`}>
                      <ActionForm action={unlinkGoogleAdsAction.bind(null, subAccountId)}>
                        <input type="hidden" name="id" value={a.id} />
                        <SubmitButton variant="ghost" size="sm" className="text-danger" confirm={`Unlink ${a.accountName ?? a.customerId}? Its stored numbers leave this dashboard.`}>
                          Unlink
                        </SubmitButton>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <CardBody>
            <p className="text-sm text-muted">{own || agencyConnected ? "No accounts linked yet." : "Connect Google Ads below, then link the accounts to show."}</p>
          </CardBody>
        )}
      </Card>

      <Card>
        <CardHeader title="This account's own Google sign-in" description="For Google Ads accounts that aren't under the agency's manager account. Read-only reporting: nothing is changed in Google Ads." />
        <CardBody className="flex flex-wrap items-center justify-between gap-3">
          {own ? (
            <>
              <p className="text-sm text-ink">
                Connected{connection?.googleEmail ? ` as ${connection.googleEmail}` : ""}. <span className="text-muted">Token ending …{connection?.tokenHint}</span>
              </p>
              <div className="flex gap-2">
                {enabled ? (
                  <ConnectButton href={`/api/google-ads/start?sub=${subAccountId}`} brand="google" size="sm">
                    Reconnect
                  </ConnectButton>
                ) : null}
                <ActionForm action={disconnectGoogleAdsAction.bind(null, subAccountId)}>
                  <SubmitButton variant="secondary" size="sm" confirm="Disconnect Google Ads? Accounts linked with this sign-in are unlinked; accounts linked through the agency stay.">
                    Disconnect
                  </SubmitButton>
                </ActionForm>
              </div>
            </>
          ) : enabled ? (
            <ConnectButton href={`/api/google-ads/start?sub=${subAccountId}`} brand="google">
              Connect Google Ads
            </ConnectButton>
          ) : (
            <p className="text-sm text-muted">Google sign-in for Google Ads isn&apos;t set up on this server yet.</p>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
