import { SYNC_PROVIDERS, type getCalendarConnection, type SyncProvider } from "@asr/core";
import { CalendarSync } from "lucide-react";
import { disconnectCalendarSyncAction } from "@/app/s/[subAccountId]/calendars/actions";
import { ActionForm, SubmitButton } from "./action-form";
import { Badge, ButtonLink, Card, CardBody, CardHeader } from "./ui";

type Conn = Awaited<ReturnType<typeof getCalendarConnection>>;
const TIME = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });

/** Connect a booking calendar to Google / Outlook. */
export function CalendarSyncCard({ subAccountId, calendarId, connection, available, notice }: { subAccountId: string; calendarId: string; connection: Conn; available: SyncProvider[]; notice?: string }) {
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
              <CalendarSync className="mr-1.5 inline size-4 text-muted" />
              {SYNC_PROVIDERS[connection.provider as SyncProvider]} · <span className="font-medium">{connection.accountEmail}</span>
            </p>
            <p className="text-muted">{connection.lastSyncedAt ? `Last synced ${TIME.format(connection.lastSyncedAt)}` : "Not synced yet."}</p>
            {connection.lastError ? <p className="text-danger">Last problem: {connection.lastError.replace(/\.+$/, "")}. If it keeps happening, disconnect and connect again.</p> : null}
            <ActionForm action={disconnectCalendarSyncAction.bind(null, subAccountId, calendarId)}>
              <SubmitButton variant="secondary" size="sm">Disconnect</SubmitButton>
            </ActionForm>
          </>
        ) : available.length ? (
          <div className="flex flex-wrap gap-2">
            {available.map((p) => (
              <ButtonLink key={p} href={`/api/calendar-oauth/${p}/start?calendar=${calendarId}&sub=${subAccountId}`} variant="secondary" size="sm" prefetch={false}>
                Connect {SYNC_PROVIDERS[p]}
              </ButtonLink>
            ))}
          </div>
        ) : (
          <p className="text-muted">Calendar sync isn't switched on yet. Ask ASR to enable Google / Outlook sync.</p>
        )}
      </CardBody>
    </Card>
  );
}
