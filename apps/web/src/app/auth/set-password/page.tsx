import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Field } from "@/components/ui";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { setPassword } from "./actions";
import { LinkSession } from "./link-session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Set your password", robots: { index: false } };

/**
 * Where invite and password-reset emails land: choose a password (signed in by the link), then the app
 * opens. Signed-out visitors (an expired link) can ask for a new link.
 */
export default async function SetPasswordPage() {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getUser();
  const email = data.user?.email ?? null;
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Set your password</h1>
        <LinkSession />
        {email ? (
          <>
            <p className="mt-1 text-sm text-muted">
              For <strong className="text-ink">{email}</strong>. You&apos;ll use it to sign in from now on.
            </p>
            <ActionForm action={setPassword} className="mt-6 space-y-4">
              <Field label="New password" name="password" type="password" autoComplete="new-password" minLength={8} required hint="8+ characters" />
              <Field label="Repeat the password" name="confirm" type="password" autoComplete="new-password" minLength={8} required />
              <SubmitButton className="w-full">Save password and continue</SubmitButton>
            </ActionForm>
          </>
        ) : (
          <p className="mt-2 text-sm text-muted">
            Open this page from the link in your email. If the link has expired,{" "}
            <Link href="/login?mode=forgot" className="font-medium text-brand hover:underline">
              ask for a new one
            </Link>
            .
          </p>
        )}
      </div>
    </main>
  );
}
