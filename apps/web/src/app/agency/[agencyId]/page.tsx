import { canSeeAgencySection, clientCardStats, firstAgencySection, listAgencyFunnelTypes, listArchivedSubAccounts, listClientPlans, listOnboardings, listSnapshots, listUpgradeRequests, pageSubAccounts, PAUSE_REASONS, oneByOne } from "@asr/core";
import { redirect } from "next/navigation";
import { ArrowUpRight, Building2, ChevronLeft, ChevronRight } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { AccountMenu, OnboardingLockField } from "@/components/account-menu";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormDialog } from "@/components/form-dialog";
import { LiveSearch } from "@/components/live-search";
import { Badge, ButtonLink, Card, EmptyState, Field, formatDate, PageHeader, SelectField } from "@/components/ui";
import { asUser, requireAgencyHub, startLoading } from "@/lib/session";
import { archiveSubAccountAction, restoreSubAccountAction, updateSubAccountAction } from "../../account-actions";
import { onboardClientAction } from "../../actions";
import { NeedsAttention } from "./attention";
import { clientPlanLinkAction, clientPlanOptionsAction, setClientPausedAction } from "./features/actions";
import { accountHome } from "@/lib/account-home";

export const metadata = { title: "Client accounts" };

/** Client cards per page: an agency with hundreds of clients gets a page (and a search box), not every card at once. */
const PAGE_SIZE = 60;

