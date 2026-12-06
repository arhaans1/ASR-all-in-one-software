import { safeNext } from "@/lib/safe-next";
import { AdoptLink } from "./adopt";

export const dynamic = "force-dynamic";
export const metadata = { title: "Signing you in", robots: { index: false } };

/**
 * Where a sign-in link lands when its session is in the address's #fragment (a magic link sent without session
 * storage while the Send Email Hook is off, or a server-sent invite). The browser hands the tokens to the server,
 * Supabase checks them, and the person goes on to `next` (invites and password resets: choose a password first).
 */
export default async function LinkPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm text-center">
        <AdoptLink next={safeNext(next)} />
      </div>
    </main>
  );
}
