import { canManage, getCalendar, listAppointments } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppointmentList } from "@/components/appointment-list";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { CalendarSettings } from "./calendar-settings";

export const metadata = { title: "Calendar settings" };

export default async function CalendarPage({ params }: { params: Promise<{ subAccountId: string; calendarId: string }> }) {
  const { subAccountId, calendarId } = await params;
  const ctx = await requireModule(subAccountId, "calendars");
  if (!canManage(ctx.level) || !/^[0-9a-f-]{36}$/i.test(calendarId)) notFound();
  const data = await asUser(async (tx) => {
    const cal = await getCalendar(tx, subAccountId, calendarId);
    if (!cal) return null;
    const upcoming = await listAppointments(tx, subAccountId, { calendarId, from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 90 * 86_400_000) });
    return { cal, upcoming };
  });
  if (!data) notFound();
  const { cal, upcoming } = data;
  return (
    <>
      <Link href={`/s/${subAccountId}/calendars`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Calendars
      </Link>
      <CalendarSettings
        key={cal.updatedAt.toISOString()}
        subAccountId={subAccountId}
        calendarId={cal.id}
        status={cal.status}
        bookingUrl={`${await requestOrigin()}/book/${cal.id}`}
        initial={{
          name: cal.name,
          description: cal.description,
          durationMinutes: cal.durationMinutes,
          slotIntervalMinutes: cal.slotIntervalMinutes,
          bufferMinutes: cal.bufferMinutes,
          minNoticeMinutes: cal.minNoticeMinutes,
          maxDaysAhead: cal.maxDaysAhead,
          timezone: cal.timezone,
          weeklyHours: cal.weeklyHours,
          blockedDates: cal.blockedDates,
          location: cal.location,
          confirmationMessage: cal.confirmationMessage,
          tags: cal.tags,
          blockedTags: cal.blockedTags,
        }}
      />
      <Card className="mt-6">
        <CardHeader title="Appointments" description="Next 90 days on this calendar." />
        <CardBody>{upcoming.length ? <AppointmentList rows={upcoming} subAccountId={subAccountId} /> : <p className="text-sm text-muted">Nothing booked yet.</p>}</CardBody>
      </Card>
    </>
  );
}
