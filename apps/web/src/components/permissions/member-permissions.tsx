"use client";

import { DATA_SCOPES, type DataScope } from "@asr/core/permissions-catalog";
import { Copy, KeyRound, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { copyPermissionsAction, setMembershipAction, setOverrideAction } from "@/app/permission-actions";
import { Button, Label, Select } from "../ui";
import { Sheet } from "../ui/overlay";
import { PermissionMatrix } from "./permission-matrix";

export type RoleOption = { id: string; name: string; level: string; rank: number; permissions: string[]; isSystem: boolean; dataScope?: DataScope | null; place?: "system" | "agency" | "account" };
export type MemberRow = {
  membershipId: string;
  name: string;
  roleId: string;
  roleName: string;
  isAgencyRole: boolean;
  dataScope: DataScope;
  status: "active" | "suspended";
  overrides: { key: string; effect: "allow" | "deny" }[];
  canManage: boolean;
};

/** One person's access in a client account: role, data scope, status, per-key overrides, copy from someone else. */
export function MemberPermissions({
  subAccountId,
  agencyId,
  member,
  roles,
  others,
  enabledSuperadmin,
  actorHolds,
}: {
  subAccountId: string;
  agencyId: string;
  member: MemberRow;
  roles: RoleOption[];
  others: { membershipId: string; name: string }[];
  enabledSuperadmin: string[];
  actorHolds: string[] | null;
}) {
  const [open, setOpen] = useState(false);
  const [roleId, setRoleId] = useState(member.roleId);
  const [scope, setScope] = useState<DataScope>(member.dataScope);
  const [status, setStatus] = useState(member.status);
  const [overrides, setOverrides] = useState(() => new Map(member.overrides.map((o) => [o.key, o.effect])));
  const [copyFrom, setCopyFrom] = useState("");
  const [busy, start] = useTransition();
  const router = useRouter();
  const options = roles.filter((r) => (member.isAgencyRole ? r.level === "agency" : r.level === "sub_account"));
  const role = roles.find((r) => r.id === roleId);
  const dirty = roleId !== member.roleId || scope !== member.dataScope || status !== member.status;
  const disabled = !member.canManage || busy;

  const run = (fn: () => Promise<{ ok: true } | { ok?: false; error: string }>, done?: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error);
      if (done) toast.success(done);
      router.refresh();
    });

  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <KeyRound /> Permissions
      </Button>
      <Sheet wide open={open} onOpenChange={setOpen} title={`${member.name}'s access`} description={member.canManage ? "Role, which records they see, and exceptions for single permissions." : "You can see this person's access but not change it."}>
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="pm-role">Role</Label>
              <Select
                id="pm-role"
                value={roleId}
                onChange={(e) => {
                  // Picking a role fills its records setting too; both stay changeable before saving.
                  setRoleId(e.target.value);
                  const picked = roles.find((r) => r.id === e.target.value);
                  if (picked?.dataScope) setScope(picked.dataScope);
                }}
                disabled={disabled}
              >
                {options.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.isSystem ? "" : r.place === "account" ? " (this account)" : " (custom)"}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="pm-scope">Records they see</Label>
              <Select id="pm-scope" value={scope} onChange={(e) => setScope(e.target.value as DataScope)} disabled={disabled}>
                {Object.entries(DATA_SCOPES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="pm-status">Status</Label>
              <Select id="pm-status" value={status} onChange={(e) => setStatus(e.target.value as "active" | "suspended")} disabled={disabled}>
                <option value="active">Active</option>
                <option value="suspended">Suspended (no access)</option>
              </Select>
            </div>
            <div className="flex items-end">
              <Button
                className="w-full"
                disabled={!dirty || disabled}
                onClick={() => run(() => setMembershipAction(subAccountId, agencyId, member.membershipId, { roleId, dataScope: scope, status }), "Access saved.")}
              >
                {busy ? <Loader2 className="animate-spin" /> : null} Save role and scope
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted">
            &ldquo;Only records assigned to them&rdquo; limits contacts, deals, conversations and appointments to the ones they own or are assigned to, admins included.
          </p>

          <div>
            <p className="mb-2 text-sm font-semibold text-ink">Permissions</p>
            <p className="mb-3 text-xs text-muted">Each module follows the role unless you allow or deny it for this person. A module must be on for its other permissions to work.</p>
            <PermissionMatrix
              levels={["sub_account"]}
              enabledSuperadmin={new Set(enabledSuperadmin)}
              actorHolds={actorHolds ? new Set(actorHolds) : null}
              disabled={disabled}
              mode={{
                kind: "member",
                roleGrants: new Set(role?.permissions ?? []),
                overrides,
                onOverride: (key, effect) => {
                  const prev = new Map(overrides);
                  const next = new Map(overrides);
                  if (effect) next.set(key, effect);
                  else next.delete(key);
                  setOverrides(next);
                  start(async () => {
                    const res = await setOverrideAction(subAccountId, agencyId, member.membershipId, key, effect);
                    if (!res.ok) {
                      setOverrides(prev);
                      toast.error(res.error);
                    }
                  });
                },
              }}
            />
          </div>

          {member.canManage && others.length ? (
            <div className="rounded-lg border border-line p-3">
              <Label htmlFor="pm-copy">Copy permissions from</Label>
              <div className="flex gap-2">
                <Select id="pm-copy" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
                  <option value="">Choose a person…</option>
                  {others.map((o) => (
                    <option key={o.membershipId} value={o.membershipId}>
                      {o.name}
                    </option>
                  ))}
                </Select>
                <Button variant="secondary" disabled={!copyFrom || busy} onClick={() => run(() => copyPermissionsAction(subAccountId, copyFrom, member.membershipId), "Permissions copied.")}>
                  <Copy /> Copy
                </Button>
              </div>
              <p className="mt-1 text-xs text-muted">Copies their role, data scope and exceptions (replacing this person&apos;s).</p>
            </div>
          ) : null}
        </div>
      </Sheet>
    </>
  );
}
