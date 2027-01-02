import { canManage, getNotificationDefaults } from "@asr/core";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { IntentLink as Link } from "@/components/intent-link";
import { NotificationMatrix } from "@/components/notification-matrix";
import { PageHeader } from "@/components/ui";
import { asUser, requireSubAccount } from "@/lib/session";
import { AccountSettingsTabs } from "../../account-settings-tabs";
import { resetAccountNotificationsAction, saveAccountNotificationsAction } from "./actions";

export const metadata = { title: "Notifications" };

/** Settings → Notifications: what this account's team is notified about until each person chooses for themselves. */
export default async function AccountNotificationsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) notFound();
  const settings = await asUser((tx) => getNotificationDefaults(tx, subAccountId, "account"));
  return (
    <div className="max-w-5xl">
      <PageHeader title="Settings" description={`What ${ctx.subAccount.name}'s team is notified about.`} />
      <AccountSettingsTabs subAccountId={subAccountId} active="notifications" ctx={ctx} />
      <div className="mb-4 flex max-w-3xl flex-wrap items-end justify-between gap-3">
        <p className="min-w-0 flex-1 basis-72 text-sm text-muted">
          These are the defaults for everyone on this account. Each person can change their own under{" "}
          <Link href="/account/notifications" className="font-medium text-brand hover:underline">
            My profile → Notifications
          </Link>
          , and their choice wins.
        </p>
        {settings.some((s) => s.own) ? (
          <ActionForm action={resetAccountNotificationsAction.bind(null, subAccountId)}>
            <SubmitButton variant="secondary" size="sm" confirm="Forget this account's changes and go back to the starting defaults?">
              Undo changes
            </SubmitButton>
          </ActionForm>
        ) : null}
      </div>
      <ActionForm action={saveAccountNotificationsAction.bind(null, subAccountId)} guardUnsaved className="max-w-3xl space-y-4">
        <NotificationMatrix settings={settings} />
        <div className="flex justify-end">
          <SubmitButton>Save defaults</SubmitButton>
        </div>
      </ActionForm>
    </div>
  );
}
