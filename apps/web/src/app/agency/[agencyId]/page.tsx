import { getWorkspaces } from "@asr/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { TopBar } from "@/components/top-bar";
import { Card, EmptyState, Field, PageHeader } from "@/components/ui";
import { asUser, requireUser } from "@/lib/session";
import { createSubAccountAction } from "../../actions";

export default async function AgencyPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const user = await requireUser();
  const ws = await asUser((tx) => getWorkspaces(tx, user.sub));
  const agency = ws.agencies.find((a) => a.id === agencyId);
  if (!agency) notFound();
  const subs = ws.subAccounts.filter((s) => s.agencyId === agencyId);

  return (
    <>
      <TopBar title={agency.name} email={user.email} />
      <main className="mx-auto max-w-6xl px-4 py-8">
        <PageHeader title="Client accounts" subtitle="Each client business gets its own sub-account with separate data." />
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <section>
            {subs.length === 0 ? (
              <EmptyState title="No client accounts yet">Add your first client on the right.</EmptyState>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {subs.map((s) => (
                  <Link key={s.id} href={`/s/${s.id}`}>
                    <Card className="hover:border-brand">
                      <p className="font-medium">{s.name}</p>
                      <p className="text-sm text-muted">Open CRM →</p>
                    </Card>
                  </Link>
                ))}
              </div>
            )}
          </section>
          <Card>
            <h2 className="mb-4 font-semibold">Add a client account</h2>
            <ActionForm action={createSubAccountAction.bind(null, agencyId)} className="space-y-4">
              <Field label="Business name" name="name" placeholder="Dr. Mehta Clinic" required minLength={2} />
              <Field label="Time zone" name="timezone" defaultValue="Asia/Kolkata" />
              <SubmitButton className="w-full">Create</SubmitButton>
            </ActionForm>
          </Card>
        </div>
      </main>
    </>
  );
}
