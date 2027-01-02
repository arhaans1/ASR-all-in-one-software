import { createHash } from "node:crypto";
import { calendarZoomHosts, googleViaComposio, canManage, canSendEmail, getCalendar, getNotetakerSetup, getCalendarConnection, hostCalendarStatus, zoomConfigured, listAppointments, listCalendarMembers, listChannels, listHostCandidates, listPipelines, listProducts, listTemplates, formatMoney, oauthApp, parseNotifications, templateChoice, type SyncProvider } from "@asr/core";
import { CalendarSyncCard } from "@/components/calendar-sync-card";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { AppointmentList } from "@/components/appointment-list";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { audienceOrigin } from "@/lib/audience-origin";
import { requestOrigin } from "@/lib/actions";
import { getDatabase, withService } from "@asr/db";
import { asUser, requireModule } from "@/lib/session";
import { CalendarSettings } from "./calendar-settings";
import { NotificationsCard } from "./notifications-card";
import { TeamCard } from "./team-card";

export const metadata = { title: "Calendar settings" };

const NOTICES: Record<string, string> = {
  connected: "Connected. Busy times now block slots, and new bookings will appear in your calendar.",
  cancelled: "Connecting was cancelled.",
  error: "Couldn't connect the calendar. Please try again.",
};

