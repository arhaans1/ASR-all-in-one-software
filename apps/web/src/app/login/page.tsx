import { CheckCircle2, Mail } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { cn, Field } from "@/components/ui";
import { signIn, signInWithGoogle, signUp } from "./actions";
import { GoogleButton } from "@/components/google-button";
import { appMetadata } from "@/lib/pwa";

export const metadata = { ...appMetadata, title: "Sign in" };

const POINTS = [
  "Every client business in its own secure workspace",
  "Contacts, pipelines and your team in one place",
  "Your agency's brand on every screen",
];

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string; mode?: string }>;
}) {
  const { next = "/", error, mode } = await searchParams;
  const signup = mode === "signup";
  const tab = (m: "signin" | "signup") => {
    const q = new URLSearchParams();
    if (m === "signup") q.set("mode", "signup");
    if (next !== "/") q.set("next", next);
    const s = q.toString();
    return s ? `/login?${s}` : "/login";
  };

  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <section
        className="relative hidden overflow-hidden p-12 text-white lg:flex lg:flex-col lg:justify-between"
        style={{ background: "radial-gradient(120% 80% at 0% 0%, #6366f1 0%, #4338ca 45%, #1e1b4b 100%)" }}
      >
        <div className="flex items-center gap-2.5 text-lg font-semibold">
          <span className="flex size-9 items-center justify-center rounded-lg bg-white/15 ring-1 ring-white/25">A</span>
          ASR All-in-One
        </div>
        <div>
          <h1 className="max-w-md text-4xl leading-tight font-semibold tracking-tight">Run every client's growth from one place.</h1>
          <ul className="mt-8 space-y-3">
            {POINTS.map((p) => (
              <li key={p} className="flex items-center gap-3 text-white/85">
                <CheckCircle2 className="size-5 shrink-0 text-white/70" /> {p}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-sm text-white/50">© {new Date().getFullYear()} ASR Media Pro</p>
        <div className="pointer-events-none absolute -right-24 -bottom-24 size-96 rounded-full bg-white/5 blur-2xl" />
      </section>

      <section className="flex items-center justify-center px-4 py-12 sm:px-8">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <span className="flex size-10 items-center justify-center rounded-xl bg-brand text-lg font-semibold text-white">A</span>
          </div>
          <h2 className="text-2xl font-semibold tracking-tight text-ink">{signup ? "Create your account" : "Welcome back"}</h2>
          <p className="mt-1 text-sm text-muted">
            {signup ? "It takes less than a minute." : "Sign in to continue to your workspaces."}
          </p>

          {next.startsWith("/invite/") ? (
            <div className="mt-6 flex gap-3 rounded-lg border border-brand/20 bg-brand-soft px-3 py-2.5 text-sm text-ink">
              <Mail className="mt-0.5 size-4 shrink-0 text-brand" />
              You've been invited. Sign in, or create an account with the email address the invitation was sent to.
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="mt-6 rounded-lg bg-danger/10 px-3 py-2.5 text-sm text-danger">
              {error === "google" ? "Google sign-in didn't work. Please try again." : "That sign-in link is invalid or has expired. Please sign in again."}
            </p>
          ) : null}

          <form action={signInWithGoogle} className="mt-6">
            <input type="hidden" name="next" value={next} />
            <GoogleButton />
          </form>
          <div className="mt-6 flex items-center gap-3 text-xs text-muted">
            <span className="h-px flex-1 bg-line" /> or with email <span className="h-px flex-1 bg-line" />
          </div>

          <div className="mt-6 grid grid-cols-2 rounded-lg bg-surface-muted p-1 text-sm font-medium">
            {(["signin", "signup"] as const).map((m) => (
              <Link
                key={m}
                href={tab(m)}
                replace
                className={cn(
                  "rounded-md py-1.5 text-center transition",
                  (m === "signup") === signup ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink",
                )}
              >
                {m === "signin" ? "Sign in" : "Create account"}
              </Link>
            ))}
          </div>

          {signup ? (
            <ActionForm action={signUp} className="mt-6 space-y-4" successMessage="Check your email for a confirmation link.">
              <input type="hidden" name="next" value={next} />
              <Field label="Your name" name="fullName" autoComplete="name" required />
              <Field label="Email" name="email" type="email" autoComplete="email" required />
              <Field label="Password" name="password" type="password" autoComplete="new-password" minLength={8} required hint="8+ characters" />
              <SubmitButton className="w-full">Create account</SubmitButton>
            </ActionForm>
          ) : (
            <ActionForm action={signIn} className="mt-6 space-y-4">
              <input type="hidden" name="next" value={next} />
              <Field label="Email" name="email" type="email" autoComplete="email" required />
              <Field label="Password" name="password" type="password" autoComplete="current-password" required />
              <SubmitButton className="w-full">Sign in</SubmitButton>
            </ActionForm>
          )}
          <p className="mt-10 text-center text-xs text-muted">
            <Link href="/privacy" className="hover:text-ink hover:underline">Privacy policy</Link>
            <span className="mx-2">·</span>
            <Link href="/terms" className="hover:text-ink hover:underline">Terms of service</Link>
          </p>
        </div>
      </section>
    </main>
  );
}
