import { getMyCalendarConnection, getMyZoomConnection, isPlatformAdmin, oauthApp, SYNC_PROVIDERS, zoomConfigured, type SyncProvider } from "@asr/core";
import { CalendarDays, CheckCircle2, TriangleAlert, Video } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { homeSections } from "@/components/shell/home-sections";
import { AppShell } from "@/components/shell/app-shell";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asUser, requireUser } from "@/lib/session";
import { disconnectMyCalendarAction, disconnectMyZoomAction } from "./actions";

export const metadata = { title: "Your calendar" };

const ZOOM_NOTICES: Record<string, string> = {
  connected: "Zoom connected. Calendars you host that are set to Zoom now get a Zoom link for every booking.",
  pending: "Zoom hasn't finished connecting yet. If you approved it, wait a moment and reload this page.",
  failed: "Zoom wasn't connected. Please try again.",
  error: "Couldn't start connecting Zoom. Please try again.",
};

const NOTICES: Record<string, string> = {
  connected: "Connected. Your busy times now block your booking slots, and new bookings (with Meet links) go into your calendar.",
  cancelled: "Connecting was cancelled.",
  error: "Couldn't connect. Please try again.",
};

/** Each person connects their own Google or Outlook calendar once; it's used for every calendar they host. */
export default async function YourCalendarPage({ searchParams }: { searchParams: Promise<{ sync?: string; zoom?: string }> }) {
  const user = await requireUser();
  const { sync, zoom: zoomNotice } = await searchParams;
  const [conn, zoom, superAdmin] = await asUser(async (tx) => [await getMyCalendarConnection(tx, user.sub), await getMyZoomConnection(tx, user.sub), await isPlatformAdmin(tx)] as const);
  const available = (["google", "microsoft"] as SyncProvider[]).filter((p) => oauthApp(p));
  return (
    <AppShell sections={homeSections(superAdmin)} current={{ name: "ASR All-in-One", subtitle: "Your account" }}>
      <PageHeader title="Your calendar" description="Connect your own calendar once. It's used for every booking calendar you host, including round-robin teams." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card className="h-fit">
          <CardHeader title="Connected calendar" />
          <CardBody className="space-y-4 text-sm">
            {sync && NOTICES[sync] ? <p className="rounded-lg bg-surface-muted px-3 py-2 text-ink" role="status">{NOTICES[sync]}</p> : null}
            {conn ? (
              <>
                <p className="flex items-center gap-2 text-ink">
                  <CheckCircle2 className="size-4 text-success" /> {SYNC_PROVIDERS[conn.provider as SyncProvider]}: <b>{conn.accountEmail}</b>
                </p>
                {conn.lastError ? (
                  <p className="flex items-start gap-2 text-warning">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" /> Last problem: {conn.lastError}. Reconnect if it keeps happening.
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  {available.map((p) => (
                    <a key={p} href={`/api/calendar-oauth/${p}/start?for=me`} className="inline-flex h-9 items-center rounded-lg border border-line px-3 font-medium text-ink hover:bg-surface-muted">
                      Reconnect {SYNC_PROVIDERS[p]}
                    </a>
                  ))}
                  <ActionForm action={disconnectMyCalendarAction}>
                    <SubmitButton variant="ghost" className="text-danger" aria-label={`Disconnect ${SYNC_PROVIDERS[conn.provider as SyncProvider]}`}>
                      Disconnect
                    </SubmitButton>
                  </ActionForm>
                </div>
              </>
            ) : available.length ? (
              <div className="flex flex-wrap gap-2">
                {available.map((p) => (
                  <a key={p} href={`/api/calendar-oauth/${p}/start?for=me`} className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand px-4 font-semibold text-white hover:opacity-90">
                    <CalendarDays className="size-4" /> Connect {SYNC_PROVIDERS[p]}
                  </a>
                ))}
              </div>
            ) : (
              <p className="text-muted">Calendar connections aren&apos;t switched on yet. ASR needs to add its Google (and Microsoft) sign-in app first.</p>
            )}
          </CardBody>
        </Card>
        <Card className="h-fit lg:col-start-1">
          <CardHeader title="Zoom" description="For calendars set to give every booking a Zoom link. Meetings are made in your own Zoom account; only you get the start link." />
          <CardBody className="space-y-4 text-sm">
            {zoomNotice && ZOOM_NOTICES[zoomNotice] ? <p className="rounded-lg bg-surface-muted px-3 py-2 text-ink" role="status">{ZOOM_NOTICES[zoomNotice]}</p> : null}
            {!zoomConfigured() ? (
              <p className="text-muted">Zoom isn&apos;t switched on yet.</p>
            ) : zoom?.status === "active" ? (
              <>
                <p className="flex items-center gap-2 text-ink">
                  <CheckCircle2 className="size-4 text-success" /> Zoom is connected.
                </p>
                {zoom.lastError ? (
                  <p className="flex items-start gap-2 text-warning">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" /> Last problem: {zoom.lastError}. Reconnect if it keeps happening.
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <a href="/api/zoom/connect" className="inline-flex h-9 items-center rounded-lg border border-line px-3 font-medium text-ink hover:bg-surface-muted">Reconnect Zoom</a>
                  <ActionForm action={disconnectMyZoomAction}>
                    <SubmitButton variant="ghost" className="text-danger" aria-label="Disconnect Zoom">
                      Disconnect
                    </SubmitButton>
                  </ActionForm>
                </div>
              </>
            ) : (
              <>
                <a href="/api/zoom/connect" className="inline-flex h-10 w-fit items-center gap-2 rounded-lg bg-brand px-4 font-semibold text-white hover:opacity-90">
                  <Video className="size-4" /> Connect Zoom
                </a>
                <p className="text-xs text-muted">Zoom&apos;s approval screen names Composio, the service we use to connect Zoom. Needs a paid Zoom plan for meetings over 40 minutes.</p>
              </>
            )}
          </CardBody>
        </Card>
        <Card className="h-fit lg:col-start-2 lg:row-start-1">
          <CardHeader title="What it does" />
          <CardBody className="space-y-2 text-sm text-muted">
            <p>Times you're busy in your calendar aren't offered to people booking you.</p>
            <p>Bookings you host are added to your calendar, moved when rescheduled and removed when cancelled.</p>
            <p>With Google, calendars set to &quot;Google Meet&quot; get a Meet link for every booking, in the event, the confirmation page and messages.</p>
            <p>We only read free/busy times and manage the events we create.</p>
          </CardBody>
        </Card>
      </div>
    </AppShell>
  );
}
