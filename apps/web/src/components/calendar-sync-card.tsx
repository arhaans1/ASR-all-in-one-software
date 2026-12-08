import { SYNC_PROVIDERS, type getCalendarConnection, type SyncProvider } from "@asr/core";
import { CALENDAR_LOGOS } from "./brand-logos";
import { ConnectButton } from "./connect-button";
import { disconnectCalendarSyncAction } from "@/app/s/[subAccountId]/calendars/actions";
import { ActionForm, SubmitButton } from "./action-form";
import { Badge, Card, CardBody, CardHeader } from "./ui";
import { zoneTime } from "@/lib/zone-time";

type Conn = Awaited<ReturnType<typeof getCalendarConnection>>;

/** Connect a booking calendar to Google / Outlook. */
export function CalendarSyncCard({ subAccountId, calendarId, connection, available, notice, timeZone }: { timeZone?: string | null; subAccountId: string; calendarId: string; connection: Conn; available: SyncProvider[]; notice?: string }) {
  return (
    <Card className="mt-6">
      <CardHeader
        title="Sync with Google or Outlook"
        description="Busy times in your own calendar block those slots here, and new bookings appear there. Cancelled bookings are removed."
        actions={connection ? <Badge tone={connection.lastError ? "warning" : "success"}>{connection.lastError ? "Needs attention" : "Connected"}</Badge> : null}
      />
      <CardBody className="space-y-3 text-sm">
        {notice ? <p className="rounded-lg bg-surface-muted px-3 py-2 text-ink">{notice}</p> : null}
        {connection ? (
          <>
            <p className="text-ink">
              {(() => { const L = CALENDAR_LOGOS[connection.provider as SyncProvider]; return <L className="mr-1.5 inline size-4 align-[-2px]" />; })()}
              {SYNC_PROVIDERS[connection.provider as SyncProvider]} · <span className="font-medium">{connection.accountEmail}</span>
            </p>
            <p className="text-muted">{connection.lastSyncedAt ? `Last synced ${zoneTime(connection.lastSyncedAt, timeZone)}` : "Not synced yet."}</p>
            {connection.lastError ? <p className="text-danger">Last problem: {connection.lastError.replace(/\.+$/, "")}. If it keeps happening, disconnect and connect again.</p> : null}
            <ActionForm action={disconnectCalendarSyncAction.bind(null, subAccountId, calendarId)}>
              <SubmitButton variant="secondary" size="sm">Disconnect</SubmitButton>
            </ActionForm>
          </>
        ) : available.length ? (
          <div className="flex flex-wrap gap-2">
            {available.map((p) => (
              <ConnectButton key={p} href={`/api/calendar-oauth/${p}/start?calendar=${calendarId}&sub=${subAccountId}`} brand={p} provider={SYNC_PROVIDERS[p]} size="sm">
                Connect {SYNC_PROVIDERS[p]}
              </ConnectButton>
            ))}
          </div>
        ) : (
          <p className="text-muted">Calendar sync isn't switched on yet. Ask ASR to enable Google / Outlook sync.</p>
        )}
      </CardBody>
    </Card>
  );
}
