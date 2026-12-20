"use client";

import { usePathname } from "next/navigation";
import { OpenPortalButton } from "@/components/open-portal-button";
import { PillTabs } from "@/components/pill-tabs";
import { PageHeader } from "@/components/ui";
import { PortalSwitcher } from "./portal-switcher";
import { ViewAsButton } from "./view-as-button";

/**
 * The area's title and tabs (docs/COURSES.md "Courses & Community area"), on the tabs' own pages only: a course, a
 * group or a post keeps its own header and "back" link.
 */
export function LearningNav({
  subAccountId,
  tabs,
  portal,
  portals,
}: {
  subAccountId: string;
  tabs: { path: string; label: string }[];
  /** The community being worked on, and the account's active ones (docs/MULTI-PORTAL.md "In the CRM"). */
  portal: { id: string; name: string };
  portals: { id: string; name: string }[];
}) {
  const pathname = usePathname();
  const base = `/s/${subAccountId}/learning`;
  const at = tabs.find((t) => pathname === `${base}${t.path}`);
  if (!at) return null;
  return (
    <>
      <PageHeader
        title="Courses & Community"
        description="Build courses, run your community and groups, and see who has access, in one place. Members use the portal; you manage it here."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {portals.length > 1 ? <PortalSwitcher key={portal.id} subAccountId={subAccountId} portal={portal} portals={portals} /> : null}
            <ViewAsButton subAccountId={subAccountId} />
            <OpenPortalButton subAccountId={subAccountId} portalId={portal.id} />
          </div>
        }
      />
      <div className="mb-6">
        <PillTabs wrap label="Courses & Community" tabs={tabs.map((t) => ({ href: `${base}${t.path}`, label: t.label, on: t === at }))} />
      </div>
    </>
  );
}
