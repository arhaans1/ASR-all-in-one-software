import { canManage, isPlatformOwner, listAgencySuperadminKeys, listPendingInvitations, listRoles, listSubAccountAccess, listSubAccountRoles, listSubAccountTeam, listTeams, listAccountPeople, MODULES, myRoleRank, oneByOne, teamPhones, type AccountTeam } from "@asr/core";
import { LogInAs } from "@/components/permissions/log-in-as";
import { MemberPermissions } from "@/components/permissions/member-permissions";
import { KeyRound, Users, UsersRound } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { InviteRoleFields } from "@/components/permissions/invite-role-fields";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormDialog } from "@/components/form-dialog";
import { PendingInvites, RoleBadge, moduleLabels } from "@/components/team";
import { InvitePhoneField } from "@/components/invite-phone-field";
import { TeamPhone } from "@/components/team-phone";
import { Avatar, Badge, Card, EmptyState, Field, PageHeader } from "@/components/ui";
import { AccountSettingsTabs } from "../account-settings-tabs";
import { asUser, requireSubAccount, startLoading } from "@/lib/session";
import { deleteTeamAction, inviteSubAccountMemberAction, removeSubAccountMemberAction, saveTeamAction } from "../../../team-actions";

export const metadata = { title: "Team" };

export default async function SubAccountTeamPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ owner?: string }> }) {
  const { subAccountId } = await params;
  const { owner } = await searchParams;
  // The account's own team lists don't depend on the agency: start them while the access check runs (RLS applies).
  const own = startLoading(
    asUser((tx) =>
      oneByOne(
        () => listSubAccountTeam(tx, subAccountId),
        () => listSubAccountAccess(tx, subAccountId),
        () => isPlatformOwner(tx),
        () => listTeams(tx, subAccountId),
      ),
    ),
  );
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) {
    // People who may see the team (users.view) get a read-only list.
    if (!ctx.permissions.includes("users.view")) notFound();
    return <ReadOnlyTeam subAccountId={subAccountId} name={ctx.subAccount.name} agencyName={ctx.agency.name} me={ctx.userId} />;
  }

  const [[team, access, platformOwner, teams], [invites, accountRoles, agencyRoles, superadmin, rank, accountPeople, phones]] = await Promise.all([
    own(),
    asUser((tx) =>
      oneByOne(
        () => listPendingInvitations(tx, { agencyId: ctx.agency.id, subAccountId }),
        // Client account roles (built in, the agency's, this account's own) for invites and the Permissions sheet;
        // agency staff roles for assigned agency staff.
        async () => (await listSubAccountRoles(tx, ctx.agency.id, subAccountId)).filter((r) => r.level === "sub_account"),
        async () => (await listRoles(tx, ctx.agency.id)).filter((r) => r.level === "agency"),
        () => listAgencySuperadminKeys(tx, ctx.agency.id),
        () => myRoleRank(tx, ctx.agency.id, subAccountId, ctx.userId),
        () => listAccountPeople(tx, ctx.agency.id, subAccountId),
        () => teamPhones(tx, ctx.agency.id, subAccountId),
      ),
    ),
  ]);
  const roles = [...accountRoles, ...agencyRoles];
  // Invites offer the roles ranked no higher than the inviter's (the database refuses the rest).
  const inviteRoles = accountRoles.filter((r) => r.rank <= rank);
  const enabledSuperadmin = superadmin.filter((k) => k.enabled).map((k) => k.key);
  const legacyIds = new Set(team.map((m) => m.userId));
  // Agency staff assigned to this account (not on its own team) are listed too.
  const assignedStaff = access.filter((a) => a.isAgencyRole && !legacyIds.has(a.userId));
  const permissionsFor = (userId: string) => {
    const member = access.find((a) => a.userId === userId);
    if (!member) return null;
    return (
      <MemberPermissions
        subAccountId={subAccountId}
        agencyId={ctx.agency.id}
        member={member}
        roles={roles}
        others={access.filter((a) => a.membershipId !== member.membershipId && a.isAgencyRole === member.isAgencyRole).map((a) => ({ membershipId: a.membershipId, name: a.name }))}
        enabledSuperadmin={enabledSuperadmin}
        actorHolds={platformOwner ? null : ctx.permissions}
      />
    );
  };

  const invite = (
    <FormDialog
      trigger="Add user"
      title={`Add someone to ${ctx.subAccount.name}`}
      description="They're on the team straight away and can sign in with this email. We email them how."
      action={inviteSubAccountMemberAction.bind(null, subAccountId)}
      submitLabel="Add to team"
    >
      <Field label="Name" name="name" autoFocus maxLength={100} placeholder="Optional" />
      <Field label="Email" name="email" type="email" required placeholder="name@company.com" />
      <InvitePhoneField help="They can sign in with a WhatsApp code sent to this number, or a code by email." />
      <InviteRoleFields
        roles={inviteRoles.map((r) => ({ id: r.id, key: r.key, name: r.name, place: r.place, dataScope: r.dataScope, permissions: r.permissions }))}
        modules={MODULES.filter((m) => m.available).map((m) => ({ key: m.key, label: m.label }))}
        defaultRoleId={inviteRoles.find((r) => r.key === "sub_member")?.id ?? inviteRoles[0]?.id ?? ""}
      />
    </FormDialog>
  );
  const headerActions = (
    <div className="flex items-center gap-2">
      <Link href={`/s/${subAccountId}/team/roles`} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-control-border px-3 text-sm font-medium text-ink hover:bg-surface-muted">
        <KeyRound className="size-4" /> Roles
      </Link>
      {invite}
    </div>
  );

  return (
    <>
      <PageHeader
        title="Team"
        description={`People at ${ctx.subAccount.name} who can sign in. ${ctx.agency.name}'s agency team always has access.`}
        actions={headerActions}
      />
      <AccountSettingsTabs subAccountId={subAccountId} active="team" ctx={ctx} />
      {owner === "phone-taken" ? (
        <p role="status" className="mb-4 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-ink">
          The owner&apos;s phone number wasn&apos;t linked: another account already signs in with it. They can sign in by email.
        </p>
      ) : null}
      {team.length === 0 ? (
        <EmptyState icon={Users} title="No team members yet" action={invite}>
          Add the client or their staff. You choose exactly what each person can open.
        </EmptyState>
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {team.map((m) => (
              <li key={m.userId} className="px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar name={m.name ?? m.email ?? "?"} />
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{m.name ?? m.email}</p>
                      <p className="truncate text-xs text-muted">{m.email}</p>
                      <TeamPhone agencyId={ctx.agency.id} subAccountId={subAccountId} userId={m.userId} name={m.name ?? m.email ?? "This person"} info={phones.get(m.userId)} />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <AccessSummary access={access.find((a) => a.userId === m.userId)} />
                    {permissionsFor(m.userId)}
                    {ctx.permissions.includes("users.impersonate") && m.userId !== ctx.userId ? <LogInAs subAccountId={subAccountId} userId={m.userId} name={m.name ?? m.email ?? "them"} /> : null}
                    {m.userId !== ctx.userId ? (
                      <ConfirmDialog
                        trigger="Remove"
                        title={`Remove ${m.name ?? m.email ?? "this person"}?`}
                        description={`They lose access to ${ctx.subAccount.name} straight away. You can add them again later.`}
                        action={removeSubAccountMemberAction.bind(null, subAccountId, m.userId)}
                        confirmLabel="Remove"
                        successMessage="Removed from the team."
                      />
                    ) : (
                      <span className="text-xs text-muted">You</span>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {assignedStaff.length ? (
        <Card className="mt-6">
          <div className="border-b border-line px-5 py-3">
            <p className="text-sm font-semibold text-ink">Agency staff assigned to this account</p>
            <p className="text-xs text-muted">Set on the agency&apos;s Team page. Their access here can be fine-tuned.</p>
          </div>
          <ul className="divide-y divide-line">
            {assignedStaff.map((a) => (
              <li key={a.membershipId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={a.name} />
                  <div className="min-w-0">
                    <p className="truncate font-medium text-ink">{a.name}</p>
                    <p className="truncate text-xs text-muted">{a.email}</p>
                    <TeamPhone agencyId={ctx.agency.id} subAccountId={subAccountId} userId={a.userId} name={a.name} info={phones.get(a.userId)} />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <AccessSummary access={a} />
                  {permissionsFor(a.userId)}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <PendingInvites invites={invites} path={`/s/${subAccountId}/team`} canManage />
      <TeamsCard
        subAccountId={subAccountId}
        teams={teams}
        people={accountPeople}
        teamScoped={access.filter((a) => a.dataScope === "team").length}
        canEdit={platformOwner || ctx.permissions.includes("users.manage_users")}
      />
    </>
  );
}

function AccessSummary({ access }: { access: { roleName: string; dataScope: string; status: string; overrides: unknown[] } | undefined }) {
  if (!access) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-xs">
      <Badge tone={access.status === "suspended" ? "danger" : "brand"}>{access.status === "suspended" ? "Suspended" : access.roleName}</Badge>
      {access.dataScope !== "all" ? <Badge>{access.dataScope === "assigned" ? "Assigned records only" : "Team records only"}</Badge> : null}
      {access.overrides.length ? <span className="text-muted">{access.overrides.length} exception{access.overrides.length === 1 ? "" : "s"}</span> : null}
    </span>
  );
}

type Person = { userId: string; name: string };

/**
 * Teams inside the account, for the "team" data scope: someone limited to team records sees the records of everyone
 * on their teams (docs/HIERARCHY.md "Teams"). Only people with access to the account can be picked.
 */
function TeamsCard({ subAccountId, teams, people, teamScoped, canEdit }: { subAccountId: string; teams: AccountTeam[]; people: Person[]; teamScoped: number; canEdit: boolean }) {
  const form = (t: AccountTeam | null) => (
    <FormDialog
      trigger={t ? "Edit" : "New team"}
      triggerVariant={t ? "secondary" : "primary"}
      triggerSize="sm"
      triggerLabel={t ? `Edit ${t.name}` : undefined}
      title={t ? `Edit ${t.name}` : "New team"}
      description="People limited to team records see the contacts, deals, conversations and appointments of everyone on their teams."
      action={saveTeamAction.bind(null, subAccountId, t?.id ?? null)}
      submitLabel={t ? "Save team" : "Add team"}
    >
      <Field label="Name" name="name" required maxLength={80} defaultValue={t?.name ?? ""} placeholder="e.g. Sales" />
      <fieldset className="mt-4">
        <legend className="text-sm font-medium text-ink">People on this team</legend>
        {people.length === 0 ? (
          <p className="mt-1 text-xs text-muted">Add people to the account first.</p>
        ) : (
          <div className="mt-2 max-h-64 space-y-1.5 overflow-y-auto">
            {people.map((p) => (
              <label key={p.userId} className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" name="memberIds" value={p.userId} defaultChecked={!!t?.members.some((m) => m.userId === p.userId)} className="size-4 accent-brand" />
                <span className="truncate">{p.name}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
    </FormDialog>
  );
  return (
    <Card className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div>
          <p className="text-sm font-semibold text-ink">Teams</p>
          <p className="text-xs text-muted">
            For people whose access is &ldquo;Team records only&rdquo;: they see the records of everyone on their teams.
            {teamScoped ? ` ${teamScoped} ${teamScoped === 1 ? "person is" : "people are"} limited to team records.` : ""}
          </p>
        </div>
        {canEdit ? form(null) : null}
      </div>
      {teams.length === 0 ? (
        <div className="flex items-center gap-3 px-5 py-4 text-sm text-muted">
          <UsersRound className="size-4 shrink-0" aria-hidden />
          No teams yet. Someone limited to team records sees only their own records until they&apos;re on a team.
        </div>
      ) : (
        <ul className="divide-y divide-line">
          {teams.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="min-w-0">
                <p className="truncate font-medium text-ink">{t.name}</p>
                <p className="truncate text-xs text-muted">{t.members.length ? t.members.map((m) => m.name).join(", ") : "Nobody on it yet"}</p>
              </div>
              {canEdit ? (
                <div className="flex items-center gap-2">
                  {form(t)}
                  <ConfirmDialog
                    trigger="Delete"
                    title={`Delete the ${t.name} team?`}
                    description="Nobody loses access to the account. People limited to team records stop seeing this team's records."
                    action={deleteTeamAction.bind(null, subAccountId, t.id)}
                    confirmLabel="Delete team"
                    successMessage="Team deleted."
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The team as a non-admin with "See the team" sees it: names, emails and roles, nothing to change. */
async function ReadOnlyTeam({ subAccountId, name, agencyName, me }: { subAccountId: string; name: string; agencyName: string; me: string }) {
  const [team, teams] = await asUser((tx) => oneByOne(() => listSubAccountTeam(tx, subAccountId), () => listTeams(tx, subAccountId)));
  return (
    <>
      <PageHeader title="Team" description={`People at ${name} who can sign in. ${agencyName}'s agency team always has access. Only admins can change the team.`} />
      {team.length === 0 ? (
        <EmptyState icon={Users} title="No team members yet">
          An admin can add people here.
        </EmptyState>
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {team.map((m) => (
              <li key={m.userId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={m.name ?? m.email ?? "?"} />
                  <div className="min-w-0">
                    <p className="truncate font-medium text-ink">
                      {m.name ?? m.email}
                      {m.userId === me ? <span className="ml-1.5 text-xs font-normal text-muted">(you)</span> : null}
                    </p>
                    <p className="truncate text-xs text-muted">{m.email}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                  <RoleBadge role={m.role} />
                  {m.role === "user" && m.modules.length ? <span>{moduleLabels(m.modules).join(", ")}</span> : null}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {teams.length ? <TeamsCard subAccountId={subAccountId} teams={teams} people={[]} teamScoped={0} canEdit={false} /> : null}
    </>
  );
}
