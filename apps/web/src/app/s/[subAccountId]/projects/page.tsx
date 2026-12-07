import { redirect } from "next/navigation";

/** Projects moved into the Dashboard's Project overview tab (docs/ONBOARDING-REVAMP.md §2). */
export default async function ProjectsRedirect({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  redirect(`/s/${subAccountId}/dashboard/project`);
}
