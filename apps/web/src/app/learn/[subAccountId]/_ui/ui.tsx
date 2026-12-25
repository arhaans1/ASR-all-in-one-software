import type { LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

/**
 * The portal's few shared pieces (docs/COURSES.md "Portal on phones"), so every tab looks like one app: the same card
 * (radius, hairline ring, soft shadow), page title and empty state.
 */
export const card = "rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]";

/**
 * The frosted canvas a page's content sits on (docs/PORTAL-THEME.md "The content canvas"): every page in PortalShell
 * uses it, so titles, counts, dates and toolbars never sit straight on the theme's wallpaper, which stays in the margins.
 */
export function PortalCanvas({ width = "max-w-5xl", className = "", children, ...rest }: { width?: string } & ComponentProps<"div">) {
  return (
    <div className="px-2 pt-2 pb-4 sm:px-4 sm:pt-5 sm:pb-6 xl:px-6">
      <div data-portal-sheet="" className={`portal-sheet mx-auto rounded-[calc(var(--radius-card,16px)+4px)] px-3 pt-4 pb-5 sm:p-6 ${width} ${className}`} {...rest}>
        {children}
      </div>
    </div>
  );
}

/** A section's heading on the canvas: 18px, in the theme's strongest text colour. */
export const sectionTitle = "text-lg leading-snug font-bold tracking-tight text-[var(--text)]";

/** A tab's title, with an optional count and something on the right (search, filters) that drops below on phones. */
export function PageTitle({ title, count, sub, children }: { title: ReactNode; count?: number | null; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-2xl leading-tight font-bold tracking-tight text-[var(--text)] sm:text-[28px]">
          {title}
          {count === null || count === undefined ? null : <span className="ml-2 align-[2px] text-lg font-semibold text-[var(--muted)] tabular-nums">{count}</span>}
        </h1>
        {sub ? <div className="mt-1.5 text-[15px] text-[var(--text-soft)]">{sub}</div> : null}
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
        <Icon className="size-6" style={{ color: "var(--primary-ink)" }} aria-hidden="true" />
      </span>
      <p className="mt-4 text-lg font-semibold">{title}</p>
      {children ? <p className="mx-auto mt-1 max-w-sm text-[15px] text-[var(--text-soft)]">{children}</p> : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}
