import { getReviewSettings, listReviewRequests, reviewStats } from "@asr/core";
import { Star } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { QrButton } from "@/components/qr-code";
import { StatTile } from "@/components/charts";
import { Card, CardBody, CardHeader, Field, Input, Label, PageHeader, Textarea, table } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { saveReviewSettingsAction } from "./actions";

export const metadata = { title: "Reputation" };
const CHANNEL: Record<string, string> = { email: "Email", whatsapp: "WhatsApp", whatsapp_qr: "WhatsApp (QR)" };

function Stars({ n }: { n: number }) {
  return (
    <span className="inline-flex items-center gap-0.5 text-warning" aria-label={`${n} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} className={`size-3.5 ${i <= n ? "fill-current" : "text-line"}`} />
      ))}
    </span>
  );
}

export default async function ReputationPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  // Started while the access check runs (RLS applies).
  const data = startLoading(
    asUser(async (tx) => ({
      settings: await getReviewSettings(tx, subAccountId),
      stats: await reviewStats(tx, subAccountId, 30),
      requests: await listReviewRequests(tx, subAccountId, { limit: 100 }),
    })),
  );
  const ctx = await requireModule(subAccountId, "reputation");
  const can = (key: string) => ctx.level === "platform_admin" || ctx.permissions.includes(key);
  const { settings, stats, requests } = await data();
  const pct = (n: number) => (stats.sent ? `${Math.round((n / stats.sent) * 100)}%` : "–");
  return (
    <div className="space-y-6">
      <PageHeader title="Reputation" description="Ask customers for a review. Each request has a private link where they rate you; everyone is then offered your review page, and unhappy customers can tell you privately first." />

      {!settings.reviewUrl ? (
        <Card>
          <CardBody className="text-sm text-muted">Add your review link below to start. Then send requests from a contact&apos;s page (the <strong>Reviews</strong> card).</CardBody>
        </Card>
      ) : null}

      <section aria-label="Last 30 days" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatTile label="Requests sent" value={String(stats.sent)} hint="Last 30 days" />
        <StatTile label="Opened" value={String(stats.opened)} hint={pct(stats.opened)} />
        <StatTile label="Rated" value={String(stats.rated)} hint={pct(stats.rated)} />
        <StatTile label="Average rating" value={stats.average === null ? "–" : `${stats.average} ★`} />
        <StatTile label="Went to your review page" value={String(stats.clicked)} hint={pct(stats.clicked)} />
        <StatTile label="Private feedback" value={String(stats.feedback)} />
      </section>

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <section aria-label="Requests" className="space-y-2">
          <h2 className="text-sm font-semibold text-ink">Requests</h2>
          <div className={table.wrap}>
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Contact</th>
                  <th className={table.th}>Sent</th>
                  <th className={table.th}>Rating</th>
                  <th className={table.th}>Feedback</th>
                </tr>
              </thead>
              <tbody>
                {requests.length === 0 ? (
                  <tr>
                    <td className={`${table.td} text-muted`} colSpan={4}>No requests yet.</td>
                  </tr>
                ) : null}
                {requests.map((r) => (
                  <tr key={r.id} className={table.row}>
                    <td className={table.td}>
                      <Link href={`/s/${subAccountId}/contacts/${r.contactId}`} className="font-medium text-ink hover:underline">{r.contactName}</Link>
                    </td>
                    <td className={`${table.td} text-muted`}>
                      {zoneTime(r.createdAt, ctx.subAccount.timezone, SHORT_TIME)} · {CHANNEL[r.channel] ?? r.channel}
                      <span className="block text-xs">{r.reviewClickedAt ? "Went to your review page" : r.openedAt ? "Opened" : "Not opened yet"}</span>
                    </td>
                    <td className={table.td}>{r.rating ? <Stars n={r.rating} /> : <span className="text-muted">–</span>}</td>
                    <td className={`${table.td} max-w-xs text-sm whitespace-pre-wrap`}>{r.feedback ?? <span className="text-muted">–</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <Card>
          <CardHeader
            title="Settings"
            description="Where customers post a review, and the message they get."
            actions={settings.reviewUrl ? <QrButton url={settings.reviewUrl} name="review link" /> : undefined}
          />
          <CardBody>
            <ActionForm action={saveReviewSettingsAction.bind(null, subAccountId)} className="space-y-4">
              <fieldset disabled={!can("reputation.manage")} className="space-y-4">
                <Field label="Review link" name="reviewUrl" type="url" defaultValue={settings.reviewUrl} placeholder="https://g.page/r/…/review" hint={"In Google Business Profile, choose \"Ask for reviews\" and copy the link. Any review site works."} />
                <div>
                  <Label htmlFor="f-message" hint={<>{"{{first_name}}"}, {"{{business}}"} and {"{{link}}"} are filled in. Keep {"{{link}}"}: it&apos;s the rating link.</>}>Message</Label>
                  <Textarea id="f-message" name="message" rows={4} defaultValue={settings.message} />
                </div>
                <Field label="Email subject" name="emailSubject" defaultValue={settings.emailSubject} />
                {can("reputation.manage") ? <SubmitButton size="sm">Save</SubmitButton> : <p className="text-xs text-muted">Only people with &quot;Change review settings&quot; can edit these.</p>}
              </fieldset>
            </ActionForm>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
