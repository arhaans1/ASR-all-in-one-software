import type { ReactNode } from "react";
import { requireLearning } from "./access";
import { LearningNav } from "./learning-nav";

/** One "Courses & Community" area (docs/COURSES.md "Courses & Community area"); the tabs follow the two modules. */
export default async function LearningLayout({ children, params }: { children: ReactNode; params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireLearning(subAccountId);
  const tabs = [
    { path: "", label: "Overview" },
    ...(ctx.courses ? [{ path: "/courses", label: "Courses" }] : []),
    ...(ctx.community ? [{ path: "/community", label: "Community" }] : []),
    { path: "/members", label: "Members & access" },
    { path: "/communities", label: "Communities" },
    ...(ctx.community ? [{ path: "/reports", label: "Reports & tags" }] : []),
    { path: "/analytics", label: "Analytics" },
    ...(ctx.community ? [{ path: "/engagement", label: "Engagement" }, { path: "/rewards", label: "Rewards & locks" }, { path: "/journey", label: "Journey" }] : []),
    ...(ctx.manager ? [{ path: "/branding", label: "Branding" }, ...(ctx.community ? [{ path: "/design", label: "Design" }] : []), { path: "/domain", label: "Domain" }] : []),
    ...(ctx.manager && ctx.community ? [{ path: "/settings", label: "Settings" }] : []),
  ];
  return (
    <>
      <LearningNav
        subAccountId={subAccountId}
        tabs={tabs}
        portal={{ id: ctx.portal.id, name: ctx.portal.name }}
        portals={ctx.portals.filter((p) => p.status === "active").map((p) => ({ id: p.id, name: p.name }))}
      />
      {children}
    </>
  );
}
