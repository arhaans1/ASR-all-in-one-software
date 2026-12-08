import { listAgencyFunnelTypes, listArchivedSubAccounts, listClientPlans, listOnboardings, listSnapshots, listSubAccounts, listUpgradeRequests, PAUSE_REASONS, oneByOne } from "@asr/core";
import { ArrowUpRight, Building2 } from "lucide-react";
import Link from "next/link";
import { AccountMenu } from "@/components/account-menu";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, EmptyState, Field, formatDate, PageHeader, SelectField } from "@/components/ui";
import { asUser, requireAgency, startLoading } from "@/lib/session";
import { archiveSubAccountAction, restoreSubAccountAction, updateSubAccountAction } from "../../account-actions";
import { onboardClientAction } from "../../actions";
import { NeedsAttention } from "./attention";
import { setClientPausedAction } from "./features/actions";

export const metadata = { title: "Client accounts" };

export default async function AgencyClientsPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  // The client list loads while the access check runs (RLS applies).
  const main = startLoading(asUser((tx) => oneByOne(() => listSubAccounts(tx, agencyId), () => listOnboardings(tx, agencyId), () => listUpgradeRequests(tx, agencyId))));
  const ctx = await requireAgency(agencyId);
  const canCreate = ctx.role === "platform_admin" || ctx.permissions.includes("sub_accounts.create");
  const canPause = ctx.role === "platform_admin" || ctx.permissions.includes("saas_plans.manage");
  const canEdit = ctx.role !== "staff" || canCreate;
  const canDelete = ctx.role === "platform_admin" || ctx.permissions.includes("sub_accounts.delete");
  const now = new Date();
  const [[subs, onboardings, requests], [archived, plans, snaps, funnelTypes]] = await Promise.all([
    main(),
    canDelete || canCreate
      ? asUser((tx) =>
          oneByOne(
            () => (canDelete ? listArchivedSubAccounts(tx, agencyId) : []),
            () => (canCreate ? listClientPlans(tx, agencyId) : []),
            () => (canCreate ? listSnapshots(tx, agencyId) : []),
            // The agency's own funnel types (docs/ONBOARDING-REVAMP.md §9), or the built-in list.
            async () => (canCreate ? (await listAgencyFunnelTypes(tx, agencyId)).types : []),
          ),
        )
      : ([[], [], [], []] as const),
  ]);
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
      <div>
        <SelectField label="Who manages it" name="management" defaultValue="managed">
          <option value="managed">Managed by agency</option>
          <option value="self">Self-managed by client</option>
        </SelectField>
        <p className="mt-1 text-xs text-muted">Self-managed accounts get no funnel type, onboarding, project tracker or fixed Library folders: just the Library with their own folders.</p>
      </div>
      <SelectField label="Funnel type (managed accounts; you can change it later)" name="funnelType" defaultValue="">
        <option value="">Decide later</option>
        {funnelTypes.map((f) => (
          <option key={f.key} value={f.key}>
            {f.name}
          </option>
        ))}
      </SelectField>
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
        <SelectField label="Start from a template" name="snapshotId" defaultValue="">
          <option value="">Blank (or the plan&apos;s template)</option>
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
      <p className="text-xs text-muted">No project is started yet: open the account's Project overview and launch it when you're ready (it's named after the funnel type, with its tasks). The owner gets an invitation email and signs in with Google, a password or a magic link as Account owner.</p>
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
                    {s.management === "self" ? <Badge>Self-managed</Badge> : null}
                    {pendingOwner.has(s.id) ? <Badge tone="warning">Owner invited, not joined yet</Badge> : null}
                    {paused ? <Badge tone="danger">Paused{reason ? `: ${reason.toLowerCase()}` : ""}</Badge> : null}
                    {s.billingPausedAt && !paused ? <Badge tone="warning">Payment failed: pauses {formatDate(s.billingPausedAt)}</Badge> : null}
                  </div>
                </Link>
                <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-2">
                  <span className="text-xs text-muted">{s.kind === "internal" ? "Our own workspace" : "Client business"}</span>
                  <AccountMenu
                    account={{ id: s.id, name: s.name, timezone: s.timezone, kind: s.kind as "client" | "internal", management: s.management as "managed" | "self" }}
                    canEdit={canEdit}
                    canChangeKind={canCreate}
                    editAction={updateSubAccountAction.bind(null, agencyId, s.id)}
                    deleteAction={canDelete ? archiveSubAccountAction.bind(null, agencyId, s.id, "stay") : undefined}
                    deleteNote={
                      s.kind === "internal"
                        ? "This is your own workspace. If it sells client plans, it can't be deleted until those plan products are archived and their subscriptions have ended."
                        : s.billingSubscriptionId
                          ? "This account is paid for by a client plan subscription. Deleting it doesn't cancel the subscription: cancel it in your workspace's Payments first."
                          : undefined
                    }
                    pause={canPause && s.kind === "client" ? { paused, scheduled: !!s.billingPausedAt, action: setClientPausedAction.bind(null, agencyId, s.id, !paused) } : undefined}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
      {archived.length ? (
        <Card className="mt-8">
          <div className="border-b border-line px-5 py-3">
            <p className="text-sm font-semibold text-ink">Deleted client accounts</p>
            <p className="text-xs text-muted">Hidden and closed to everyone. Restore one within 30 days; after that it&apos;s deleted for good.</p>
          </div>
          <ul className="divide-y divide-line">
            {archived.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink">{a.name}</p>
                  <p className="text-xs text-muted">
                    Deleted {formatDate(a.deletedAt)} · removed for good on {formatDate(a.purgeAt)}
                  </p>
                </div>
                <ConfirmDialog
                  trigger="Restore"
                  triggerVariant="secondary"
                  danger={false}
                  title={`Restore ${a.name}?`}
                  description="Its team can sign in again and its pages, forms and booking links work again."
                  action={restoreSubAccountAction.bind(null, agencyId, a.id)}
                  confirmLabel="Restore"
                />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );
}
