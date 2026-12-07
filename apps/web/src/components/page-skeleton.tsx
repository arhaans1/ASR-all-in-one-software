import { Skeleton } from "./ui";
import { Spinner } from "./spinner";

/**
 * Shown while a page's data loads (every loading.tsx): the brand spinner centred in the content area, fading in after
 * ~150 ms so quick pages don't flicker; the same spinner the navigation feedback shows (components/nav-feedback.tsx).
 * `variant` is kept for the existing loading files.
 */
export function PageSkeleton(_: { variant?: "list" | "board" | "cards" | "detail" }) {
  return (
    <div aria-busy="true" className="flex min-h-[60vh] items-center justify-center" data-testid="route-loading">
      <Spinner delay />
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
