import { projectSubAccount } from "@asr/core";
import { redirect } from "next/navigation";
import { asUser, requireAgencySection } from "@/lib/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Projects moved into the Client Hub (docs/COMM-HUB.md "Projects in the Client Hub"): each client's stage is on its row
 * and in its header, and its board under Projects & Tasks. Old links land there: `?open=<project>` opens that client's
 * Projects & Tasks with the project (read as the person, RLS), anything else the Client Hub.
 */
export default async function AgencyProjects({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ open?: string }> }) {
  const { agencyId } = await params;
  const { open } = await searchParams;
  await requireAgencySection(agencyId, "chat");
  const base = `/agency/${agencyId}/chat`;
  const sub = open && UUID.test(open) ? await asUser((tx) => projectSubAccount(tx, open)) : null;
  redirect(sub ? `${base}?c=${sub}&tab=projects&project=${open}` : base);
}
