import { ArrowLeft, Plus, Upload } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { ButtonLink, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";

export type SocialSection = "calendar" | "insights" | "accounts" | "feeds";

const SECTIONS: { key: SocialSection; label: string; path: string }[] = [
  { key: "calendar", label: "Calendar", path: "" },
  { key: "insights", label: "Insights", path: "/insights" },
  { key: "accounts", label: "Accounts", path: "/accounts" },
  { key: "feeds", label: "RSS feeds", path: "/feeds" },
];

/**
 * The social planner's header, the same on its four sections: the title, Bulk upload and New post, and the
 * sections as tabs underneath (the webinar editor's tab style). `children` is a line about the section.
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
      <nav aria-label="Social planner sections" className="flex gap-1 overflow-x-auto border-b border-line">
        {SECTIONS.map((s) => (
          <Link
            key={s.key}
            href={`${base}${s.path}`}
            aria-current={active === s.key ? "page" : undefined}
            className={cn("-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap", active === s.key ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink")}
          >
            {s.label}
            {s.key === "accounts" && accountCount ? <span className="ml-1.5 text-xs text-muted tabular-nums">{accountCount}</span> : null}
          </Link>
        ))}
      </nav>
      {children ? <p className="mt-4 max-w-3xl text-sm text-muted">{children}</p> : null}
    </div>
  );
}

/** The way back to the planner, above the title of a post, a new post or the bulk upload. */
export function BackToPlanner({ subAccountId }: { subAccountId: string }) {
  return (
    <Link href={`/s/${subAccountId}/social`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
      <ArrowLeft className="size-4" /> Social planner
    </Link>
  );
}
