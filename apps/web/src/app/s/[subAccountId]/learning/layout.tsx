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
    { path: "/analytics", label: "Analytics" },
    ...(ctx.manager ? [{ path: "/branding", label: "Branding" }, { path: "/domain", label: "Domain" }] : []),
    ...(ctx.manager && ctx.community ? [{ path: "/settings", label: "Settings" }] : []),
  ];
  return (
    <>
      <LearningNav subAccountId={subAccountId} tabs={tabs} />
      {children}
    </>
  );
}
