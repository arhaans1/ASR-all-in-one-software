import { notFound } from "next/navigation";
import { requirePortal } from "../../_ui/load";

/**
 * Checks the address before the page's loading skeleton streams, so a group the member can't see (a hidden locked
 * group, or none at all) answers with a real 404 (docs/COMMUNITY.md "Locked groups"). portalFor is cached for the
 * request, so the page reuses this read.
 */
export default async function GroupLayout({ children, params }: { children: React.ReactNode; params: Promise<{ subAccountId: string; groupId?: string[] }> }) {
  const { subAccountId: sub, groupId: path } = await params;
  if (path && !(path.length === 1 || (path.length === 3 && path[1] === "c"))) notFound();
  if (path?.[0]) {
    const portal = await requirePortal(sub, `/groups/${path[0]}`);
    if (!portal.space.groups.some((g) => g.id === path[0])) notFound();
  }
  return children;
}
