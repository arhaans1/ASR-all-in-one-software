import { getMyCalendarConnections, getMyZoomConnection, oauthApp, SYNC_PROVIDERS, zoomConfigured, type SyncProvider } from "@asr/core";
import { CalendarClock, CheckCircle2, Link2, ShieldCheck, TriangleAlert } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CALENDAR_LOGOS, ZoomLogo } from "@/components/brand-logos";
import { ConnectButton } from "@/components/connect-button";
import { Badge, Card, CardBody } from "@/components/ui";
import { asUser, requireUser } from "@/lib/session";
import { SectionHeader } from "../section-header";
import { disconnectMyCalendarAction, disconnectMyComposioGoogleAction, disconnectMyZoomAction } from "./actions";

export const metadata = { title: "Calendar" };

const ZOOM_NOTICES: Record<string, string> = {
  connected: "Zoom connected. Calendars you host that are set to Zoom now get a Zoom link for every booking.",
  pending: "Zoom hasn't finished connecting yet. If you approved it, wait a moment and reload this page.",
  failed: "Zoom wasn't connected. Please try again.",
  error: "Couldn't start connecting Zoom. Please try again.",
  setup: "Zoom can't be connected right now: its connection isn't set up correctly on our side. We've logged it for the team; please try again later.",
};

const GCAL_NOTICES: Record<string, string> = {
  connected: "Google Calendar connected. Your busy times now block your booking slots, and new bookings (with Meet links) go into your calendar.",
  pending: "Google Calendar hasn't finished connecting yet. If you approved it, wait a moment and reload this page.",
  failed: "Google Calendar wasn't connected. Please try again.",
  error: "Couldn't start connecting Google Calendar. Please try again.",
  setup: "Google Calendar can't be connected right now: its connection isn't set up correctly on our side. We've logged it for the team; please try again later.",
};

const NOTICES: Record<string, string> = {
  connected: "Connected. Your busy times now block your booking slots, and new bookings (with Meet links) go into your calendar.",
  cancelled: "Connecting was cancelled.",
  error: "Couldn't connect. Please try again.",
};

