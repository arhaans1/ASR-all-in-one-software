import { PAUSE_REASONS, saasPlanOptions } from "@asr/core";
import { notFound } from "next/navigation";
import { PlanPaymentLinkPicker } from "@/components/plan-payment-link";
import { Card, CardBody, CardHeader, formatDate, PageHeader } from "@/components/ui";
import { hidePlanPurchases } from "@/lib/native-app";
import { asUser, requireSubAccount } from "@/lib/session";
import { AccountSettingsTabs } from "../../account-settings-tabs";
import { accountPlanLinkAction } from "./actions";

export const metadata = { title: "Billing" };

/**
 * Settings → Billing (client accounts, Billing permission): the account's plan, the subscription paying for it, and the
 * agency's client plans it can pay for or change to. Paying one here moves this account to that plan; no new account is
 * created (docs/HIERARCHY.md "Paying for an existing account").
 */
export default async function AccountBillingPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  if (ctx.subAccount.kind !== "client" || !ctx.permissions.includes("settings.billing")) notFound();
  const options = await asUser((tx) => saasPlanOptions(tx, subAccountId));
  const noPlans = await hidePlanPurchases();
  const pausedFor = options.pauseReason ? PAUSE_REASONS[options.pauseReason] : null;
  return (
    <>
      <PageHeader title="Billing" description={`Your plan with ${ctx.agency.name}, and how it's paid.`} />
      <AccountSettingsTabs subAccountId={subAccountId} active="billing" ctx={ctx} />
      <Card className="max-w-2xl">
        <CardHeader title="Your plan" />
        <CardBody className="space-y-3 text-sm">
          <dl className="grid grid-cols-[8rem_1fr] gap-y-2">
            <dt className="text-muted">Plan</dt>
            <dd className="font-medium text-ink" data-current-plan>
              {options.planName ?? "No plan yet"}
            </dd>
            <dt className="text-muted">Paid by</dt>
            <dd className="text-ink">
              {options.subscription
                ? `${options.subscription.productName}${noPlans ? "" : ` (${options.subscription.price})`}${options.subscription.status === "past_due" ? ": the latest payment failed" : ""}`
                : "No subscription"}
            </dd>
            {options.subscription?.currentPeriodEnd ? (
              <>
                <dt className="text-muted">Next payment</dt>
                <dd className="text-ink">{formatDate(new Date(options.subscription.currentPeriodEnd))}</dd>
              </>
            ) : null}
            {pausedFor && options.pausedAt ? (
              <>
                <dt className="text-muted">Status</dt>
                <dd className="text-ink">
                  {new Date(options.pausedAt) <= new Date() ? "Paused" : `Pauses on ${formatDate(new Date(options.pausedAt))}`} ({pausedFor.toLowerCase()})
                </dd>
              </>
            ) : null}
          </dl>
        </CardBody>
      </Card>
      {noPlans ? null : <Card className="mt-6 max-w-2xl">
        <CardHeader title={options.planName ? "Change plan" : "Pay for plan"} description="Pay for one of these plans and this account moves to it. Your data and team stay as they are." />
        <CardBody>
          <PlanPaymentLinkPicker accountName={ctx.subAccount.name} initial={options} makeLink={accountPlanLinkAction.bind(null, subAccountId)} open />
        </CardBody>
      </Card>}
    </>
  );
}
