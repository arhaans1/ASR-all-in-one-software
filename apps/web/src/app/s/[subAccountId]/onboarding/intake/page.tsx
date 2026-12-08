import { redirect } from "next/navigation";

/** The onboarding form is the Dashboard's Onboarding tab now (docs/ONBOARDING-REVAMP.md §2); ?section= opens a step. */
export default async function IntakeRedirect({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ section?: string; step?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const step = sp.step ?? sp.section;
  redirect(`/s/${subAccountId}/dashboard/onboarding${step ? `?step=${encodeURIComponent(step)}` : ""}`);
}
