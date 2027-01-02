import { getNotificationDefaults, listSubAccounts } from "@asr/core";
import Form from "next/form";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { NotificationMatrix } from "@/components/notification-matrix";
import { ButtonLink, EmptyState, PageHeader } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";
import { AccountSelect } from "./account-select";
import { resetAgencyNotificationsAction, saveAgencyNotificationsAction } from "./actions";

export const metadata = { title: "Client notifications" };

/** Agency settings → Client notifications: one account's starting defaults at a time (docs/PUSH.md "Notification settings"). */
export default async function AgencyNotificationsPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ account?: string }> }) {
  const { agencyId } = await params;
  const asked = (await searchParams).account;
  await requireAgencySection(agencyId, "settings");
  const { accounts, account, settings } = await asUser(async (tx) => {
    const list = await listSubAccounts(tx, agencyId);
    const chosen = list.find((a) => a.id === asked) ?? list[0];
    return { accounts: list, account: chosen, settings: chosen ? await getNotificationDefaults(tx, chosen.id, "agency") : [] };
  });
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Client notifications"
        description="What each account's team is notified about to begin with. The account can change it for its own team, and every person can choose for themselves."
        actions={<ButtonLink href={`/agency/${agencyId}/settings`} variant="secondary">Back to settings</ButtonLink>}
      />
      {account ? (
        <>
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <Form action={`/agency/${agencyId}/settings/notifications`} className="min-w-0 flex-1 basis-56 sm:max-w-sm">
              <AccountSelect accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} value={account.id} />
            </Form>
            {settings.some((s) => s.own) ? (
              <ActionForm action={resetAgencyNotificationsAction.bind(null, agencyId, account.id)}>
                <SubmitButton variant="secondary" size="sm" confirm={`Forget what you changed for ${account.name}?`}>
                  Undo changes
                </SubmitButton>
              </ActionForm>
            ) : null}
          </div>
          <ActionForm key={account.id} action={saveAgencyNotificationsAction.bind(null, agencyId, account.id)} guardUnsaved className="space-y-4">
            <NotificationMatrix settings={settings} />
            <div className="flex justify-end">
              <SubmitButton>Save defaults</SubmitButton>
            </div>
          </ActionForm>
        </>
      ) : (
        <EmptyState title="No client accounts yet" />
      )}
    </div>
  );
}
