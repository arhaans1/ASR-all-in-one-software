import { Plus, Upload } from "lucide-react";
import type { ReactNode } from "react";
import { ButtonLink, LinkTabs, PageHeader } from "@/components/ui";

export type SocialSection = "calendar" | "insights" | "accounts" | "feeds";

const SECTIONS: { key: SocialSection; label: string; path: string }[] = [
  { key: "calendar", label: "Calendar", path: "" },
  { key: "insights", label: "Insights", path: "/insights" },
  { key: "accounts", label: "Accounts", path: "/accounts" },
  { key: "feeds", label: "RSS feeds", path: "/feeds" },
];

/**
 * The social planner's header, the same on its four sections: the title, Bulk upload and New post, and the
 * sections as tabs underneath. `children` is a line about the section.
 */
export function SocialHeader({ subAccountId, active, canCreate, accountCount, children }: { subAccountId: string; active: SocialSection; canCreate: boolean; accountCount?: number; children?: ReactNode }) {
  const base = `/s/${subAccountId}/social`;
  return (
    <div>
      <PageHeader
        title="Social planner"
        description="Plan, approve and schedule Facebook and Instagram posts."
        actions={
          canCreate ? (
            <>
              <ButtonLink href={`${base}/import`} variant="secondary" size="sm">
                <Upload /> Bulk upload
              </ButtonLink>
              <ButtonLink href={`${base}/new`} size="sm">
                <Plus /> New post
              </ButtonLink>
            </>
          ) : null
        }
      />
      <LinkTabs
        label="Social planner sections"
        className={children ? "mb-4" : undefined}
        tabs={SECTIONS.map((s) => ({ key: s.key, href: `${base}${s.path}`, label: s.label, on: active === s.key, count: s.key === "accounts" && accountCount ? accountCount : null }))}
      />
      {children ? <p className="max-w-3xl text-sm text-muted">{children}</p> : null}
    </div>
  );
}

/** The way back to the planner, above the title of a post, a new post or the bulk upload. */
export const backToPlanner = (subAccountId: string) => ({ href: `/s/${subAccountId}/social`, label: "Social planner" });
