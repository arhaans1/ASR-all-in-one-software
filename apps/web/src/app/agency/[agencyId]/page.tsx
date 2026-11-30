import { listSubAccounts } from "@asr/core";
import { ArrowUpRight, Building2 } from "lucide-react";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { EmptyState, Field, formatDate, PageHeader } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";
import { createSubAccountAction } from "../../actions";

export const metadata = { title: "Client accounts" };

export default async function AgencyClientsPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  await requireAgency(agencyId);
  const subs = await asUser((tx) => listSubAccounts(tx, agencyId));

  const addButton = (
    <FormDialog
      trigger="New client account"
      title="New client account"
      description="Each client business gets its own workspace with separate contacts, pipelines and team."
      action={createSubAccountAction.bind(null, agencyId)}
      submitLabel="Create"
    >
      <Field label="Business name" name="name" placeholder="Dr. Mehta Clinic" required minLength={2} autoFocus />
      <Field label="Time zone" name="timezone" defaultValue="Asia/Kolkata" />
    </FormDialog>
  );

  return (
    <>
      <PageHeader
        title="Client accounts"
        description={`${subs.length} ${subs.length === 1 ? "client" : "clients"} · each has its own CRM, pipelines and team.`}
        actions={addButton}
      />
      {subs.length === 0 ? (
        <EmptyState icon={Building2} title="No client accounts yet" action={addButton}>
          Add your first client business to start managing its contacts and deals.
        </EmptyState>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {subs.map((s) => (
            <Link
              key={s.id}
              href={`/s/${s.id}`}
              className="group rounded-xl border border-line bg-surface p-5 shadow-xs transition hover:border-line-strong hover:shadow-sm"
            >
              <div className="flex items-start justify-between">
                <span className="flex size-10 items-center justify-center rounded-lg bg-brand-soft text-base font-semibold text-brand">
                  {s.name.slice(0, 1).toUpperCase()}
                </span>
                <ArrowUpRight className="size-4 text-subtle transition group-hover:text-ink" />
              </div>
              <p className="mt-4 font-semibold text-ink">{s.name}</p>
              <p className="mt-0.5 text-xs text-muted">Added {formatDate(s.createdAt)}</p>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
