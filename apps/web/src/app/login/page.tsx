import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, Field } from "@/components/ui";
import { signIn, signUp } from "./actions";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next = "/", error } = await searchParams;
  return (
    <main className="mx-auto flex min-h-screen max-w-4xl flex-col justify-center px-4 py-12">
      <h1 className="mb-1 text-2xl font-semibold">ASR All-in-One</h1>
      <p className="mb-8 text-sm text-muted">CRM, pipelines and client workspaces for agencies.</p>
      {next.startsWith("/invite/") ? (
        <p className="mb-6 rounded-md bg-blue-50 px-4 py-3 text-sm text-blue-800">
          You've been invited. Sign in, or create an account with the email address the invitation was sent to.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mb-6 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          That sign-in link is invalid or has expired. Please sign in again.
        </p>
      ) : null}
      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <h2 className="mb-4 font-semibold">Sign in</h2>
          <ActionForm action={signIn} className="space-y-4">
            <input type="hidden" name="next" value={next} />
            <Field label="Email" name="email" type="email" autoComplete="email" required />
            <Field label="Password" name="password" type="password" autoComplete="current-password" required />
            <SubmitButton className="w-full">Sign in</SubmitButton>
          </ActionForm>
        </Card>
        <Card>
          <h2 className="mb-4 font-semibold">Create an account</h2>
          <ActionForm
            action={signUp}
            className="space-y-4"
            successMessage="Check your email for a confirmation link, then sign in."
          >
            <input type="hidden" name="next" value={next} />
            <Field label="Your name" name="fullName" autoComplete="name" required />
            <Field label="Email" name="email" type="email" autoComplete="email" required />
            <Field label="Password" name="password" type="password" autoComplete="new-password" minLength={8} required />
            <SubmitButton className="w-full">Create account</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </main>
  );
}
