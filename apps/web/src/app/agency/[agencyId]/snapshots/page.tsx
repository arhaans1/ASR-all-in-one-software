import { redirect } from "next/navigation";

/** Snapshots were renamed to Templates; old links keep working. */
export default async function SnapshotsRedirect({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  redirect(`/agency/${agencyId}/templates`);
}
