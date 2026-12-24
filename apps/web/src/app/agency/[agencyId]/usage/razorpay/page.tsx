import { billingConfig, getAgencySubscription, isRazorpayLink, PLANS } from "@asr/core";
import { notFound, redirect } from "next/navigation";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { hidePlanPurchases } from "@/lib/native-app";
import { asUser, requireAgencySection } from "@/lib/session";
import { RazorpayAgencyCheckout } from "./checkout";

export const metadata = { title: "Pay for your plan" };

/** Opens Razorpay Checkout for the subscription subscribeAction just started. */
export default async function AgencyRazorpayPage({
  params,
  searchParams,
}: {
  params: Promise<{ agencyId: string }>;
  searchParams: Promise<{ plan?: string; link?: string }>;
}) {
  const { agencyId } = await params;
  const { link } = await searchParams;
  const access = await requireAgencySection(agencyId, "usage");
  if (access.role !== "owner" && access.role !== "platform_admin") notFound();
  if (await hidePlanPurchases()) redirect(`/agency/${agencyId}/usage`);
  const cfg = billingConfig();
  if (!cfg || cfg.provider !== "razorpay") notFound();
  const sub = await asUser((tx) => getAgencySubscription(tx, agencyId));
  if (!sub || sub.provider !== "razorpay" || !sub.providerSubscriptionId) redirect(`/agency/${agencyId}/usage`);
  if (sub.status === "active" || sub.status === "past_due") redirect(`/agency/${agencyId}/usage?billing=success`);
  const origin = await requestOrigin();
  const planLabel = PLANS[sub.plan as keyof typeof PLANS]?.label ?? sub.plan;
  return (
    <>
      <PageHeader title="Pay for your plan" description={`ASR All-in-One · ${planLabel} plan`} />
      <Card className="max-w-lg">
        <CardHeader title="Complete the payment" description="Razorpay's secure checkout opens in a moment. After paying you'll come straight back here." />
        <CardBody>
          <RazorpayAgencyCheckout
            options={{
              key: cfg.keyId,
              subscription_id: sub.providerSubscriptionId,
              name: "ASR All-in-One",
              description: `${planLabel} plan`,
              callback_url: `${origin}/api/billing/razorpay/callback/${agencyId}`,
            }}
            fallback={link && isRazorpayLink(link) ? link : null}
            backHref={`/agency/${agencyId}/usage`}
          />
        </CardBody>
      </Card>
    </>
  );
}
