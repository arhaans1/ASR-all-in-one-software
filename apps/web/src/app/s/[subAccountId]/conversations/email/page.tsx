import { builtinEmailReady, canManage, emailUsageByAccount, getEmailSettings, listChannels, listSendingDomains, rate } from "@asr/core";
import { AlertTriangle, ArrowLeft, PauseCircle } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyText } from "@/components/copy-text";
import { Badge, Card, CardBody, CardHeader, Field, Label, PageHeader, Select, SelectField, Textarea } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { addDomainAction, removeDomainAction, saveEmailSettingsAction, sendTestEmailAction, verifyDomainAction } from "./actions";

export const metadata = { title: "Email services" };

const STATUS = { verified: ["success", "Verified"], pending: ["warning", "Waiting for DNS"], failed: ["danger", "Failed"] } as const;

export default async function EmailServicesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "conversations");
  if (!canManage(ctx.level)) notFound();
  const { settings, domains, smtp, usage } = await asUser(async (tx) => ({
    settings: await getEmailSettings(tx, subAccountId),
    domains: await listSendingDomains(tx, subAccountId),
    smtp: (await listChannels(tx, subAccountId)).find((c) => c.kind === "email") ?? null,
    usage: (await emailUsageByAccount(tx, { subAccountId }))[0],
  }));
  const verified = domains.filter((d) => d.status === "verified");
  const builtin = settings.provider === "builtin_ses";
  const ready = builtinEmailReady();
  const month = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date());
  const current = builtin
    ? verified.find((d) => d.id === settings.domainId) && settings.fromLocal
      ? `${settings.fromLocal}@${verified.find((d) => d.id === settings.domainId)!.domain}`
      : settings.fallbackAddress
    : (smtp?.address ?? "your SMTP account (not connected)");

  return (
    <>
      <Link href={`/s/${subAccountId}/conversations/channels`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Channels
      </Link>
      <PageHeader title="Email services" description={`Emails to your contacts go out from ${current}.`} actions={<Badge tone={settings.pausedAt ? "danger" : "brand"}>{builtin ? "Built-in email" : "Your own SMTP"}</Badge>} />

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
                <Label hint={verified.length ? undefined : "verify a domain to use your own"}>From address</Label>
                {verified.length ? (
                  <div className="flex items-center gap-2">
                    <input name="fromLocal" defaultValue={settings.fromLocal ?? ""} placeholder="hello" className="h-9 w-36 rounded-md border border-line bg-surface px-3 text-sm" aria-label="Before the @" />
                    <span className="text-muted">@</span>
                    <Select name="domainId" defaultValue={settings.domainId ?? ""} className="flex-1" aria-label="Domain">
                      <option value="">{settings.fallbackAddress.split("@")[1]} (shared)</option>
                      {verified.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.domain}
                        </option>
                      ))}
                    </Select>
                  </div>
                ) : null}
                <p className="mt-1.5 text-xs text-muted">Without your own domain, emails come from <span className="font-mono">{settings.fallbackAddress}</span> and replies go to your reply-to address.</p>
              </div>
              <Field label="Reply-to address" name="replyTo" type="email" defaultValue={settings.replyTo ?? ""} placeholder="desk@yourclinic.in" hint="where replies go" />
              <div>
                <Label hint="required by anti-spam laws">Postal address</Label>
                <Textarea name="physicalAddress" defaultValue={settings.physicalAddress ?? ""} placeholder={"12 MG Road\nBengaluru 560001"} rows={2} />
                <p className="mt-1.5 text-xs text-muted">Shown with the unsubscribe link at the bottom of broadcasts and automation emails.</p>
              </div>
              <SubmitButton>Save</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>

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
        <CardHeader title="Sending domains" description="Send from your own domain (like hello@yourclinic.in). Add these records where your domain's DNS is managed (GoDaddy, Cloudflare, Hostinger…). We check every few minutes." />
        <CardBody className="space-y-6">
          {domains.map((d) => {
            const [tone, label] = STATUS[d.status as keyof typeof STATUS] ?? STATUS.pending;
            return (
              <div key={d.id} className="rounded-lg border border-line p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-ink">{d.domain}</span>
                    <Badge tone={tone}>{label}</Badge>
                    {d.mailFromStatus === "SUCCESS" ? <Badge tone="success">MAIL FROM ready</Badge> : null}
                  </div>
                  <div className="flex gap-2">
                    {d.status !== "verified" ? (
                      <ActionForm action={verifyDomainAction.bind(null, subAccountId, d.id)}>
                        <SubmitButton size="sm" variant="secondary">Verify now</SubmitButton>
                      </ActionForm>
                    ) : null}
                    <ActionForm action={removeDomainAction.bind(null, subAccountId, d.id)}>
                      <SubmitButton size="sm" variant="ghost" className="text-danger">Remove</SubmitButton>
                    </ActionForm>
                  </div>
                </div>
                {d.lastError ? <p className="mt-2 text-sm text-danger">{d.lastError}</p> : null}
                {d.status !== "verified" || d.mailFromStatus !== "SUCCESS" ? (
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="text-xs text-muted">
                        <tr>
                          <th className="py-1 pr-3 font-medium">For</th>
                          <th className="py-1 pr-3 font-medium">Type</th>
                          <th className="py-1 pr-3 font-medium">Name / host</th>
                          <th className="py-1 font-medium">Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.records.map((r, i) => (
                          <tr key={i} className="border-t border-line align-top">
                            <td className="py-2 pr-3 whitespace-nowrap">
                              {r.purpose}
                              {r.required ? null : <span className="block text-xs text-muted">recommended</span>}
                            </td>
                            <td className="py-2 pr-3">{r.type}</td>
                            <td className="py-2 pr-3"><CopyText text={r.name} /></td>
                            <td className="py-2"><CopyText text={r.value} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="mt-2 text-xs text-muted">Some DNS providers add your domain to the name automatically: then enter only the part before .{d.domain}. If you already have an SPF or DMARC record, keep it and don't add a second one.</p>
                  </div>
                ) : null}
              </div>
            );
          })}
          <ActionForm action={addDomainAction.bind(null, subAccountId)} className="flex items-end gap-2" resetOnSuccess>
            <Field label="Add a domain" name="domain" required placeholder="yourclinic.in" className="flex-1" />
            <SubmitButton>Add domain</SubmitButton>
          </ActionForm>
        </CardBody>
      </Card>
    </>
  );
}