export default async function AgencyClientsPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ q?: string; page?: string }> }) {
  const [{ agencyId }, sp] = await Promise.all([params, searchParams]);
  const q = (sp.q ?? "").trim().slice(0, 100);
  const pageNum = Math.max(1, Number.parseInt(sp.page ?? "1", 10) || 1);
  // The client list loads while the access check runs (RLS applies).
  const main = startLoading(
    asUser((tx) =>
      oneByOne(
        () => pageSubAccounts(tx, agencyId, { q, limit: PAGE_SIZE, offset: (pageNum - 1) * PAGE_SIZE }),
        () => listOnboardings(tx, agencyId),
        () => listUpgradeRequests(tx, agencyId),
      ),
    ),
  );
  const ctx = await requireAgencyHub(agencyId);
  // Without the Client accounts list (docs/HIERARCHY.md "Agency sections"): their first section instead.
  if (!canSeeAgencySection(ctx, "clients")) redirect(`/agency/${agencyId}${firstAgencySection(ctx) ?? "/no-access"}`);
  const canCreate = ctx.role === "platform_admin" || ctx.permissions.includes("sub_accounts.create");
  const canPause = ctx.role === "platform_admin" || ctx.permissions.includes("saas_plans.manage");
  // "Edit client accounts" (docs/HIERARCHY.md "Editing client accounts"): name, time zone, kind, who manages it and app access.
  const canEdit = ctx.role !== "staff" || ctx.permissions.includes("sub_accounts.edit");
  const canDelete = ctx.role === "platform_admin" || ctx.permissions.includes("sub_accounts.delete");
  const now = new Date();
  const [[{ rows: subs, total }, onboardings, requests], [archived, plans, snaps, funnelTypes]] = await Promise.all([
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
  // People and last activity on each card (one query for the page's cards).
  const stats = subs.length ? await asUser((tx) => clientCardStats(tx, subs.map((s) => s.id))) : new Map<string, { people: number; lastActivity: Date | null }>();
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageHref = (p: number) => `/agency/${agencyId}?${new URLSearchParams({ ...(q ? { q } : {}), ...(p > 1 ? { page: String(p) } : {}) })}`;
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
        <p className="mt-1 text-xs text-muted">Self-managed accounts get no funnel type, onboarding, project tracker, fixed Library folders or chat with you: they have the Library with their own folders, and reach you with support tickets.</p>
      </div>
      <OnboardingLockField />
      <SelectField label="Funnel type (managed client accounts; its project starts from it)" name="funnelType" defaultValue={funnelTypes[0]?.key ?? ""} required>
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
      <p className="text-xs text-muted">A managed client account gets its project straight away: named after the funnel type, in Onboarding, with its tasks, managed by you (it shows in Projects). The owner gets an invitation email and signs in with Google, a password or a magic link as Account owner.</p>
    </FormDialog>
  ) : null;

  return (
    <>
      <PageHeader
        title="Client accounts"
        description={
          q ? `${total} matching “${q}”` : `${total.toLocaleString("en-IN")} ${total === 1 ? "client" : "clients"} · each has its own CRM, pipelines and team.`
        }
        actions={addButton}
      />
      <NeedsAttention agencyId={agencyId} flags={onboardings.attention} requests={requests} />
      {q || total > PAGE_SIZE ? (
        <div className="mb-4">
          <LiveSearch q={q} hidden={{}} placeholder="Search client accounts" label="Search client accounts" />
        </div>
      ) : null}
      {subs.length === 0 && q ? (
        <p className="py-10 text-center text-sm text-muted">No client account matches “{q}”.</p>
      ) : subs.length === 0 && total > 0 ? (
        <p className="py-10 text-center text-sm text-muted">
          Nothing on this page. <Link href={pageHref(1)} className="font-medium text-brand hover:underline">Back to the first page</Link>
        </p>
      ) : subs.length === 0 ? (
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
                <Link href={accountHome(s.id)} className="group flex-1 p-5">
                  <div className="flex items-start justify-between">
                    <span className="flex size-10 items-center justify-center rounded-lg bg-brand-soft text-base font-semibold text-brand">
                      {s.name.slice(0, 1).toUpperCase()}
                    </span>
                    <ArrowUpRight className="size-4 text-subtle transition group-hover:text-ink" />
                  </div>
                  <p className="mt-4 font-semibold text-ink">{s.name}</p>
                  <p className="mt-0.5 text-xs text-muted">
                    {(() => {
                      const st = stats.get(s.id);
                      const people = st ? `${st.people} ${st.people === 1 ? "person" : "people"} · ` : "";
                      return st?.lastActivity ? `${people}Last activity ${formatDate(st.lastActivity)}` : `${people}Added ${formatDate(s.createdAt)}, no activity yet`;
                    })()}
                  </p>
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
                    account={{ id: s.id, name: s.name, timezone: s.timezone, kind: s.kind as "client" | "internal", management: s.management as "managed" | "self", onboardingLock: s.onboardingLock as "open" | "locked" }}
                    canEdit={canEdit}
                    canChangeKind={canEdit}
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
                    planLink={canPause && s.kind === "client" ? { load: clientPlanOptionsAction.bind(null, agencyId, s.id), makeLink: clientPlanLinkAction.bind(null, agencyId, s.id) } : undefined}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
      {lastPage > 1 ? (
        <div className="mt-4 flex items-center justify-between text-sm text-muted">
          <span>
            {(pageNum - 1) * PAGE_SIZE + 1}–{Math.min(pageNum * PAGE_SIZE, total)} of {total.toLocaleString("en-IN")}
          </span>
          <div className="flex gap-2">
            <ButtonLink href={pageHref(pageNum - 1)} variant="secondary" size="sm" aria-disabled={pageNum <= 1} className={pageNum <= 1 ? "pointer-events-none opacity-50" : ""}>
              <ChevronLeft /> Previous
            </ButtonLink>
            <ButtonLink href={pageHref(pageNum + 1)} variant="secondary" size="sm" aria-disabled={pageNum >= lastPage} className={pageNum >= lastPage ? "pointer-events-none opacity-50" : ""}>
              Next <ChevronRight />
            </ButtonLink>
          </div>
        </div>
      ) : null}
      {archived.length ? (
        <Card className="mt-8">
          <div className="border-b border-line px-5 py-3">
            <p className="text-sm font-semibold text-ink">Deleted client accounts</p>
            <p className="text-xs text-muted">Hidden and closed to everyone. Restore one within 7 days; after that it&apos;s deleted for good.</p>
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
