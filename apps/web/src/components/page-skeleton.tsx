import { Skeleton } from "./ui";

/** Placeholder shown while a page's data loads. */
export function PageSkeleton({ variant = "list" }: { variant?: "list" | "board" | "cards" | "detail" }) {
  return (
    <div aria-busy="true" aria-label="Loading">
      <div className="mb-6 flex items-end justify-between gap-4">
        <div className="space-y-2">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-4 w-72" />
        </div>
        <Skeleton className="h-9 w-32" />
      </div>
      {variant === "board" ? (
        <div className="flex gap-3 overflow-hidden">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="w-72 shrink-0 space-y-2 rounded-xl bg-surface-muted/70 p-3 ring-1 ring-line">
              <Skeleton className="h-4 w-24" />
              {[0, 1, 2].slice(0, 3 - (i % 2)).map((j) => (
                <Skeleton key={j} className="h-24 w-full bg-surface" />
              ))}
            </div>
          ))}
        </div>
      ) : variant === "detail" ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            {[0, 1].map((i) => (
              <div key={i} className="space-y-3 rounded-xl border border-line bg-surface p-5">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-2/3" />
              </div>
            ))}
          </div>
          <div className="space-y-3 rounded-xl border border-line bg-surface p-5">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-3.5 w-full" />
            <Skeleton className="h-3.5 w-5/6" />
            <Skeleton className="h-3.5 w-2/3" />
          </div>
        </div>
      ) : variant === "cards" ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-32 w-full" />
          ))}
        </div>
      ) : (
        <div className="space-y-px overflow-hidden rounded-xl border border-line bg-surface">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="flex items-center gap-3 px-4 py-3">
              <Skeleton className="size-8 rounded-full" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-3 w-24" />
              </div>
              <Skeleton className="hidden h-3.5 w-32 md:block" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * For pages that draw the app frame themselves (admin, account settings): a sidebar placeholder around
 * the page skeleton, so the frame doesn't vanish while the page loads.
 */
export function ShellSkeleton({ variant = "list" }: { variant?: "list" | "board" | "cards" | "detail" }) {
  return (
    <div className="min-h-screen">
      <aside className="fixed inset-y-0 left-0 hidden w-64 space-y-3 border-r border-line bg-surface p-4 lg:block" aria-hidden="true">
        <Skeleton className="h-10 w-full" />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </aside>
      <div className="lg:pl-64">
        <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <PageSkeleton variant={variant} />
        </main>
      </div>
    </div>
  );
}
