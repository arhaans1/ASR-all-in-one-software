import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * The portal's few shared pieces (docs/COURSES.md "Portal on phones"), so every tab looks like one app: the same card
 * (radius, hairline ring, soft shadow), page title and empty state.
 */
export const card = "rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]";

/** A tab's title, with an optional count and something on the right (search, filters) that drops below on phones. */
export function PageTitle({ title, count, sub, children }: { title: ReactNode; count?: number | null; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-[22px] leading-tight font-bold tracking-tight sm:text-2xl">
          {title}
          {count === null || count === undefined ? null : <span className="ml-2 align-[2px] text-base font-medium text-black/40 tabular-nums">{count}</span>}
        </h1>
        {sub ? <p className="mt-1 text-sm text-black/55">{sub}</p> : null}
      </div>
      {children}
    </div>
  );
}

/** Nothing here yet: an icon on a soft tint, a title, a line of help and maybe a button. */
export function EmptyState({ icon: Icon, title, children, color, action, testId }: { icon: LucideIcon; title: string; children?: ReactNode; color: string; action?: ReactNode; testId?: string }) {
  return (
    <div data-empty-state={testId ?? ""} className={`${card} px-6 py-10 text-center sm:py-12`}>
      <span className="mx-auto flex size-12 items-center justify-center rounded-2xl" style={{ backgroundColor: `${color}14` }}>
        <Icon className="size-6" style={{ color }} aria-hidden="true" />
      </span>
      <p className="mt-4 font-semibold">{title}</p>
      {children ? <p className="mx-auto mt-1 max-w-xs text-sm text-black/55">{children}</p> : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}
