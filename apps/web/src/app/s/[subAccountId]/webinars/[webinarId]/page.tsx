import { canManage, getWebinar, listRegistrations } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { Card, CardBody, CardHeader, Field, Label, PageHeader, Select, Textarea, table } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { deleteWebinarAction, updateWebinarAction } from "../actions";

export const metadata = { title: "Webinar" };
const TIME = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

function localValue(d: Date | null, tz: string) {
  if (!d) return "";
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export default async function WebinarPage({ params }: { params: Promise<{ subAccountId: string; webinarId: string }> }) {
  const { subAccountId, webinarId } = await params;
  const ctx = await requireModule(subAccountId, "webinars");
  if (!/^[0-9a-f-]{36}$/i.test(webinarId)) notFound();
  const data = await asUser(async (tx) => {
    const w = await getWebinar(tx, subAccountId, webinarId);
    return w ? { w, regs: await listRegistrations(tx, webinarId) } : null;
  });
  if (!data) notFound();
  const { w, regs } = data;
  const manager = canManage(ctx.level);
  const url = `${await requestOrigin()}/w/${w.id}`;
  return (
    <>
      <Link href={`/s/${subAccountId}/webinars`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" /> Webinars</Link>
      <PageHeader title={w.title} description={`${regs.length} registered · ${regs.filter((r) => r.attendedAt).length} attended · ${regs.filter((r) => r.offerClickedAt).length} clicked the offer`} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
        <Card>
          <CardHeader title="Settings" />
          <CardBody>
            <ActionForm action={updateWebinarAction.bind(null, subAccountId, w.id)} className="grid gap-4 sm:grid-cols-2">
              <Field label="Title" name="title" defaultValue={w.title} required className="sm:col-span-2" disabled={!manager} />
              <div className="sm:col-span-2"><Label htmlFor="desc">Description (registration page)</Label><Textarea id="desc" name="description" rows={3} defaultValue={w.description ?? ""} disabled={!manager} /></div>
              <div><Label htmlFor="kind">Type</Label><Select id="kind" name="kind" defaultValue={w.kind} disabled={!manager}><option value="evergreen">Evergreen (recording at set times)</option><option value="live">Live (one session)</option></Select></div>
              <div><Label htmlFor="status">Registration</Label><Select id="status" name="status" defaultValue={w.status} disabled={!manager}><option value="draft">Closed (draft)</option><option value="published">Open</option></Select></div>
              <Field label="Video or stream link" name="videoUrl" defaultValue={w.videoUrl ?? ""} hint="YouTube (Live), Vimeo, Bunny, Zoom link…" className="sm:col-span-2" disabled={!manager} />
              <Field label="Daily session times (evergreen)" name="dailyTimes" defaultValue={w.dailyTimes.join(", ")} hint="e.g. 11:00, 19:00" disabled={!manager} />
              <Field label="Live session (live)" name="startsAt" type="datetime-local" defaultValue={localValue(w.startsAt, w.timezone)} disabled={!manager} />
              <Field label="Time zone" name="timezone" defaultValue={w.timezone} disabled={!manager} />
              <Field label="Length (minutes)" name="durationMinutes" type="number" defaultValue={w.durationMinutes} disabled={!manager} />
              <Field label="Offer button text" name="offerLabel" defaultValue={w.offer?.label ?? ""} placeholder="Join the program" disabled={!manager} />
              <Field label="Show offer at minute" name="offerAtMinute" type="number" defaultValue={w.offer?.atMinute ?? 45} disabled={!manager} />
              <Field label="Offer link" name="offerUrl" defaultValue={w.offer?.url ?? ""} hint="e.g. a checkout link from Payments" className="sm:col-span-2" disabled={!manager} />
              <Field label="Replay available for (hours)" name="replayHours" type="number" defaultValue={w.replayHours} disabled={!manager} />
              <Field label="Tag registrants" name="tags" defaultValue={w.tags.join(", ")} hint="comma-separated" disabled={!manager} />
              {manager ? <div className="sm:col-span-2"><SubmitButton>Save</SubmitButton></div> : null}
            </ActionForm>
          </CardBody>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader title="Registration page" description="Share it, use it in ads, or link a page's button to it." />
            <CardBody className="space-y-2 text-sm"><CopyLink url={url} /><p className="text-xs text-muted">Registrants get a confirmation, a reminder 1 hour before and a "we're live" email from your connected email account.</p></CardBody>
          </Card>
          {manager ? (
            <Card><CardHeader title="Delete webinar" /><CardBody><ActionForm action={deleteWebinarAction.bind(null, subAccountId, w.id)}><SubmitButton variant="danger" size="sm">Delete</SubmitButton></ActionForm></CardBody></Card>
          ) : null}
        </div>
      </div>
      <h2 className="mt-8 mb-3 text-base font-semibold text-ink">Registrations</h2>
      <div className={table.wrap}>
        <table className={table.table}>
          <thead className={table.head}><tr><th className={table.th}>Name</th><th className={table.th}>Session</th><th className={table.th}>Attended</th><th className={table.th}>Offer</th></tr></thead>
          <tbody>
            {regs.length === 0 ? <tr><td className={`${table.td} text-muted`} colSpan={4}>No registrations yet.</td></tr> : null}
            {regs.map((r) => (
              <tr key={r.id} className={table.row}>
                <td className={table.td}><Link href={`/s/${subAccountId}/contacts/${r.contactId}`} className="font-medium text-ink hover:underline">{r.name}</Link><p className="text-xs text-muted">{r.email}</p></td>
                <td className={`${table.td} text-muted`}>{TIME.format(r.sessionAt)}</td>
                <td className={table.td}>{r.attendedAt ? "Yes" : "—"}</td>
                <td className={table.td}>{r.offerClickedAt ? "Clicked" : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
