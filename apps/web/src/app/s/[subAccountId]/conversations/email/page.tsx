import { redirect } from "next/navigation";

/** Email services moved to Settings → Email sending; old links keep working. */
export default async function OldEmailServicesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  redirect(`/s/${subAccountId}/settings/email`);
}
