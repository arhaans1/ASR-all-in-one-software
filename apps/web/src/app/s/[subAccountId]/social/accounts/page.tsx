import { getSocialSettings, listSocialAccounts, SOCIAL_PLATFORM_LABELS, socialMetaApp } from "@asr/core";
import { ConnectButton } from "@/components/connect-button";
import { ArrowLeft, BarChart3 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, ButtonLink, Card, CardBody, CardHeader, Checkbox, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { saveSocialSettingsAction } from "../actions";
import { fmtCount } from "../insights-view";
import { RemoveAccountButton, TurnOnWebhooksButton } from "../social-buttons";

export const metadata = { title: "Social accounts" };

export default async function SocialAccountsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ connect?: string; fb?: string; ig?: string; noig?: string; msg?: string; hooks?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireModule(subAccountId, "social");
  const canManage = ctx.level === "platform_admin" || ctx.permissions.includes("social.manage");
  const { accounts, settings } = await asUser(async (tx) => ({ accounts: await listSocialAccounts(tx, subAccountId), settings: await getSocialSettings(tx, subAccountId) }));
  const ready = !!socialMetaApp();
  const base = `/s/${subAccountId}/social`;
  return (
    <div className="space-y-4">
      <PageHeader
        title="Social accounts"
        description="Facebook Pages and the Instagram accounts linked to them."
        actions={
          <>
            <ButtonLink href={base} variant="secondary" size="sm">
              <ArrowLeft /> Planner
            </ButtonLink>
            <ButtonLink href={`${base}/insights`} variant="secondary" size="sm">
              <BarChart3 /> Insights
            </ButtonLink>
          </>
        }
      />
      {sp.connect === "ok" ? (
        <p className="rounded-lg border border-success/30 bg-success/10 px-4 py-2 text-sm text-ink" role="status">
          Connected {sp.fb ?? 0} Facebook Page{sp.fb === "1" ? "" : "s"} and {sp.ig ?? 0} Instagram account{sp.ig === "1" ? "" : "s"}.
          {sp.noig ? ` No Instagram professional account is linked to: ${sp.noig}.` : ""}
          {sp.hooks === "error" ? " Comments and messages couldn't be turned on for every Page; use the button below to try again." : ""}
        </p>
      ) : null}
      {sp.connect === "none" ? <p className="rounded-lg border border-warning/30 bg-warning/10 px-4 py-2 text-sm text-ink">Facebook didn&apos;t share any Pages. Connect again and tick the Pages to publish to.</p> : null}
      {sp.connect === "cancelled" ? <p className="rounded-lg border border-line bg-surface px-4 py-2 text-sm text-muted">Connecting was cancelled.</p> : null}
      {sp.connect === "error" ? <p className="rounded-lg border border-danger/30 bg-danger/10 px-4 py-2 text-sm text-ink" role="alert">Connecting didn&apos;t work. {sp.msg ? sp.msg.slice(0, 200) : "Please try again."}</p> : null}

      <Card>
        <CardHeader
          title="Connected accounts"
          description="Log in with Facebook as someone who manages the client's Page. Instagram accounts are added automatically when they're linked to a Page."
          actions={
            canManage && ready ? (
              <ConnectButton href={`/api/social/meta/start?sub=${subAccountId}`} brand="facebook" provider="Facebook" size="sm">
                {accounts.length ? "Connect more or reconnect" : "Connect with Facebook"}
              </ConnectButton>
            ) : null
          }
        />
        <CardBody className="space-y-3">
          {!ready ? <p className="text-sm text-muted">Facebook and Instagram publishing isn&apos;t set up on this server yet (the Meta app id and secret are missing). Ask the platform owner.</p> : null}
          {accounts.length ? (
            <ul className="divide-y divide-line">
              {accounts.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-3 py-2">
                  {a.pictureUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={a.pictureUrl} alt="" className="size-9 rounded-full bg-surface-muted object-cover" />
                  ) : (
                    <span className="flex size-9 items-center justify-center rounded-full bg-surface-muted text-sm font-semibold text-muted">{a.name.slice(0, 1)}</span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-ink">{a.name}</p>
                    <p className="text-xs text-muted">
                      {SOCIAL_PLATFORM_LABELS[a.platform]}
                      {a.username ? ` · @${a.username}` : ""}
                    </p>
                    {a.status === "error" && a.lastError ? <p className="text-xs text-danger">{a.lastError}</p> : null}
                    <p className="text-xs text-muted">
                      {typeof a.followersCount === "number" ? `${fmtCount(a.followersCount)} followers · ` : ""}
                      {a.webhooksStatus === "on" ? "Comments and messages: on" : a.webhooksStatus === "error" ? "Comments and messages: not on" : "Comments and messages: off"}
                    </p>
                    {a.webhooksStatus === "error" && a.webhooksError ? <p className="text-xs text-warning">{a.webhooksError}</p> : null}
                  </div>
                  <Badge tone={a.status === "connected" ? "success" : "danger"}>{a.status === "connected" ? "Connected" : "Reconnect"}</Badge>
                  {canManage && a.status === "connected" && a.webhooksStatus !== "on" ? <TurnOnWebhooksButton subAccountId={subAccountId} accountIds={[a.id]} label="Turn on" /> : null}
                  {canManage ? <RemoveAccountButton subAccountId={subAccountId} accountId={a.id} name={a.name} /> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">Nothing connected yet.</p>
          )}
          <div className="rounded-lg bg-surface-muted p-3 text-xs text-muted">
            <p className="font-medium text-ink">Before you connect Instagram</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              <li>The Instagram account must be a Business or Creator account (Instagram app → Settings → Account type).</li>
              <li>It must be linked to the client&apos;s Facebook Page (Page settings → Linked accounts).</li>
              <li>Instagram allows about 50 posts per account per day through the API; the planner checks the live limit before each post and waits when it&apos;s reached.</li>
              <li>
                Comments and DMs show up in Conversations. Accounts connected before this was added need <strong>Connect more or reconnect</strong> once, so Facebook can grant the
                messaging and insights permissions. For Instagram DMs, &quot;Allow access to messages&quot; must be on (Instagram app → Settings → Messages and story replies → Message controls → Connected tools).
              </li>
            </ul>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Client approval" description="When this is on, posts wait for the client to approve them before they go out. Agency members can approve on the client's behalf (it's recorded as an override)." />
        <CardBody>
          {canManage ? (
            <ActionForm action={saveSocialSettingsAction.bind(null, subAccountId)} className="flex flex-wrap items-center gap-3">
              <Checkbox name="requireApproval" label="Posts need approval before they go out" defaultChecked={settings.requireApproval} />
              <SubmitButton size="sm">Save</SubmitButton>
            </ActionForm>
          ) : (
            <p className="text-sm text-ink">{settings.requireApproval ? "Posts need approval before they go out." : "Posts don't need approval."}</p>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
