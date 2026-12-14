import { emailDesignSchema } from "@asr/core/email-design";
import { audienceSize, broadcastAbStats, broadcastEmailStats, canManage, getBroadcast, listChannels, listSmartLists, listTags, listTemplates, templateChoice } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { StatTile } from "@/components/charts";
import { DuplicateButton } from "@/components/duplicate-button";
import { Badge, Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asUser, getShellData, requireModule, startLoading } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { cancelBroadcastAction, duplicateBroadcastAction, resendBroadcastAction } from "../actions";
import { STATUS } from "../status";
import { BroadcastEditor } from "./broadcast-editor";

export const metadata = { title: "Broadcast" };

export default async function BroadcastPage({ params }: { params: Promise<{ subAccountId: string; broadcastId: string }> }) {
  const { subAccountId, broadcastId } = await params;
  const validId = /^[0-9a-f-]{36}$/i.test(broadcastId);
  // Started while the access check runs (RLS applies).
  const load = startLoading(validId ? asUser(async (tx) => {
    const b = await getBroadcast(tx, subAccountId, broadcastId);
    if (!b) return null;
    const draft = b.status === "draft";
    const resendOf = b.audience.resend ? await getBroadcast(tx, subAccountId, b.audience.resend.broadcastId) : null;
    return {
      b,
      smartLists: draft ? (await listSmartLists(tx, subAccountId, { counts: false }).catch(() => [])).map((l) => ({ id: l.id, name: l.name })) : [],
      resendOf: resendOf?.name ?? null,
      tags: await listTags(tx, subAccountId).catch(() => []),
      size: await audienceSize(tx, subAccountId, b.audience, b.channel === "whatsapp" ? "whatsapp" : "email").catch(() => 0),
      templates: (await listTemplates(tx, subAccountId, { approvedOnly: true }).catch(() => [])).map(templateChoice),
      hasWhatsApp: (await listChannels(tx, subAccountId)).some((c) => c.kind === "whatsapp"),
      stats: b.channel === "whatsapp" || b.status === "draft" ? null : await broadcastEmailStats(tx, subAccountId, broadcastId).catch(() => null),
      ab: b.abTest && b.channel === "email" && b.status !== "draft" ? await broadcastAbStats(tx, subAccountId, broadcastId).catch(() => null) : null,
    };
  }) : Promise.resolve(null));
  const ctx = await requireModule(subAccountId, "conversations");
  const myEmail = (await getShellData()).profile?.email ?? "";
  if (!validId) notFound();
  const data = await load();
  if (!data) notFound();
  const { b } = data;
  const [tone, label] = STATUS[b.status as "draft"] ?? STATUS.draft;
  const editable = canManage(ctx.level) && b.status === "draft";
  const back = (
    <Link href={`/s/${subAccountId}/broadcasts`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
      <ArrowLeft className="size-4" /> Broadcasts
    </Link>
  );
  if (editable) {
    return (
      <>
        {back}
        <BroadcastEditor subAccountId={subAccountId} broadcast={{ id: b.id, name: b.name, channel: b.channel === "whatsapp" ? "whatsapp" : "email", template: b.template ? { header: "", urlButtons: [], ...b.template } : null, subject: b.subject, body: b.body, design: emailDesignSchema.safeParse(b.design).data ?? null, templateId: b.templateId ?? null, audience: b.audience, abTest: b.abTest ?? null }} tags={data.tags.map((t) => t.tag)} initialSize={data.size} templates={data.templates} hasWhatsApp={data.hasWhatsApp} timeZone={ctx.subAccount.timezone} smartLists={data.smartLists} resendOf={data.resendOf} myEmail={myEmail} />
      </>
    );
  }
  const pct = b.recipients ? Math.round(((b.sentCount + b.failedCount) / b.recipients) * 100) : 0;
  return (
    <>
      {back}
      <PageHeader title={b.name} description={b.channel === "whatsapp" ? `WhatsApp template: ${b.template?.name ?? ""}` : b.subject} actions={<div className="flex items-center gap-2"><Badge tone={tone}>{label}</Badge>{canManage(ctx.level) ? <DuplicateButton action={duplicateBroadcastAction.bind(null, subAccountId, b.id)} /> : null}</div>} />
      {data.stats && data.stats.sent > 0 ? <EmailStats stats={data.stats} /> : null}
      {b.abTest && data.ab ? <AbResults test={b.abTest} subjectA={b.subject} winner={b.abWinner as "a" | "b" | null} decideAt={b.abDecideAt ? zoneTime(b.abDecideAt, ctx.subAccount.timezone) : null} cancelled={b.status === "cancelled"} stats={data.ab} /> : null}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
        <Card>
          <CardHeader title="Message" />
          <CardBody><pre className="font-sans text-sm whitespace-pre-wrap text-ink">{b.channel === "whatsapp" ? `Template ${b.template?.name} (${b.template?.language})\nVariables: ${b.template?.params.join(" · ") || "none"}` : b.body}</pre></CardBody>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader title="Delivery" description={b.status === "scheduled" && b.scheduledAt ? `Scheduled for ${zoneTime(b.scheduledAt, ctx.subAccount.timezone)}` : b.status === "sending" ? "Sending in batches every minute." : undefined} />
            <CardBody className="space-y-3 text-sm">
              <div className="h-2 overflow-hidden rounded-full bg-surface-muted"><div className="h-full bg-brand" style={{ width: `${pct}%` }} /></div>
              <p className="text-ink">{b.sentCount} sent · {b.failedCount} failed · {b.recipients} recipients</p>
              {canManage(ctx.level) && (b.status === "scheduled" || b.status === "sending") ? (
                <ActionForm action={cancelBroadcastAction.bind(null, subAccountId, b.id)}>
                  <SubmitButton variant="secondary" size="sm">Cancel the rest</SubmitButton>
                </ActionForm>
              ) : null}
            </CardBody>
          </Card>
          {canManage(ctx.level) && b.channel === "email" && data.stats && data.stats.sent > 0 ? (
            <Card data-broadcast-resend-card>
              <CardHeader title="Resend" description="A new draft of this email for the people who didn't open it, or didn't click. You can change the subject before sending." />
              <CardBody className="flex flex-wrap gap-2">
                <ActionForm action={resendBroadcastAction.bind(null, subAccountId, b.id, "not_opened")}>
                  <SubmitButton variant="secondary" size="sm">Resend to non-openers</SubmitButton>
                </ActionForm>
                <ActionForm action={resendBroadcastAction.bind(null, subAccountId, b.id, "not_clicked")}>
                  <SubmitButton variant="secondary" size="sm">Resend to non-clickers</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          ) : null}
          {b.failed.length ? (
            <Card>
              <CardHeader title="Failed" />
              <ul className="divide-y divide-line text-sm">
                {b.failed.map((f) => (
                  <li key={f.contactId} className="px-5 py-2"><Link href={`/s/${subAccountId}/contacts/${f.contactId}`} className="text-ink hover:underline">{f.email}</Link><p className="text-xs text-muted">{f.error}</p></li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** Opens and clicks as a share of the emails that went out. */
function EmailStats({ stats: s }: { stats: NonNullable<Awaited<ReturnType<typeof broadcastEmailStats>>> }) {
  const pct = (n: number) => `${Math.round((n / s.sent) * 1000) / 10}% of sent`;
  return (
    <section aria-label="Results" className="mb-6 space-y-2">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatTile label="Sent" value={String(s.sent)} />
        <StatTile label="Delivered" value={String(s.delivered)} hint={pct(s.delivered)} />
        <StatTile label="Opened" value={String(s.opened)} hint={pct(s.opened)} />
        <StatTile label="Clicked" value={String(s.clicked)} hint={pct(s.clicked)} />
        <StatTile label="Bounced" value={String(s.bounced)} hint={pct(s.bounced)} />
        <StatTile label="Unsubscribed" value={String(s.unsubscribed)} hint={pct(s.unsubscribed)} />
      </div>
      <p className="text-xs text-muted">Opens and clicks are counted for emails sent with the built-in email service. Some email apps open every email automatically, so opens are a guide; clicks are firmer.</p>
    </section>
  );
}

/** The A/B test: each version's test group side by side, and the winner (or when it's picked). */
function AbResults({ test, subjectA, winner, decideAt, cancelled, stats }: { test: { subject: string; winnerBy: "opens" | "clicks"; testPercent: number }; subjectA: string; winner: "a" | "b" | null; decideAt: string | null; cancelled: boolean; stats: NonNullable<Awaited<ReturnType<typeof broadcastAbStats>>> }) {
  const status = winner
    ? `Version ${winner.toUpperCase()} won${test.testPercent < 100 ? " and went to everyone else" : ""}.`
    : cancelled
      ? "Cancelled before a winner was picked."
      : decideAt
        ? `The winner is picked by ${test.winnerBy} at ${decideAt}${stats.waiting ? `; ${stats.waiting} ${stats.waiting === 1 ? "contact waits" : "contacts wait"} for it` : ""}.`
        : "Starts when the broadcast is sent.";
  return (
    <Card data-broadcast-ab-results className="mb-6">
      <CardHeader title="A/B test" description={status} />
      <CardBody className="grid gap-3 sm:grid-cols-2">
        {stats.variants.map((v) => (
          <div key={v.variant} className={`rounded-lg border p-3 ${winner === v.variant ? "border-brand bg-brand/5" : "border-line"}`}>
            <p className="flex items-center gap-2 text-xs font-medium text-muted">
              Version {v.variant.toUpperCase()} {winner === v.variant ? <Badge tone="success">Winner</Badge> : null}
            </p>
            <p className="mt-1 truncate text-sm font-medium text-ink">{v.variant === "a" ? subjectA : test.subject}</p>
            <p className="mt-2 text-sm text-ink">
              {v.sent} sent · {v.openRate}% opened · {v.clickRate}% clicked
            </p>
          </div>
        ))}
      </CardBody>
    </Card>
  );
}
