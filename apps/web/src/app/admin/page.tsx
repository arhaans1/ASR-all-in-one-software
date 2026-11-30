import { listAllAgencies } from "@asr/core";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { TopBar } from "@/components/top-bar";
import { Card, EmptyState, Field, PageHeader } from "@/components/ui";
import { asUser, requireSuperAdmin, requireUser } from "@/lib/session";
import { createAgencyWithOwnerAction } from "./actions";

export default async function AdminPage() {
  const user = await requireUser();
  await requireSuperAdmin();
  const agencies = await asUser((tx) => listAllAgencies(tx));

  return (
    <>
      <TopBar title="Super admin" email={user.email} />
      <main className="mx-auto max-w-6xl px-4 py-8">
        <PageHeader title="All agencies" subtitle={`${agencies.length} on the platform`} />
        <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
          <section className="min-w-0">
            {agencies.length === 0 ? (
              <EmptyState title="No agencies yet">Create the first one with the form.</EmptyState>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-line bg-surface">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-line text-muted">
                    <tr>
                      <th className="px-4 py-3 font-medium">Agency</th>
                      <th className="px-4 py-3 font-medium">Client accounts</th>
                      <th className="px-4 py-3 font-medium">Team</th>
                      <th className="px-4 py-3 font-medium">Created</th>
                    </tr>
                  </thead>
                  <tbody>
                    {agencies.map((a) => (
                      <tr key={a.id} className="border-b border-line last:border-0 hover:bg-canvas">
                        <td className="px-4 py-3">
                          <Link href={`/agency/${a.id}`} className="font-medium hover:underline">
                            {a.name}
                          </Link>
                          <div className="text-xs text-muted">{a.slug}</div>
                        </td>
                        <td className="px-4 py-3">{a.subAccounts}</td>
                        <td className="px-4 py-3">{a.members === 0 ? <span className="text-amber-700">Owner not joined yet</span> : a.members}</td>
                        <td className="px-4 py-3 text-muted">{a.createdAt.toLocaleDateString("en-IN", { dateStyle: "medium" })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <Card className="h-fit">
            <h2 className="mb-1 font-semibold">New agency</h2>
            <p className="mb-4 text-sm text-muted">Creates the agency and an invite link for its owner.</p>
            <ActionForm action={createAgencyWithOwnerAction} className="space-y-4" resetOnSuccess>
              <Field label="Agency name" name="name" required minLength={2} />
              <Field
                label="URL name (optional)"
                name="slug"
                pattern="[a-z0-9][a-z0-9\-]{1,46}[a-z0-9]"
                title="3–48 lowercase letters, numbers or dashes"
              />
              <Field label="Owner's email" name="ownerEmail" type="email" required />
              <SubmitButton className="w-full">Create agency</SubmitButton>
            </ActionForm>
          </Card>
        </div>
      </main>
    </>
  );
}
