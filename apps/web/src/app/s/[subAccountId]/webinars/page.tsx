import { canManage, listWebinars } from "@asr/core";
import { Presentation } from "lucide-react";
import { RowLink } from "@/components/row-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, EmptyState, Field, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { createWebinarAction } from "./actions";

export const metadata = { title: "Webinars" };
// A live webinar's start in its own time zone, the one its times are set in.
const TIME: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

export default async function WebinarsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "webinars");
  const list = await asUser((tx) => listWebinars(tx, subAccountId));
  const create = canManage(ctx.level) ? (
    <FormDialog trigger="New webinar" title="New webinar" description="Live (your YouTube Live / Zoom) or evergreen (a recording replayed at set times)." action={createWebinarAction.bind(null, subAccountId)} submitLabel="Create">
      <Field label="Title" name="title" required autoFocus placeholder="e.g. Conceive Naturally Masterclass" />
    </FormDialog>
  ) : null;
  return (
    <>
      <PageHeader title="Webinars" description="Registration page, reminder emails, a webinar room with your offer, and attendance tracking." actions={create} />
      {list.length === 0 ? (
        <EmptyState icon={Presentation} title="No webinars yet" action={create}>Run a masterclass that sells: registrations, reminders and an offer button at the right moment.</EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}><tr><th className={table.th}>Webinar</th><th className={table.th}>Schedule</th><th className={table.th}>Registered</th><th className={table.th}>Attended</th><th className={table.th}>Clicked offer</th></tr></thead>
            <tbody>
              {list.map((w) => (
                <tr data-click-row="" key={w.id} className={table.row}>
                  <td className={table.td}><RowLink href={`/s/${subAccountId}/webinars/${w.id}`} className="font-medium text-ink hover:underline">{w.title}</RowLink> {w.status === "published" ? <Badge tone="success">Live</Badge> : <Badge>Draft</Badge>}</td>
                  <td className={`${table.td} text-muted`}>{w.kind === "live" ? (w.startsAt ? zoneTime(w.startsAt, w.timezone, TIME) : "—") : `Daily ${w.dailyTimes.join(", ")}`}</td>
                  <td className={table.td}>{w.registered}</td>
                  <td className={table.td}>{w.attended}{w.registered ? ` (${Math.round((w.attended / w.registered) * 100)}%)` : ""}</td>
                  <td className={table.td}>{w.clicked}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
