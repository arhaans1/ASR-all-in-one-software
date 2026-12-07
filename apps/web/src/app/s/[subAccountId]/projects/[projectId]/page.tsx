import { redirect } from "next/navigation";

/** Old project links open the project on the Dashboard's Project overview tab (docs/ONBOARDING-REVAMP.md §2). */
export default async function ProjectRedirect({ params, searchParams }: { params: Promise<{ subAccountId: string; projectId: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { subAccountId, projectId } = await params;
  const { tab } = await searchParams;
  if (tab === "intake") redirect(`/s/${subAccountId}/dashboard/onboarding?view=responses`);
  redirect(`/s/${subAccountId}/dashboard/project?project=${encodeURIComponent(projectId)}`);
}
