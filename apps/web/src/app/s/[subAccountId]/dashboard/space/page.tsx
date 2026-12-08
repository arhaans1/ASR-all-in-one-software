import { redirect } from "next/navigation";

/** "Space" is now the Library (docs/ONBOARDING-REVAMP.md §4). */
export default async function SpaceRedirect({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  redirect(`/s/${subAccountId}/dashboard/library`);
}
