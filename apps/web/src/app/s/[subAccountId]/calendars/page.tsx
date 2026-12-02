import { canManage, listAppointments, listCalendars } from "@asr/core";
import { CalendarDays, ExternalLink } from "lucide-react";
import Link from "next/link";
import { AppointmentList } from "@/components/appointment-list";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, CardBody, CardHeader, EmptyState, Field, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createCalendarAction } from "./actions";

export const metadata = { title: "Calendars" };

export default async function CalendarsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "calendars");
  const now = new Date();
  const { cals, upcoming } = await asUser(async (tx) => ({
    cals: await listCalendars(tx, subAccountId),
    upcoming: await listAppointments(tx, subAccountId, { from: new Date(now.getTime() - 12 * 3_600_000), to: new Date(now.getTime() + 30 * 86_400_000) }),
  }));
  const manager = canManage(ctx.level);
  const create = manager ? (
    <FormDialog trigger="New calendar" title="New calendar" description="Starts with Mon–Fri 10:00–18:00 and Sat 10:00–14:00, 30-minute slots. Change anything after." action={createCalendarAction.bind(null, subAccountId)} submitLabel="Create calendar">
      <Field label="Name" name="name" required autoFocus placeholder="e.g. Free consultation" />
    </FormDialog>
  ) : null;

  return (
    <>
      <PageHeader title="Calendars" description="Let people book time with you. Bookings create or update the contact automatically." actions={create} />
      {cals.length === 0 ? (
        <EmptyState icon={CalendarDays} title="No calendars yet" action={create}>
          Create a booking calendar, then share its link or add it to a page.
        </EmptyState>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
          <Card>
            <CardHeader title="Upcoming appointments" description="The next 30 days." />
            <CardBody>
              {upcoming.length ? <AppointmentList rows={upcoming} subAccountId={subAccountId} viewerId={ctx.userId} /> : <p className="text-sm text-muted">Nothing booked yet.</p>}
            </CardBody>
          </Card>
          <div className="space-y-3">
            {cals.map((c) => (
              <Card key={c.id} className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    {manager ? (
                      <Link href={`/s/${subAccountId}/calendars/${c.id}`} className="font-medium text-ink hover:underline">{c.name}</Link>
                    ) : (
                      <p className="font-medium text-ink">{c.name}</p>
                    )}
                    <p className="text-xs text-muted">{c.durationMinutes} min · {c.upcoming} upcoming</p>
                  </div>
                  {c.status === "active" ? <Badge tone="success">Open</Badge> : <Badge>Paused</Badge>}
                </div>
                <a href={`/book/${c.id}`} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-sm text-brand hover:underline">
                  Booking page <ExternalLink className="size-3.5" />
                </a>
              </Card>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