/** Each person connects their own Google or Outlook calendar once; it's used for every calendar they host. */
export default async function YourCalendarPage({ searchParams }: { searchParams: Promise<{ sync?: string; zoom?: string; gcal?: string }> }) {
  const user = await requireUser();
  const { sync, zoom: zoomNotice, gcal } = await searchParams;
  const [conns, zoom] = await asUser(async (tx) => [await getMyCalendarConnections(tx, user.sub), await getMyZoomConnection(tx, user.sub)] as const);
  const conn = conns.direct;
  // New connections and reconnects go through ASR's own Google app (verified); Composio only when that isn't set up
  // or GOOGLE_CALENDAR_VIA_COMPOSIO=true forces it. A Google Calendar already connected through Composio keeps working.
  const viaComposio = conns.composioEnabled;
  const available = (["google", "microsoft"] as SyncProvider[]).filter((p) => oauthApp(p));
  const connectable = available.filter((p) => !(viaComposio && p === "google"));
  const googleConnectHref = viaComposio ? "/api/google-calendar/connect" : "/api/calendar-oauth/google/start?for=me";
  const composioActive = conns.active === "composio_google";
  const ZoomNoticeTone = zoomNotice === "setup" || zoomNotice === "error" || zoomNotice === "failed" ? "alert" : "status";
  const gcalTone = gcal === "setup" || gcal === "error" || gcal === "failed" ? "alert" : "status";
  return (
    <>
      <SectionHeader title="Calendar" description="Connect your own calendar once. It's used for every booking calendar you host, including round-robin teams." />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-6">
          <Card data-testid="calendar-card">
            <IntegrationHeader
              logo={conn ? (() => { const L = CALENDAR_LOGOS[conn.provider as SyncProvider]; return <L className="size-7" />; })() : composioActive ? <CALENDAR_LOGOS.google className="size-7" /> : <span className="flex gap-1"><CALENDAR_LOGOS.google className="size-7" />{available.includes("microsoft") ? <CALENDAR_LOGOS.microsoft className="size-6 self-center" /> : null}</span>}
              title="Connected calendar"
              description="Google Calendar or Outlook. Busy times block your booking slots; bookings go into it."
              status={conns.active ? (conns.lastError ? "attention" : "connected") : "off"}
            />
            <CardBody className="space-y-4 text-sm">
              {sync && NOTICES[sync] ? <p className="rounded-lg bg-surface-muted px-3 py-2 text-ink" role="status">{NOTICES[sync]}</p> : null}
              {gcal && GCAL_NOTICES[gcal] ? (
                <p className={`rounded-lg px-3 py-2 text-ink ${gcalTone === "alert" ? "border border-danger/30 bg-danger/10" : "bg-surface-muted"}`} role={gcalTone}>
                  {GCAL_NOTICES[gcal]}
                </p>
              ) : null}
              {conn ? (
                <>
                  <p className="flex items-center gap-2 text-ink">
                    <CheckCircle2 className="size-4 shrink-0 text-success" /> {SYNC_PROVIDERS[conn.provider as SyncProvider]}: <b className="truncate">{conn.accountEmail}</b>
                  </p>
                  {conn.lastError ? (
                    <p className="flex items-start gap-2 text-warning">
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" /> Last problem: {conn.lastError}. Reconnect if it keeps happening.
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    {available.map((p) => (
                      <ConnectButton key={p} href={p === "google" ? googleConnectHref : `/api/calendar-oauth/${p}/start?for=me`} brand={p} provider={SYNC_PROVIDERS[p]} size="sm">
                        Reconnect {SYNC_PROVIDERS[p]}
                      </ConnectButton>
                    ))}
                    <ActionForm action={disconnectMyCalendarAction}>
                      <SubmitButton variant="ghost" className="text-danger" aria-label={`Disconnect ${SYNC_PROVIDERS[conn.provider as SyncProvider]}`}>
                        Disconnect
                      </SubmitButton>
                    </ActionForm>
                  </div>
                </>
              ) : composioActive ? (
                <div data-testid="composio-google">
                  <p className="flex items-center gap-2 text-ink">
                    <CheckCircle2 className="size-4 shrink-0 text-success" /> Google Calendar{conns.accountEmail ? <>: <b className="truncate">{conns.accountEmail}</b></> : " is connected."}
                  </p>
                  {conns.lastError ? (
                    <p className="mt-3 flex items-start gap-2 text-warning">
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" /> Last problem: {conns.lastError}. Reconnect if it keeps happening.
                    </p>
                  ) : null}
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <ConnectButton href={googleConnectHref} brand="google" provider="Google Calendar" size="sm">Reconnect Google Calendar</ConnectButton>
                    <ActionForm action={disconnectMyComposioGoogleAction}>
                      <SubmitButton variant="ghost" className="text-danger" aria-label="Disconnect Google Calendar">
                        Disconnect
                      </SubmitButton>
                    </ActionForm>
                  </div>
                  <p className="mt-3 text-xs text-muted">
                    {viaComposio
                      ? "Connected through Composio, the service we also use for Zoom."
                      : "Connected through Composio, the service we also use for Zoom. It keeps working; Reconnect moves it to our own Google connection."}
                  </p>
                </div>
              ) : viaComposio || connectable.length ? (
                <>
                  {conns.composioGoogle?.status === "active" && !conns.composioInUse ? (
                    <p className="text-warning">Your Google Calendar connection needs to be made again. Connect it below.</p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    {viaComposio ? (
                      <ConnectButton href="/api/google-calendar/connect" brand="google" provider="Google Calendar">Connect Google Calendar</ConnectButton>
                    ) : null}
                    {connectable.map((p) => (
                      <ConnectButton key={p} href={`/api/calendar-oauth/${p}/start?for=me`} brand={p} provider={SYNC_PROVIDERS[p]}>
                        Connect {SYNC_PROVIDERS[p]}
                      </ConnectButton>
                    ))}
                  </div>
                  {viaComposio ? <p className="text-xs text-muted">Google&apos;s approval screen names Composio, the service we use to connect Google Calendar (and Zoom).</p> : null}
                </>
              ) : (
                <p className="text-muted">Calendar connections aren&apos;t switched on yet. ASR needs to add its Google (and Microsoft) sign-in app first.</p>
              )}
            </CardBody>
          </Card>

          <Card data-testid="zoom-card">
            <IntegrationHeader
              logo={<ZoomLogo className="size-7" />}
              title="Zoom"
              description="For calendars set to give every booking a Zoom link. Meetings are made in your own Zoom account; only you get the start link."
              status={!zoomConfigured() ? "unavailable" : zoom?.status === "active" ? (zoom.lastError ? "attention" : "connected") : "off"}
            />
            <CardBody className="space-y-4 text-sm">
              {zoomNotice && ZOOM_NOTICES[zoomNotice] ? (
                <p className={`rounded-lg px-3 py-2 text-ink ${ZoomNoticeTone === "alert" ? "border border-danger/30 bg-danger/10" : "bg-surface-muted"}`} role={ZoomNoticeTone}>
                  {ZOOM_NOTICES[zoomNotice]}
                </p>
              ) : null}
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
                  <div className="flex flex-wrap items-center gap-2">
                    <ConnectButton href="/api/zoom/connect" brand="zoom" provider="Zoom" size="sm">Reconnect Zoom</ConnectButton>
                    <ActionForm action={disconnectMyZoomAction}>
                      <SubmitButton variant="ghost" className="text-danger" aria-label="Disconnect Zoom">
                        Disconnect
                      </SubmitButton>
                    </ActionForm>
                  </div>
                </>
              ) : (
                <>
                  <ConnectButton href="/api/zoom/connect" brand="zoom" provider="Zoom">Connect Zoom</ConnectButton>
                  <p className="text-xs text-muted">Zoom&apos;s approval screen names Composio, the service we use to connect Zoom. Needs a paid Zoom plan for meetings over 40 minutes.</p>
                </>
              )}
            </CardBody>
          </Card>
        </div>

        <Card className="lg:sticky lg:top-6">
          <div className="border-b border-line px-5 py-4">
            <h2 className="text-sm font-semibold text-ink">What it does</h2>
          </div>
          <CardBody>
            <ul className="space-y-4 text-sm">
              <WhatItem icon={CalendarClock} title="No double bookings">Times you&apos;re busy in your calendar aren&apos;t offered to people booking you.</WhatItem>
              <WhatItem icon={Link2} title="Bookings stay in sync">Bookings you host are added to your calendar, moved when rescheduled and removed when cancelled.</WhatItem>
              <WhatItem logo={<CALENDAR_LOGOS.google className="size-4" />} title="Google Meet links">With Google, calendars set to &quot;Google Meet&quot; get a Meet link for every booking, in the event, the confirmation page and messages.</WhatItem>
              <WhatItem logo={<ZoomLogo className="size-4" />} title="Zoom links">With Zoom connected, calendars set to &quot;Zoom&quot; get a meeting in your Zoom account for every booking.</WhatItem>
              <WhatItem icon={ShieldCheck} title="Private by design">We only read free/busy times and manage the events we create.</WhatItem>
            </ul>
          </CardBody>
        </Card>
      </div>
    </>
  );
}

const STATUS = {
  connected: { tone: "success", label: "Connected" },
  attention: { tone: "warning", label: "Needs attention" },
  off: { tone: "neutral", label: "Not connected" },
  unavailable: { tone: "neutral", label: "Not available" },
} as const;

function IntegrationHeader({ logo, title, description, status }: { logo: React.ReactNode; title: string; description: string; status: keyof typeof STATUS }) {
  const s = STATUS[status];
  return (
    <div className="flex items-start gap-3 border-b border-line px-5 py-4">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-line bg-white dark:bg-white/95">{logo}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          <Badge tone={s.tone}>{s.label}</Badge>
        </div>
        <p className="mt-0.5 text-sm text-muted">{description}</p>
      </div>
    </div>
  );
}

function WhatItem({ icon: Icon, logo, title, children }: { icon?: React.ComponentType<{ className?: string }>; logo?: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-muted text-muted">{Icon ? <Icon className="size-4" /> : logo}</span>
      <div>
        <p className="font-medium text-ink">{title}</p>
        <p className="text-muted">{children}</p>
      </div>
    </li>
  );
}
