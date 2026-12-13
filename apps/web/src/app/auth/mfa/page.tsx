import { redirect } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Field } from "@/components/ui";
import { safeNext } from "@/lib/safe-next";
import { getClaimsFast } from "@/lib/supabase/jwks";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { verifySignInCode } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Enter your sign-in code", robots: { index: false } };

/**
 * Two-step sign-in: after the password (or a link, or Google), people who added an authenticator app
 * enter its current code. The proxy sends them here until their session is at aal2.
 */
export default async function SignInCodePage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  const supabase = await createSupabaseServerClient();
  const { data: claims } = await getClaimsFast(supabase.auth);
  if (!claims?.claims?.sub) redirect(`/login${next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}`);
  if (claims.claims.aal === "aal2") redirect(next);
  const { data } = await supabase.auth.mfa.listFactors();
  const factors = data?.totp ?? [];
  if (!factors.length) redirect(next);
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Enter your sign-in code</h1>
        <p className="mt-1 text-sm text-muted">Open your authenticator app and enter the 6-digit code for this account.</p>
        <ActionForm action={verifySignInCode} className="mt-6 space-y-4">
          <input type="hidden" name="next" value={next} />
          {factors.length > 1 ? (
            <label className="block text-sm">
              <span className="font-medium text-ink">Authenticator</span>
              <select name="factorId" className="mt-1 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink">
                {factors.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.friendly_name || "Authenticator app"}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <input type="hidden" name="factorId" value={factors[0]!.id} />
          )}
          <Field label="Code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 -]{6,8}" maxLength={8} autoFocus required />
          <SubmitButton className="w-full">Continue</SubmitButton>
        </ActionForm>
        <p className="mt-6 text-xs text-muted">
          Lost your phone? Use another device you added, or ask ASR support to remove two-step sign-in from your account.
        </p>
        <form action="/auth/signout" method="post" className="mt-3">
          <button type="submit" className="text-sm font-medium text-brand hover:underline">
            Sign out
          </button>
        </form>
      </div>
    </main>
  );
}
