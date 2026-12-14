import { builtinEmailReady, canManage, emailSendingOverview, emailUsageByAccount, getEmailSettings, listChannels, listSendingDomains, rate } from "@asr/core";
import { AlertTriangle, PauseCircle } from "lucide-react";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { SendingDomainCard } from "@/components/sending-domain-card";
import { Badge, Card, CardBody, CardHeader, Field, Label, PageHeader, Select, SelectField, Textarea } from "@/components/ui";
import { AccountSettingsTabs } from "../../account-settings-tabs";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { addDomainAction, removeDomainAction, saveEmailInboundAction, saveEmailSettingsAction, sendTestEmailAction, setDomainRepliesAction, verifyDomainAction } from "./actions";

export const metadata = { title: "Email sending" };

export default async function EmailSendingPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  // Started while the access check runs (RLS applies).
  const load = startLoading(
    asUser(async (tx) => ({
      settings: await getEmailSettings(tx, subAccountId),
      overview: await emailSendingOverview(tx, subAccountId),
      domains: await listSendingDomains(tx, subAccountId),
      smtp: (await listChannels(tx, subAccountId)).find((c) => c.kind === "email") ?? null,
      usage: (await emailUsageByAccount(tx, { subAccountId }))[0],
    })),
  );
  const ctx = await requireModule(subAccountId, "conversations");
  if (!canManage(ctx.level)) notFound();
  const { settings, overview, domains, smtp, usage } = await load();
  const verified = domains.filter((d) => d.status === "verified");
  const builtin = settings.provider === "builtin_ses";
  const ready = builtinEmailReady();
  const month = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date());
  const current = overview.sendingFrom ?? "your SMTP account (not connected)";
  const pendingDomain = builtin && !overview.usingOwnDomain ? domains.find((d) => d.status === "pending") : undefined;

  return (
    <>
      <PageHeader title="Email sending" description={`Emails to your contacts go out from ${current}.`} actions={<Badge tone={settings.pausedAt ? "danger" : "brand"}>{builtin ? "Built-in email" : "Your own SMTP"}</Badge>} />
      <AccountSettingsTabs subAccountId={subAccountId} active="email" ctx={ctx} />

      {settings.pausedAt ? (
        <div className="mb-6 flex gap-3 rounded-lg border border-danger/30 bg-danger/5 p-4 text-sm">
          <PauseCircle className="mt-0.5 size-5 shrink-0 text-danger" />
          <div>
            <p className="font-medium text-ink">Built-in email is paused</p>
            <p className="text-muted">{settings.pauseReason}. Too many bounces or spam complaints hurt delivery for everyone, so sending stopped automatically. Clean your list (remove old or bought addresses), then ask your agency to resume sending.</p>
          </div>
        </div>
      ) : null}
      {builtin && !ready ? (
        <div className="mb-6 flex gap-3 rounded-lg border border-warning/30 bg-warning/5 p-4 text-sm">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning" />
          <p className="text-muted">The built-in email service is still being switched on. You can set it up and send test emails now; to send to contacts today, connect your own email account under Channels.</p>
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Sending" description="Built-in email needs no setup. Add your own domain below for the best delivery and your own from address." />
          <CardBody>
            <ActionForm action={saveEmailSettingsAction.bind(null, subAccountId)} className="space-y-4" successMessage="Saved">
              <SelectField label="Send with" name="provider" defaultValue={settings.provider}>
                <option value="builtin_ses">Built-in email (recommended)</option>
                <option value="custom_smtp" disabled={!smtp}>
                  Your own SMTP{smtp ? ` (${smtp.address})` : " — connect it under Channels first"}
                </option>
              </SelectField>
              <Field label="From name" name="fromName" defaultValue={settings.fromName ?? ""} placeholder="Smile Dental" hint="optional" />
              <div>
                <Label hint={verified.length ? undefined : "used once your domain is verified"}>From address</Label>
                <div className="flex items-center gap-2">
                  <input name="fromLocal" defaultValue={settings.fromLocal ?? ""} placeholder="hello" className="h-9 w-36 rounded-md border border-line bg-surface px-3 text-sm" aria-label="Before the @" />
                  <span className="text-muted">@</span>
                  {verified.length ? (
                    <Select name="domainId" defaultValue={overview.usingOwnDomain ? (settings.domainId ?? "") : ""} className="flex-1" aria-label="Domain">
                      <option value="">{settings.fallbackAddress.split("@")[1]} ({settings.agencyDomain ? "your agency's" : "shared"})</option>
                      {verified.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.domain}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <span className="text-sm text-muted">{pendingDomain ? `${pendingDomain.domain} (waiting for DNS)` : "your domain (add it below)"}</span>
                  )}
                </div>
                <p className="mt-1.5 text-xs text-muted">Without your own domain, emails come from <span className="break-all font-mono">{settings.fallbackAddress}</span> and replies go to your reply-to address. When a domain you add is verified, emails switch to it automatically.</p>
              </div>
              <Field
                label="Reply-to address"
                name="replyTo"
                type="email"
                defaultValue={settings.replyTo ?? ""}
                placeholder="desk@yourclinic.in"
                hint={settings.inbound.available && settings.inbound.enabled ? "used only when replies don't come into Conversations (below)" : "where replies go"}
              />
              <div>
                <Label hint="required by anti-spam laws">Postal address</Label>
                <Textarea name="physicalAddress" defaultValue={settings.physicalAddress ?? ""} placeholder={"12 MG Road\nBengaluru 560001"} rows={2} />
                <p className="mt-1.5 text-xs text-muted">Shown with the unsubscribe link at the bottom of broadcasts and automation emails.</p>
              </div>
              <SubmitButton>Save</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>

        {builtin && settings.inbound.available ? (
          <Card>
            <CardHeader
              title="Replies"
              description="Replies to built-in emails come straight into the contact's conversation. No mailbox needed. Each email carries a reply address that names the contact."
              actions={<Badge tone={settings.inbound.enabled ? "success" : "neutral"}>{settings.inbound.enabled ? "Into Conversations" : "To your reply-to address"}</Badge>}
            />
            <CardBody>
              <ActionForm action={saveEmailInboundAction.bind(null, subAccountId)} className="space-y-4" successMessage="Saved">
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="enabled" defaultChecked={settings.inbound.enabled} className="mt-0.5" />
                  <span>
                    Bring replies into Conversations
                    <span className="block text-xs text-muted">Off: replies go to your reply-to address (for example a mailbox connected under Channels).</span>
                  </span>
                </label>
                <Field label="Forward a copy to" name="forwardTo" type="email" defaultValue={settings.inbound.forwardTo ?? ""} placeholder="you@gmail.com" hint="optional" />
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="createContacts" defaultChecked={settings.inbound.createContacts} className="mt-0.5" />
                  <span>
                    Add unknown senders as contacts
                    <span className="block text-xs text-muted">For emails to your account address{settings.inbound.accountAddress ? <> (<span className="break-all font-mono">{settings.inbound.accountAddress}</span>)</> : null}. Replies to an email sent to a contact always go to that contact.</span>
                  </span>
                </label>
                <p className="text-xs text-muted">Spam and emails with viruses are dropped. Out-of-office replies are skipped.</p>
                <SubmitButton>Save</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        ) : null}

        <div className="space-y-6">
          <Card>
            <CardHeader title={`Built-in email · ${month}`} description="Bounces and spam complaints are tracked automatically; those addresses are never emailed again." />
            <CardBody className="grid grid-cols-3 gap-4 text-sm">
              {[
                ["Sent", usage?.sent ?? 0, null],
                ["Delivered", usage?.delivered ?? 0, null],
                ["Opened", usage?.opened ?? 0, null],
                ["Clicked", usage?.clicked ?? 0, null],
                ["Bounced", usage?.bounced ?? 0, `${rate(usage?.bounced ?? 0, usage?.sent ?? 0)}% · keep under 2%`],
                ["Spam complaints", usage?.complained ?? 0, `${rate(usage?.complained ?? 0, usage?.sent ?? 0)}% · keep under 0.1%`],
              ].map(([label, n, hint]) => (
                <div key={label as string}>
                  <p className="text-muted">{label}</p>
                  <p className="text-xl font-semibold tabular-nums text-ink">{(n as number).toLocaleString("en-IN")}</p>
                  {hint ? <p className="text-xs text-muted">{hint}</p> : null}
                </div>
              ))}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Send a test email" description="Sent with the settings saved above." />
            <CardBody>
              <ActionForm action={sendTestEmailAction.bind(null, subAccountId)} className="flex items-end gap-2">
                <Field label="To" name="to" type="email" required placeholder="you@example.com" className="flex-1" />
                <SubmitButton variant="secondary">Send test</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
        </div>
      </div>

      <Card className="mt-6">
        <CardHeader title="Sending domains" description="Send from your own domain or a subdomain (like hello@email.yourclinic.in). Add these records where your domain's DNS is managed (GoDaddy, Cloudflare, Hostinger…). We check every 10 minutes, and emails switch to the domain once it's verified." />
        <CardBody className="space-y-6">
          {domains.map((d) => (
            <SendingDomainCard
              key={d.id}
              d={d}
              badges={overview.domains.find((o) => o.id === d.id)?.inUse && overview.usingOwnDomain ? <Badge tone="brand">In use</Badge> : null}
              actions={
                <>
                  {d.status !== "verified" || (d.reply && d.reply.status !== "verified") ? (
                    <ActionForm action={verifyDomainAction.bind(null, subAccountId, d.id)}>
                      <SubmitButton size="sm" variant="secondary">Verify now</SubmitButton>
                    </ActionForm>
                  ) : null}
                  <ActionForm action={removeDomainAction.bind(null, subAccountId, d.id)}>
                    <SubmitButton size="sm" variant="ghost" className="text-danger" confirm={`Remove ${d.domain}? Built-in emails go out from the shared address again.`}>
                      Remove
                    </SubmitButton>
                  </ActionForm>
                </>
              }
              replyAction={
                d.reply ? (
                  <ActionForm action={setDomainRepliesAction.bind(null, subAccountId, d.id, false)}>
                    <SubmitButton size="sm" variant="ghost" confirm={`Stop receiving replies at ${d.reply.domain}? Replies go to the platform's reply address again.`}>
                      Turn off
                    </SubmitButton>
                  </ActionForm>
                ) : overview.replyDomainsAvailable ? (
                  <ActionForm action={setDomainRepliesAction.bind(null, subAccountId, d.id, true)}>
                    <SubmitButton size="sm" variant="secondary">Receive replies at reply.{d.domain}</SubmitButton>
                  </ActionForm>
                ) : null
              }
            />
          ))}
          <ActionForm action={addDomainAction.bind(null, subAccountId)} className="flex items-end gap-2" resetOnSuccess>
            <Field label="Add a domain" name="domain" required placeholder="yourclinic.in" className="flex-1" />
            <SubmitButton>Add domain</SubmitButton>
          </ActionForm>
        </CardBody>
      </Card>
    </>
  );
}