export default async function CalendarPage({ params, searchParams }: { params: Promise<{ subAccountId: string; calendarId: string }>; searchParams: Promise<{ sync?: string }> }) {
  const { subAccountId, calendarId } = await params;
  const { sync } = await searchParams;
  const ctx = await requireModule(subAccountId, "calendars");
  if (!canManage(ctx.level) || !/^[0-9a-f-]{36}$/i.test(calendarId)) notFound();
  const data = await asUser(async (tx) => {
    const cal = await getCalendar(tx, subAccountId, calendarId);
    if (!cal) return null;
    const upcoming = await listAppointments(tx, subAccountId, { calendarId, from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 90 * 86_400_000) });
    const channels = await listChannels(tx, subAccountId).catch(() => []);
    const members = await listCalendarMembers(tx, calendarId);
    const candidates = await listHostCandidates(tx, subAccountId);
    const templates = (await listTemplates(tx, subAccountId, { approvedOnly: true }).catch(() => [])).map(templateChoice);
    // Paid bookings: active one-time products (people without Payments see none).
    const products = (await listProducts(tx, subAccountId).catch(() => []))
      .filter((p) => p.status === "active" && p.billing === "one_time")
      .map((p) => ({ id: p.id, label: `${p.name} · ${formatMoney(p.amount, p.currency)}` }));
    // Round robin lead assignment: the pipeline whose deal the booked member gets (people without Opportunities see none).
    const pipelines = await listPipelines(tx, subAccountId).catch(() => []);
    const email = await canSendEmail(tx, subAccountId, channels);
    const notetakerOn = (await getNotetakerSetup(tx, subAccountId))?.enabled ?? false;
    return { cal, notetakerOn, upcoming, channels, email, templates, members, candidates, products, pipelines, connection: await getCalendarConnection(tx, subAccountId, calendarId) };
  });
  if (!data) notFound();
  const { cal, upcoming, connection, channels, email, templates, members, candidates, products, pipelines } = data;
  const syncOn = (["google", "microsoft"] as SyncProvider[]).some((p) => oauthApp(p)) || googleViaComposio();
  // Google Meet needs a Google calendar to make the event in: each host's, or the calendar's own (older connections).
  const [hosts, zoomHosts] = await withService(getDatabase(), (tx) => Promise.all([hostCalendarStatus(tx, cal.id), calendarZoomHosts(tx, cal.id)]));
  const googleHosts = new Set(hosts.filter((h) => h.provider === "google").map((h) => h.userId));
  const hostIds = cal.kind === "round_robin" ? members.map((m) => m.userId) : cal.ownerUserId ? [cal.ownerUserId] : [];
  const missing = connection?.provider === "google" ? [] : hostIds.filter((id) => !googleHosts.has(id));
  const nameOf = (id: string) => candidates.find((c) => c.userId === id)?.name ?? "the host";
  const meetNote = !oauthApp("google") && !googleViaComposio()
    ? "Google sign-in isn't switched on yet (ASR needs to add its Google OAuth app), so no links can be made yet."
    : !hostIds.length && connection?.provider !== "google"
      ? "Choose a host (or round-robin team) first; the link is made in the host's own Google Calendar."
      : missing.length
        ? `No link until ${missing.map(nameOf).join(", ")} connect${missing.length === 1 ? "s" : ""} Google under My profile → Calendar.`
        : null;
  // Who takes the bookings, and which calendar each has connected under My profile → Calendar.
  const syncHosts = (cal.kind === "single" ? (cal.ownerUserId ? [cal.ownerUserId] : []) : members.map((m) => m.userId)).map((userId) => {
    const member = members.find((m) => m.userId === userId);
    return { userId, name: member?.name || member?.email || nameOf(userId), provider: hosts.find((h) => h.userId === userId)?.provider ?? null };
  });
  const zoomMissing = hostIds.filter((id) => !zoomHosts.includes(id));
  const zoomNote = !zoomConfigured()
    ? "Zoom isn't switched on yet (ASR needs to add its Composio key), so no Zoom links can be made yet."
    : !hostIds.length
      ? "Choose a host (or round-robin team) first; meetings are made in the host's own Zoom account."
      : zoomMissing.length
        ? `No Zoom link until ${zoomMissing.map(nameOf).join(", ")} connect${zoomMissing.length === 1 ? "s" : ""} Zoom under My profile → Calendar.`
        : null;
  // Each card remounts only when its OWN saved data changes, so saving one card never discards unsaved edits in another.
  const settingsInitial = {
    name: cal.name,
    description: cal.description,
    durationMinutes: cal.durationMinutes,
    slotIntervalMinutes: cal.slotIntervalMinutes,
    bufferMinutes: cal.bufferMinutes,
    bufferBeforeMinutes: cal.bufferBeforeMinutes ?? cal.bufferMinutes,
    minNoticeMinutes: cal.minNoticeMinutes,
    maxDaysAhead: cal.maxDaysAhead,
    timezone: cal.timezone,
    weeklyHours: cal.weeklyHours,
    blockedDates: cal.blockedDates,
    dateHours: cal.dateHours,
    bookingQuestions: cal.bookingQuestions,
    location: cal.location,
    confirmationMessage: cal.confirmationMessage,
    redirectUrl: cal.redirectUrl,
    tags: cal.tags,
    blockedTags: cal.blockedTags,
    meetingLink: (cal.meetingLink === "google_meet" || cal.meetingLink === "zoom" ? cal.meetingLink : "none") as "none" | "google_meet" | "zoom",
    autoRecordMeetings: cal.autoRecordMeetings,
    productId: cal.productId,
    seatsPerSlot: cal.seatsPerSlot,
    maxPerDay: cal.maxPerDay,
    lookBusyPercent: cal.lookBusyPercent,
    durationOptions: (cal.durationOptions ?? []).join(", "),
    hostName: cal.hostName,
    hostPhotoUrl: cal.hostPhotoUrl,
    color: cal.color,
    eventTitle: cal.eventTitle,
    inviteBooker: cal.inviteBooker,
    extraInvitees: cal.extraInvitees.join(", "),
  };
  const teamInitial = { kind: cal.kind, distribution: cal.distribution, assignLead: cal.assignLead, leadPipelineId: cal.leadPipelineId, visitorPicksHost: cal.visitorPicksHost, ownerUserId: cal.ownerUserId, members: members.map((m) => ({ userId: m.userId, name: m.name || m.email || "Team member", priority: m.priority, weeklyHours: m.weeklyHours ?? null })) };
  const notificationsInitial = parseNotifications(cal.notifications);
  return (
    <>
      <Link href={`/s/${subAccountId}/calendars`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Calendars
      </Link>
      <CalendarSettings
        key={cardKey(settingsInitial)}
        subAccountId={subAccountId}
        calendarId={cal.id}
        status={cal.status}
        bookingUrl={`${await audienceOrigin(subAccountId)}/book/${cal.id}`}
        embedUrl={`${await requestOrigin()}/book/${cal.id}?embed=1`}
        meetNote={meetNote}
        zoomNote={zoomNote}
        notetakerOn={data.notetakerOn}
        products={products}
        initial={settingsInitial}
      />
      <TeamCard
        key={cardKey(teamInitial)}
        subAccountId={subAccountId}
        calendarId={cal.id}
        calendarHours={cal.weeklyHours}
        candidates={candidates}
        pipelines={pipelines}
        initial={teamInitial}
      />
      <NotificationsCard
        key={cardKey(notificationsInitial)}
        subAccountId={subAccountId}
        calendarId={cal.id}
        initial={notificationsInitial}
        templates={templates}
        channels={{ email, whatsappQr: channels.some((c) => c.kind === "whatsapp_qr"), whatsappApi: channels.some((c) => c.kind === "whatsapp") }}
      />
      <CalendarSyncCard subAccountId={subAccountId} calendarId={cal.id} connection={connection} hosts={syncHosts} team={cal.kind !== "single"} viewerId={ctx.userId} switchedOn={syncOn} notice={sync ? NOTICES[sync] : undefined} timeZone={ctx.subAccount.timezone} />
      <Card className="mt-6">
        <CardHeader title="Appointments" description="Next 90 days on this calendar." />
        <CardBody>{upcoming.length ? <AppointmentList rows={upcoming} subAccountId={subAccountId} viewerId={ctx.userId} /> : <p className="text-sm text-muted">Nothing booked yet.</p>}</CardBody>
      </Card>
    </>
  );
}

/** A React key from a card's own data: the card starts over only when that data changed. */
const cardKey = (data: unknown) => createHash("sha1").update(JSON.stringify(data)).digest("base64url");
