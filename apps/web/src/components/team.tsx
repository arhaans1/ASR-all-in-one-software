import { formatPhone, MODULES } from "@asr/core";
import { Clock } from "lucide-react";
import { renewInvitationAction, resendInvitationAction, revokeInvitationAction } from "@/app/team-actions";
import { ActionForm, SubmitButton } from "./action-form";
import { ConfirmDialog } from "./confirm-dialog";
import { Badge, Checkbox, formatDate } from "./ui";

type PendingInvite = {
  id: string;
  email: string;
  phone: string | null;
  agencyRole: string | null;
  subAccountRole: string | null;
  /** The role picked in the invite, by name (custom roles included); null for a plain Owner / Admin invite. */
  roleName?: string | null;
  modules: string[];
  expiresAt: Date;
  expired: boolean;
};

const ROLE_LABEL: Record<string, string> = { owner: "Owner", staff: "Admin", admin: "Admin", user: "Team member" };

export function roleLabel(role: string) {
  return ROLE_LABEL[role] ?? role;
}

export function moduleLabels(keys: string[]) {
  return MODULES.filter((m) => keys.includes(m.key)).map((m) => m.label);
}

export function RoleBadge({ role }: { role: string }) {
  return <Badge tone={role === "owner" || role === "admin" ? "brand" : "neutral"}>{roleLabel(role)}</Badge>;
}

export function PendingInvites({ invites, path, canManage }: { invites: PendingInvite[]; path: string; canManage: boolean }) {
  if (invites.length === 0) return null;
  return (
    <section className="mt-8">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink">
        Pending invitations <Badge>{invites.length}</Badge>
      </h2>
      <ul className="divide-y divide-line rounded-xl border border-line bg-surface shadow-xs">
        {invites.map((i) => (
          <li key={i.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full border border-dashed border-line-strong text-subtle">
                <Clock className="size-4" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-ink">{i.email}</p>
                {i.phone ? <p className="truncate text-xs text-muted">{formatPhone(i.phone)}</p> : null}
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                  {i.roleName && i.agencyRole !== "owner" ? <Badge tone="neutral">{i.roleName}</Badge> : <RoleBadge role={i.agencyRole ?? i.subAccountRole ?? ""} />}
                  {i.subAccountRole === "user" && i.modules.length > 0 ? <span>{moduleLabels(i.modules).join(", ")}</span> : null}
                  {i.expired ? <Badge tone="danger">Link expired</Badge> : <span>· expires {formatDate(i.expiresAt)}</span>}
                </div>
              </div>
            </div>
            {canManage ? (
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-start">
                <ActionForm action={resendInvitationAction.bind(null, i.id, path)} className="sm:max-w-sm">
                  <SubmitButton variant="secondary" size="sm">
                    Resend
                  </SubmitButton>
                </ActionForm>
                <ActionForm action={renewInvitationAction.bind(null, i.id, path)} className="sm:max-w-sm">
                  <SubmitButton variant="ghost" size="sm">
                    Copy new link
                  </SubmitButton>
                </ActionForm>
                <ConfirmDialog
                  trigger="Cancel invite"
                  triggerClassName="text-danger hover:text-danger"
                  title="Cancel this invitation?"
                  description={`${i.email}'s link stops working. You can invite them again later.`}
                  action={revokeInvitationAction.bind(null, i.id, path)}
                  confirmLabel="Cancel invite"
                  successMessage="Invitation cancelled."
                />
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Checkboxes for the modules a sub-account team member may open (built modules only). */
export function ModuleCheckboxes({ selected = [] }: { selected?: string[] }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-ink">Can open</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-2 rounded-lg border border-line bg-surface-muted/50 px-3 py-2.5">
        {MODULES.filter((m) => m.available).map((m) => (
          <Checkbox key={m.key} name="modules" value={m.key} defaultChecked={selected.includes(m.key)} label={m.label} />
        ))}
      </div>
      <p className="mt-1.5 text-xs text-muted">Only applies to team members; admins can open everything.</p>
    </fieldset>
  );
}
