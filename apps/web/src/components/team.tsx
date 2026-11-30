import { MODULES } from "@asr/core";
import { renewInvitationAction, revokeInvitationAction } from "@/app/team-actions";
import { ActionForm, SubmitButton } from "./action-form";

type PendingInvite = {
  id: string;
  email: string;
  agencyRole: string | null;
  subAccountRole: string | null;
  modules: string[];
  expiresAt: Date;
  expired: boolean;
};

const ROLE_LABEL: Record<string, string> = { owner: "Owner", staff: "Staff", admin: "Admin", user: "Team member" };

export function roleLabel(role: string) {
  return ROLE_LABEL[role] ?? role;
}

export function moduleLabels(keys: string[]) {
  return MODULES.filter((m) => keys.includes(m.key)).map((m) => m.label);
}

export function PendingInvites({ invites, path, canManage }: { invites: PendingInvite[]; path: string; canManage: boolean }) {
  if (invites.length === 0) return null;
  return (
    <div className="mt-6">
      <h3 className="mb-2 text-sm font-medium text-muted">Pending invitations</h3>
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {invites.map((i) => (
          <li key={i.id} className="p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-medium">{i.email}</span>
                <span className="text-muted"> · {roleLabel(i.agencyRole ?? i.subAccountRole ?? "")}</span>
                {i.subAccountRole === "user" && i.modules.length > 0 ? (
                  <span className="text-muted"> · {moduleLabels(i.modules).join(", ")}</span>
                ) : null}
                <div className={`text-xs ${i.expired ? "text-red-600" : "text-muted"}`}>
                  {i.expired
                    ? "Link expired"
                    : `Link expires ${i.expiresAt.toLocaleDateString("en-IN", { dateStyle: "medium" })}`}
                </div>
              </div>
              {canManage ? (
                <div className="flex gap-2">
                  <ActionForm action={renewInvitationAction.bind(null, i.id, path)}>
                    <SubmitButton variant="secondary" small>New link</SubmitButton>
                  </ActionForm>
                  <ActionForm action={revokeInvitationAction.bind(null, i.id, path)}>
                    <SubmitButton variant="danger" small>Cancel</SubmitButton>
                  </ActionForm>
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Checkboxes for the modules a sub-account team member may open (built modules only). */
export function ModuleCheckboxes({ selected = [] }: { selected?: string[] }) {
  return (
    <fieldset className="text-sm">
      <legend className="mb-1 font-medium">Can open (for team members)</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {MODULES.filter((m) => m.available).map((m) => (
          <label key={m.key} className="inline-flex items-center gap-1.5">
            <input type="checkbox" name="modules" value={m.key} defaultChecked={selected.includes(m.key)} />
            {m.label}
          </label>
        ))}
      </div>
      <p className="mt-1 text-xs text-muted">Admins can open everything. More modules appear here as they are built.</p>
    </fieldset>
  );
}
