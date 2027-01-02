import { getMyNotificationSettings, listPushDevices, nativePushReady, pushPublicKey } from "@asr/core";
import { BellRing, Smartphone } from "lucide-react";
import { NotificationMatrix } from "@/components/notification-matrix";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, CardBody, CardHeader, formatDate } from "@/components/ui";
import { nativeApp } from "@/lib/native-app";
import { asUser, requireUser } from "@/lib/session";
import { SectionHeader } from "../section-header";
import { removePushDeviceAction, resetMyNotificationSettingsAction, saveMyNotificationSettingsAction, sendTestPushAction } from "./actions";
import { NativePushSettings } from "./native-push-settings";
import { PushSettings } from "./push-settings";

export const metadata = { title: "Notifications" };

/** Phone and desktop notifications (Web Push, and the ASR CRM phone app) for contacts' new messages and team alerts. */
export default async function NotificationsPage() {
  const user = await requireUser();
  const [devices, settings] = await asUser(async (tx) => [await listPushDevices(tx), await getMyNotificationSettings(tx, user.sub)] as const);
  const publicKey = pushPublicKey();
  const phoneApp = await nativeApp();
  return (
    <>
      <SectionHeader title="Notifications" description="Choose which devices get your notifications, and what you hear about." />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-6">
          <Card data-testid="push-card">
            <CardHeader title={phoneApp ? "This phone" : "This device"} description={phoneApp ? "Notifications from the ASR CRM app on this phone." : "Turn notifications on in each browser or installed app where you want them."} />
            <CardBody>
              {phoneApp ? <NativePushSettings ready={nativePushReady(phoneApp)} /> : <PushSettings publicKey={publicKey} />}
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
            <p className="flex gap-2"><BellRing className="mt-0.5 size-4 shrink-0 text-brand" /> New messages from contacts assigned to you, or from any contact in an account you own (one notification per conversation, grouped if several arrive together).</p>
            <p className="flex gap-2"><BellRing className="mt-0.5 size-4 shrink-0 text-brand" /> Team alerts, such as a WhatsApp number that stopped working.</p>
            {phoneApp ? null : <p>On iPhone and iPad, add the app to your Home Screen first (Share, then Add to Home Screen), open it from there and turn notifications on inside it.</p>}
            <p>Tapping a notification opens what it&apos;s about.</p>
          </CardBody>
        </Card>
      </div>
      <section id="types" className="mt-10" aria-labelledby="types-heading" data-testid="notification-settings">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0 flex-1 basis-72">
            <h2 id="types-heading" className="text-lg font-semibold text-ink">What to notify you about</h2>
            <p className="mt-1 text-sm text-muted">Push goes to your devices above, email to your sign-in email, and In app shows at the top of the account&apos;s pages. Team Chat and calls have their own settings.</p>
          </div>
          {settings.some((s) => s.own) ? (
            <ActionForm action={resetMyNotificationSettingsAction}>
              <SubmitButton variant="secondary" size="sm" confirm="Forget your choices and follow your account's defaults?">Use defaults</SubmitButton>
            </ActionForm>
          ) : null}
        </div>
        <ActionForm action={saveMyNotificationSettingsAction} guardUnsaved className="max-w-3xl space-y-4">
          <NotificationMatrix settings={settings} />
          <div className="flex justify-end">
            <SubmitButton>Save notifications</SubmitButton>
          </div>
        </ActionForm>
      </section>
    </>
  );
}
