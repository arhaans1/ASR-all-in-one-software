import type { Metadata } from "next";
import { ButtonLink } from "@/components/ui";

export const metadata: Metadata = { title: "Page not found" };

/**
 * Every notFound() without a closer not-found page: a wrong link, something deleted (a client account restorable
 * from the agency's page for 30 days), or a page this person can't open. Visitors see it too, so it stays neutral.
 */
export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas px-6">
      <div className="max-w-md text-center">
        <p className="text-sm font-semibold text-brand">404</p>
        <h1 className="mt-2 text-2xl font-semibold text-ink">Page not found</h1>
        <p className="mt-3 text-sm text-muted">The link may be wrong, or the page was moved or deleted. If you were sent here by someone, ask them for a new link.</p>
        <ButtonLink href="/" className="mt-6">
          Go to the home page
        </ButtonLink>
      </div>
    </main>
  );
}
