import { listClientPlans, listOnboardings, listSnapshots, listSubAccounts, listUpgradeRequests, PAUSE_REASONS } from "@asr/core";
import { ArrowUpRight, Building2 } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { FormDialog } from "@/components/form-dialog";
import { Badge, EmptyState, Field, formatDate, PageHeader, SelectField } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";
import { onboardClientAction } from "../../actions";
import { NeedsAttention } from "./attention";
import { setClientPausedAction } from "./features/actions";

export const metadata = { title: "Client accounts" };

export default async function AgencyClientsPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgency(agencyId);
  const canCreate = ctx.role === "platform_admin" || ctx.permissions.includes("sub_accounts.create");
  const canPause = ctx.role === "platform_admin" || ctx.permissions.includes("saas_plans.manage");
  const now = new Date();
  const { subs, plans, snaps, onboardings, requests } = await asUser(async (tx) => ({
    subs: await listSubAccounts(tx, agencyId),
    plans: canCreate ? await listClientPlans(tx, agencyId) : [],
    snaps: canCreate ? await listSnapshots(tx, agencyId) : [],
    onboardings: await listOnboardings(tx, agencyId),
    requests: await listUpgradeRequests(tx, agencyId),
  }));
  const pendingOwner = new Map(onboardings.recent.filter((o) => o.invitation_id && !o.invitation_accepted && o.sub_account_id).map((o) => [o.sub_account_id!, o.owner_email]));

  const addButton = canCreate ? (
    <FormDialog
      trigger="New client account"
      title="New client account"
      description="Each client business gets its own workspace with separate contacts, pipelines and team."
      action={onboardClientAction.bind(null, agencyId)}
      submitLabel="Create"
    >
      <Field label="Business name" name="name" placeholder="Dr. Mehta Clinic" required minLength={2} autoFocus />
      <div className="grid grid-cols-2 gap-3">
        <SelectField label="Kind" name="kind" defaultValue="client">
          <option value="client">Client business</option>
          <option value="internal">Our own workspace</option>
        </SelectField>
        <Field label="Time zone" name="timezone" defaultValue="Asia/Kolkata" />
      </div>
      {plans.length ? (
        <SelectField label="Plan" name="planId" defaultValue="">
          <option value="">No plan (everything your agency has)</option>
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      {snaps.length ? (
        <SelectField label="Start from a snapshot" name="snapshotId" defaultValue="">
          <option value="">Blank (or the plan&apos;s snapshot)</option>
          {snaps.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Owner's email" name="ownerEmail" type="email" hint="optional" placeholder="owner@clinic.com" />
        <Field label="Owner's name" name="ownerName" hint="optional" />
      </div>
      <p className="text-xs text-muted">The owner gets an invitation email and signs in with Google, a password or a magic link as Account owner.</p>
    </FormDialog>
  ) : null;

  return (
    <>
      <PageHeader
        title="Client accounts"
        description={`${subs.length} ${subs.length === 1 ? "client" : "clients"} · each has its own CRM, pipelines and team.`}
        actions={addButton}
      />
      <NeedsAttention agencyId={agencyId} flags={onboardings.attention} requests={requests} />
      {subs.length === 0 ? (
        <EmptyState icon={Building2} title="No client accounts yet" action={addButton}>
          Add your first client business to start managing its contacts and deals.
        </EmptyState>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {subs.map((s) => {
            const paused = s.billingPausedAt !== null && s.billingPausedAt <= now;
            const reason = s.billingPauseReason ? PAUSE_REASONS[s.billingPauseReason as keyof typeof PAUSE_REASONS] : null;
            return (
              <div key={s.id} className="flex flex-col rounded-xl border border-line bg-surface shadow-xs transition hover:border-line-strong hover:shadow-sm">
                <Link href={`/s/${s.id}`} className="group flex-1 p-5">
                  <div className="flex items-start justify-between">
                    <span className="flex size-10 items-center justify-center rounded-lg bg-brand-soft text-base font-semibold text-brand">
                      {s.name.slice(0, 1).toUpperCase()}
                    </span>
                    <ArrowUpRight className="size-4 text-subtle transition group-hover:text-ink" />
                  </div>
                  <p className="mt-4 font-semibold text-ink">{s.name}</p>
                  <p className="mt-0.5 text-xs text-muted">Added {formatDate(s.createdAt)}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {pendingOwner.has(s.id) ? <Badge tone="warning">Owner invited, not joined yet</Badge> : null}
                    {paused ? <Badge tone="danger">Paused{reason ? `: ${reason.toLowerCase()}` : ""}</Badge> : null}
                    {s.billingPausedAt && !paused ? <Badge tone="warning">Payment failed: pauses {formatDate(s.billingPausedAt)}</Badge> : null}
                  </div>
                </Link>
                {canPause && s.kind === "client" ? (
                  <ActionForm action={setClientPausedAction.bind(null, agencyId, s.id, !paused)} successMessage={paused ? "Account resumed" : "Account paused"} className="border-t border-line px-5 py-2.5">
                    <SubmitButton variant="ghost" size="sm">
                      {paused ? "Resume account" : s.billingPausedAt ? "Pause now" : "Pause account"}
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
