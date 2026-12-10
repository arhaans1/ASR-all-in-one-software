import { listPushDevices, pushPublicKey } from "@asr/core";
import { BellRing, Smartphone } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { AppShell } from "@/components/shell/app-shell";
import { Card, CardBody, CardHeader, PageHeader, formatDate } from "@/components/ui";
import { asUser, requireUser } from "@/lib/session";
import { removePushDeviceAction, sendTestPushAction } from "./actions";
import { PushSettings } from "./push-settings";

export const metadata = { title: "Notifications" };

/** Phone and desktop notifications (Web Push) for new messages assigned to you and team alerts. */
export default async function NotificationsPage() {
  await requireUser();
  const devices = await asUser((tx) => listPushDevices(tx));
  const publicKey = pushPublicKey();
  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Your account" }}>
      <PageHeader title="Notifications" description="Get a notification on your phone or computer when a contact messages a conversation assigned to you, and for team alerts." />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-6">
          <Card data-testid="push-card">
            <CardHeader title="This device" description="Turn notifications on in each browser or installed app where you want them." />
            <CardBody>
              <PushSettings publicKey={publicKey} />
            </CardBody>
          </Card>
          <Card data-testid="push-devices">
            <CardHeader
              title="Your devices"
              description="Devices that get your notifications. Remove any you no longer use."
              actions={devices.length ? (
                <ActionForm action={sendTestPushAction}>
                  <SubmitButton variant="secondary" size="sm">Send a test</SubmitButton>
                </ActionForm>
              ) : null}
            />
            <CardBody className="text-sm">
              {devices.length ? (
                <ul className="divide-y divide-line">
                  {devices.map((d) => (
                    <li key={d.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0" data-testid="push-device">
                      <Smartphone className="size-4 shrink-0 text-muted" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-ink">{d.label}</p>
                        <p className="text-xs text-muted">
                          Added {formatDate(new Date(d.createdAt))}
                          {d.lastSentAt ? ` · last notified ${formatDate(new Date(d.lastSentAt))}` : ""}
                        </p>
                      </div>
                      <ActionForm action={removePushDeviceAction}>
                        <input type="hidden" name="id" value={d.id} />
                        <SubmitButton variant="ghost" size="sm" confirm="Remove this device? It stops getting notifications.">Remove</SubmitButton>
                      </ActionForm>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted">No devices yet.</p>
              )}
            </CardBody>
          </Card>
        </div>
        <Card>
          <CardHeader title="What you'll get" />
          <CardBody className="space-y-3 text-sm text-muted">
            <p className="flex gap-2"><BellRing className="mt-0.5 size-4 shrink-0 text-brand" /> New messages from contacts in conversations assigned to you (one notification per conversation, grouped if several arrive together).</p>
            <p className="flex gap-2"><BellRing className="mt-0.5 size-4 shrink-0 text-brand" /> Team alerts, such as a WhatsApp number that stopped working.</p>
            <p>On iPhone and iPad, add the app to your Home Screen first (Share, then Add to Home Screen), open it from there and turn notifications on inside it.</p>
            <p>Tapping a notification opens the conversation.</p>
          </CardBody>
        </Card>
      </div>
    </AppShell>
  );
}
