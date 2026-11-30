import { getWorkspaces } from "@asr/core";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { TopBar } from "@/components/top-bar";
import { Card, Field, PageHeader } from "@/components/ui";
import { asUser, requireUser } from "@/lib/session";
import { createAgencyAction } from "./actions";

/** Workspace chooser: the agencies and client sub-accounts this user can open. */
export default async function HomePage() {
  const user = await requireUser();
  const ws = await asUser((tx) => getWorkspaces(tx, user.sub));
  const hasAnything = ws.agencies.length > 0 || ws.subAccounts.length > 0;

  return (
    <>
      <TopBar email={user.email} />
      <main className="mx-auto max-w-6xl px-4 py-8">
        {hasAnything ? (
          <>
            <PageHeader title="Your workspaces" />
            {ws.agencies.length > 0 ? (
              <section className="mb-8">
                <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-muted">Agencies</h2>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {ws.agencies.map((a) => (
                    <Link key={a.id} href={`/agency/${a.id}`}>
                      <Card className="hover:border-brand">
                        <p className="font-medium">{a.name}</p>
                        <p className="text-sm capitalize text-muted">{a.role}</p>
                      </Card>
                    </Link>
                  ))}
                </div>
              </section>
            ) : null}
            <section>
              <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-muted">Client accounts</h2>
              {ws.subAccounts.length === 0 ? (
                <p className="text-sm text-muted">No client accounts yet. Open your agency to add one.</p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {ws.subAccounts.map((s) => (
                    <Link key={s.id} href={`/s/${s.id}`}>
                      <Card className="hover:border-brand">
                        <p className="font-medium">{s.name}</p>
                        <p className="text-sm text-muted">{s.agencyName}</p>
                      </Card>
                    </Link>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : (
          <div className="mx-auto max-w-md">
            <PageHeader title="Set up your agency" subtitle="You'll add your client businesses as sub-accounts next." />
            <Card>
              <ActionForm action={createAgencyAction} className="space-y-4">
                <Field label="Agency name" name="name" placeholder="ASR Media Pro" required minLength={2} />
                <Field
                  label="URL name (optional)"
                  name="slug"
                  placeholder="asr-media-pro"
                  pattern="[a-z0-9][a-z0-9\-]{1,46}[a-z0-9]"
                  title="3–48 lowercase letters, numbers or dashes"
                />
                <SubmitButton className="w-full">Create agency</SubmitButton>
              </ActionForm>
            </Card>
            <p className="mt-4 text-sm text-muted">
              Were you invited to a client account? Ask your agency to add this email address.
            </p>
          </div>
        )}
      </main>
    </>
  );
}
