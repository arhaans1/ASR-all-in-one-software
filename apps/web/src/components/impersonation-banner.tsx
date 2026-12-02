import { exitImpersonationAction } from "@/app/support-actions";
import { getImpersonation } from "@/lib/session";

/** "You are viewing as X. Exit." Shown on every page while "log in as" is live. */
export async function ImpersonationBanner() {
  const imp = await getImpersonation().catch(() => null);
  if (!imp) return null;
  return (
    <div className="sticky top-0 z-50 flex flex-wrap items-center justify-center gap-3 bg-warning px-4 py-2 text-sm font-medium text-white">
      <span>
        You are viewing as {imp.targetName ?? imp.targetEmail}. You can do only what they can, and every change is logged under your name too.
      </span>
      <form action={exitImpersonationAction}>
        <button type="submit" className="rounded-md bg-white/20 px-3 py-1 font-semibold hover:bg-white/30">
          Exit
        </button>
      </form>
    </div>
  );
}
