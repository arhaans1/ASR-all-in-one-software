import { getReviewSettings, listReviewRequests, pickedDates, reviewsEmbedCode, reviewStats, reviewsWidgetPath } from "@asr/core";
import { Star } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { QrButton } from "@/components/qr-code";
import { DateRangePicker } from "@/components/date-range-picker";
import { StatTile } from "@/components/charts";
import { CopyLink } from "@/components/copy-link";
import { audienceOrigin } from "@/lib/audience-origin";
import { requestOrigin } from "@/lib/actions";
import { Card, CardBody, CardHeader, Field, Input, Label, PageHeader, Textarea, table } from "@/components/ui";
import { startReport, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { saveReviewSettingsAction, setReviewShownAction } from "./actions";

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

export default async function ReputationPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateSearch> }) {
  const { subAccountId } = await params;
  // Started while the access check runs (RLS applies).
  const data = startReport(subAccountId, await searchParams, (range) =>
    asUser(async (tx) => ({
      settings: await getReviewSettings(tx, subAccountId),
      stats: await reviewStats(tx, subAccountId, range),
      requests: await listReviewRequests(tx, subAccountId, { limit: 100 }),
    })),
  );
  const ctx = await requireModule(subAccountId, "reputation");
  const can = (key: string) => ctx.level === "platform_admin" || ctx.permissions.includes(key);
  const { data: { settings, stats, requests }, dates } = await data();
  const [origin, audience] = await Promise.all([requestOrigin(), audienceOrigin(subAccountId)]);
  const shownCount = requests.filter((r) => r.shownAt).length;
  const pct = (n: number) => (stats.sent ? `${Math.round((n / stats.sent) * 100)}%` : "–");
  return (
    <div className="space-y-6">
      <PageHeader title="Reputation" description="Ask customers for a review. Each request has a private link where they rate you; everyone is then offered your review page, and unhappy customers can tell you privately first." actions={<DateRangePicker value={pickedDates(dates)} />} />

      {!settings.reviewUrl ? (
        <p className="rounded-lg border border-dashed border-line bg-surface p-4 text-sm text-muted">
          Add your review link in <strong className="font-medium text-ink">Settings</strong> to start. Then send requests from a contact&apos;s page (the <strong className="font-medium text-ink">Reviews</strong> card).
        </p>
      ) : null}

      <section aria-label={dates.label} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatTile label="Requests sent" value={String(stats.sent)} hint={dates.label} />
        <StatTile label="Opened" value={String(stats.opened)} hint={pct(stats.opened)} />
        <StatTile label="Rated" value={String(stats.rated)} hint={pct(stats.rated)} />
        <StatTile label="Average rating" value={stats.average === null ? "–" : `${stats.average} ★`} />
        <StatTile label="Clicked through" value={String(stats.clicked)} hint={stats.sent ? `${pct(stats.clicked)} went to your review page` : "–"} />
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
                    <td colSpan={4} className="px-4 py-10 text-center">
                      <Star className="mx-auto size-6 text-muted" aria-hidden />
                      <p className="mt-2 text-sm font-medium text-ink">No review requests yet</p>
                      <p className="mt-1 text-sm text-muted">Open a contact and use the Reviews card to send one.</p>
                    </td>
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
                    <td className={`${table.td} max-w-xs text-sm`}>
                      <span className="whitespace-pre-wrap">{r.feedback ?? <span className="text-muted">–</span>}</span>
                      {r.testimonial ? (
                        <div className="mt-2 rounded-md bg-surface-muted p-2" data-review={r.id}>
                          <p className="text-xs font-medium text-muted">{r.publicOk ? "Review (may be shown on your website)" : "Review (private: not allowed on your website)"}</p>
                          <p className="whitespace-pre-wrap">{r.testimonial}</p>
                          {r.publicOk && can("reputation.manage") ? (
                            <ActionForm action={setReviewShownAction.bind(null, subAccountId, r.id, !r.shownAt)} className="mt-1">
                              <SubmitButton size="sm" variant={r.shownAt ? "secondary" : "primary"} aria-label={`${r.shownAt ? "Hide" : "Show"} ${r.contactName}'s review`}>
                                {r.shownAt ? "Hide from website" : "Show on website"}
                              </SubmitButton>
                            </ActionForm>
                          ) : r.shownAt ? (
                            <p className="mt-1 text-xs text-success">Shown on your website</p>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <div className="space-y-6">
          <Card>
            <CardHeader
              title="Settings"
              description="Where customers post a review, and the message they get."
              actions={settings.reviewUrl ? <QrButton url={settings.reviewUrl} name="review link" /> : undefined}
            />
            <CardBody>
              <ActionForm action={saveReviewSettingsAction.bind(null, subAccountId)} className="space-y-4">
                <fieldset disabled={!can("reputation.manage")} className="space-y-4">
                  <div>
                    <Field label="Review link" name="reviewUrl" type="url" defaultValue={settings.reviewUrl} placeholder="https://g.page/r/…/review" aria-describedby="f-reviewUrl-hint" />
                    <p id="f-reviewUrl-hint" className="mt-1.5 text-xs text-muted">In Google Business Profile, choose &quot;Ask for reviews&quot; and copy the link. Any review site works.</p>
                  </div>
                  <div>
                    <Label htmlFor="f-message">Message</Label>
                    <Textarea id="f-message" name="message" rows={4} defaultValue={settings.message} aria-describedby="f-message-hint" />
                    <p id="f-message-hint" className="mt-1.5 text-xs text-muted">
                      {"{{first_name}}"}, {"{{business}}"} and {"{{link}}"} are filled in. Keep {"{{link}}"}: it&apos;s the rating link.
                    </p>
                  </div>
                  <Field label="Email subject" name="emailSubject" defaultValue={settings.emailSubject} />
                  {can("reputation.manage") ? <SubmitButton size="sm">Save</SubmitButton> : <p className="text-xs text-muted">Only people with &quot;Change review settings&quot; can edit these.</p>}
                </fieldset>
              </ActionForm>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Reviews widget" description="Show your customers' reviews on your website." />
            <CardBody className="space-y-3 text-sm">
              <p className="text-muted">
                After rating, customers can write a few words and allow you to show them with their first name. Choose <strong>Show on website</strong> on a review to add it. {shownCount ? `${shownCount} shown.` : "None shown yet."}
              </p>
              <CopyLink label="Reviews page link" url={`${audience}${reviewsWidgetPath(subAccountId)}`} />
              <CopyLink label="Embed code" note="Paste into any website (or a page's custom code section):" url={reviewsEmbedCode(origin, subAccountId)} />
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  );
}
