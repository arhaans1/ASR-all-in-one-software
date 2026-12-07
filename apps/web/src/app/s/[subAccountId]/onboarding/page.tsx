import { redirect } from "next/navigation";

/** Client onboarding moved into the Dashboard's Onboarding tab (docs/ONBOARDING-REVAMP.md §2). */
export default async function OnboardingRedirect({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  redirect(`/s/${subAccountId}/dashboard/onboarding`);
}
