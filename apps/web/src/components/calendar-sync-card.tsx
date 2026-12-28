import { SYNC_PROVIDERS, type getCalendarConnection, type SyncProvider } from "@asr/core";
import { CALENDAR_LOGOS } from "./brand-logos";
import { disconnectCalendarSyncAction } from "@/app/s/[subAccountId]/calendars/actions";
import { ActionForm, SubmitButton } from "./action-form";
import { IntentLink as Link } from "./intent-link";
import { Badge, buttonClass, Card, CardBody, CardHeader } from "./ui";
import { zoneTime } from "@/lib/zone-time";

type Conn = Awaited<ReturnType<typeof getCalendarConnection>>;

/** Someone who takes this calendar's bookings, and their own connected calendar (null: not connected yet). */
export type SyncHost = { userId: string; name: string; provider: SyncProvider | null };

/**
 * Which hosts of a booking calendar have their own Google / Outlook connected. People connect it once, under
 * My profile → Calendar. A connection made on the calendar itself (no longer offered) still shows, to disconnect it.
 */
export function CalendarSyncCard({
  subAccountId,
  calendarId,
  connection,
  hosts,
  team,
  viewerId,
  switchedOn,
  notice,
  timeZone,
}: {
  subAccountId: string;
  calendarId: string;
  connection: Conn;
  hosts: SyncHost[];
  /** Round robin or collective (a team), rather than one host. */
  team: boolean;
  viewerId: string;
  switchedOn: boolean;
  notice?: string;
  timeZone?: string | null;
}) {
  return (
    <Card className="mt-6" data-testid="calendar-sync-card">
      <CardHeader
        title="Sync with Google or Outlook"
        description="Each host connects their own calendar once, under My profile → Calendar. It's used for every booking calendar they host."
        actions={connection ? <Badge tone={connection.lastError ? "warning" : "success"}>{connection.lastError ? "Needs attention" : "Connected"}</Badge> : null}
      />
      <CardBody className="space-y-4 text-sm">
        {notice ? <p className="rounded-lg bg-surface-muted px-3 py-2 text-ink">{notice}</p> : null}
        {connection ? (
          <div className="space-y-3 rounded-lg border border-line p-4">
            <p className="text-ink">
              <ProviderLogo provider={connection.provider as SyncProvider} />
              {SYNC_PROVIDERS[connection.provider as SyncProvider]} · <span className="font-medium">{connection.accountEmail}</span>
            </p>
            <p className="text-muted">
              Connected to this booking calendar itself, so new bookings go there. Once you disconnect it, hosts&apos; own calendars are used instead.
            </p>
            <p className="text-muted">{connection.lastSyncedAt ? `Last synced ${zoneTime(connection.lastSyncedAt, timeZone)}` : "Not synced yet."}</p>
            {connection.lastError ? (
              <p className="text-danger">
                Last problem: {connection.lastError.replace(/\.+$/, "")}. If it keeps happening, disconnect it here and have the host connect under My profile → Calendar.
              </p>
            ) : null}
            <ActionForm action={disconnectCalendarSyncAction.bind(null, subAccountId, calendarId)}>
              <SubmitButton variant="secondary" size="sm">Disconnect</SubmitButton>
            </ActionForm>
          </div>
        ) : null}
        {hosts.length ? (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {hosts.map((h) => (
              <li key={h.userId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <span className="min-w-0 truncate font-medium text-ink">
                  {h.name}
                  {h.userId === viewerId ? <span className="font-normal text-muted"> (you)</span> : null}
                </span>
                {h.provider ? (
                  <Badge tone="success">
                    <ProviderLogo provider={h.provider} />
                    {SYNC_PROVIDERS[h.provider]} connected
                  </Badge>
                ) : (
                  <Badge>Not connected yet</Badge>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">
            {team ? "Add team members" : "Choose a host"} under &quot;Who takes these bookings&quot; to sync this calendar with their Google or Outlook.
          </p>
        )}
        {switchedOn ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 grow basis-72 text-muted sm:max-w-2xl">Busy times there block slots here, and new bookings are added there. Everyone connects their own calendar, from their own login.</p>
            <Link href="/account/calendar" className={buttonClass("secondary", "sm")}>
              Open My profile → Calendar
            </Link>
          </div>
        ) : (
          <p className="text-muted">Calendar sync isn&apos;t switched on yet. Ask ASR to enable Google / Outlook sync.</p>
        )}
      </CardBody>
    </Card>
  );
}

function ProviderLogo({ provider }: { provider: SyncProvider }) {
  const Logo = CALENDAR_LOGOS[provider];
  return <Logo className="mr-1.5 inline size-4 align-[-2px]" />;
}
