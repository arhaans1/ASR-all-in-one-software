"use client";

import { PERMISSIONS } from "@asr/core/permissions-catalog";
import { Copy, Eye, Loader2, Lock, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createRoleAction, deleteRoleAction, renameRoleAction, setRoleDefaultAction, setRolePermissionAction, setSuperadminKeyAction } from "@/app/permission-actions";
import { PermissionMatrix } from "@/components/permissions/permission-matrix";
import { Badge, Button, Card, Checkbox, Input, Label, Select } from "@/components/ui";
import { Dialog, Sheet } from "@/components/ui/overlay";

type Role = { id: string; key: string | null; name: string; level: string; isSystem: boolean; rank: number; members: number; permissions: string[]; pushDefault: boolean };

const LEVEL_LABEL: Record<string, string> = { agency: "Agency roles (staff)", sub_account: "Client account roles" };

export function RolesManager({
  agencyId,
  roles,
  canEdit,
  platformOwner,
  superadmin,
  actorHolds,
}: {
  agencyId: string;
  roles: Role[];
  canEdit: boolean;
  platformOwner: boolean;
  superadmin: { key: string; enabled: boolean }[];
  actorHolds: string[] | null;
}) {
  const [editing, setEditing] = useState<Role | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, start] = useTransition();
  const router = useRouter();
  const enabled = new Set(superadmin.filter((k) => k.enabled).map((k) => k.key));
  const current = editing ? (roles.find((r) => r.id === editing.id) ?? editing) : null;
  const [granted, setGranted] = useState<Set<string>>(new Set());
  const [name, setName] = useState("");

  const openRole = (r: Role) => {
    setEditing(r);
    setGranted(new Set(r.permissions));
    setName(r.name);
  };

  return (
    <div className="space-y-6">
      {canEdit ? (
        <div className="flex justify-end">
          <Button onClick={() => setCreating(true)}>
            <Plus /> New role
          </Button>
        </div>
      ) : null}
      {(["agency", "sub_account"] as const).map((level) => (
        <Card key={level}>
          <div className="border-b border-line px-5 py-3">
            <p className="text-sm font-semibold text-ink">{LEVEL_LABEL[level]}</p>
          </div>
          <ul className="divide-y divide-line">
            {roles
              .filter((r) => r.level === level)
              .map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 font-medium text-ink">
                      {r.name} {r.isSystem ? <Badge>System</Badge> : <Badge tone="brand">Custom</Badge>}
                      {r.pushDefault ? <Badge tone="success">In every client account</Badge> : null}
                    </p>
                    <p className="text-xs text-muted">
                      {r.permissions.length} permissions · {r.members} {r.members === 1 ? "person" : "people"}
                    </p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => openRole(r)}>
                    {r.isSystem || !canEdit ? <Eye /> : <Pencil />} {r.isSystem || !canEdit ? "View" : "Edit"}
                  </Button>
                </li>
              ))}
          </ul>
        </Card>
      ))}

      <Card>
        <div className="border-b border-line px-5 py-3">
          <p className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Lock className="size-4 text-warning" /> Super-admin-only permissions
          </p>
          <p className="text-xs text-muted">
            {platformOwner ? "Switch these on for this agency; then its owners can give them to people or put them in custom roles." : "Only the platform owner can switch these on for your agency."}
          </p>
        </div>
        <ul className="divide-y divide-line">
          {superadmin.map((k) => {
            const def = PERMISSIONS.find((p) => p.key === k.key);
            return (
              <li key={k.key} className="flex items-center justify-between gap-3 px-5 py-2.5">
                <span className="text-sm text-ink">
                  {def?.label ?? k.key} <span className="font-mono text-xs text-muted">{k.key}</span>
                </span>
                {platformOwner ? (
                  <input
                    type="checkbox"
                    className="size-4 accent-brand"
                    aria-label={def?.label ?? k.key}
                    checked={k.enabled}
                    disabled={busy}
                    onChange={(e) =>
                      start(async () => {
                        const res = await setSuperadminKeyAction(agencyId, k.key, e.target.checked);
                        if (!res.ok) toast.error(res.error);
                        router.refresh();
                      })
                    }
                  />
                ) : (
                  <Badge tone={k.enabled ? "success" : "neutral"}>{k.enabled ? "On" : "Off"}</Badge>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

      <CreateRole open={creating} onOpenChange={setCreating} agencyId={agencyId} roles={roles} onCreated={(id) => router.refresh()} />

      <Sheet wide open={current !== null} onOpenChange={(o) => !o && setEditing(null)} title={current ? current.name : ""} description={current?.isSystem ? "System roles can't be changed. Clone one to make your own." : "Changes apply to everyone with this role straight away."}>
        {current ? (
          <div className="space-y-5">
            {!current.isSystem && canEdit ? (
              <div className="flex gap-2">
                <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="Role name" />
                <Button
                  variant="secondary"
                  disabled={busy || name.trim() === current.name}
                  onClick={() =>
                    start(async () => {
                      const res = await renameRoleAction(agencyId, current.id, name);
                      if (!res.ok) return void toast.error(res.error);
                      toast.success("Renamed.");
                      router.refresh();
                    })
                  }
                >
                  Rename
                </Button>
              </div>
            ) : null}
            <PermissionMatrix
              levels={current.level === "agency" ? ["agency", "sub_account"] : ["sub_account"]}
              enabledSuperadmin={enabled}
              actorHolds={actorHolds ? new Set(actorHolds) : null}
              disabled={current.isSystem || !canEdit || busy}
              mode={{
                kind: "role",
                granted,
                onToggle: (key, on) => {
                  const prev = new Set(granted);
                  const next = new Set(granted);
                  if (on) next.add(key);
                  else next.delete(key);
                  setGranted(next);
                  start(async () => {
                    const res = await setRolePermissionAction(agencyId, current.id, key, on);
                    if (!res.ok) {
                      setGranted(prev);
                      toast.error(res.error);
                    } else router.refresh();
                  });
                },
              }}
            />
            {!current.isSystem && canEdit && current.level === "sub_account" ? <PushToAccounts agencyId={agencyId} role={current} /> : null}
            {!current.isSystem && canEdit ? (
              <DeleteRole
                agencyId={agencyId}
                role={current}
                replacements={roles.filter((r) => r.id !== current.id && r.level === current.level)}
                onDeleted={() => {
                  setEditing(null);
                  router.refresh();
                }}
              />
            ) : null}
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}

function CreateRole({ open, onOpenChange, agencyId, roles, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; agencyId: string; roles: Role[]; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [from, setFrom] = useState(roles.find((r) => r.key === "sub_member")?.id ?? roles[0]?.id ?? "");
  const [busy, start] = useTransition();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New role" description="Start from an existing role, then switch permissions on or off.">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const res = await createRoleAction(agencyId, name, from);
            if (!res.ok) return void toast.error(res.error);
            toast.success("Role created. Open it to change its permissions.");
            onOpenChange(false);
            setName("");
            onCreated(res.data);
          });
        }}
      >
        <div>
          <Label htmlFor="role-name">Name</Label>
          <Input id="role-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="e.g. Front desk" />
        </div>
        <div>
          <Label htmlFor="role-from">Start from</Label>
          <Select id="role-from" value={from} onChange={(e) => setFrom(e.target.value)}>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({r.level === "agency" ? "agency" : "client account"})
              </option>
            ))}
          </Select>
        </div>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Copy />} Create role
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Copy a client role into every client account (and new ones from now on), so each account has its own version to adjust. */
function PushToAccounts({ agencyId, role }: { agencyId: string; role: Role }) {
  const [overwrite, setOverwrite] = useState(false);
  const [busy, start] = useTransition();
  const router = useRouter();
  const run = (on: boolean) =>
    start(async () => {
      const res = await setRoleDefaultAction(agencyId, role.id, on, overwrite);
      if (!res.ok) return void toast.error(res.error);
      toast.success(on ? `Pushed: ${res.data.created} new, ${res.data.updated} updated. New client accounts get it too.` : "New client accounts won't get this role. Copies already made stay.");
      router.refresh();
    });
  return (
    <div className="space-y-2 rounded-lg border border-line p-3">
      <p className="text-sm font-medium text-ink">Default in every client account</p>
      <p className="text-xs text-muted">
        Gives each client account its own copy of this role (new accounts too), which its admins can adjust. {role.pushDefault ? "It's a default now." : ""}
      </p>
      <Checkbox label="Also replace copies already in client accounts with this version" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(true)}>
          {busy ? <Loader2 className="animate-spin" /> : <Send />} Push to all client accounts
        </Button>
        {role.pushDefault ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(false)}>
            Stop adding to new accounts
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Delete a custom role; if people hold it, they move to the role picked here. */
function DeleteRole({ agencyId, role, replacements, onDeleted }: { agencyId: string; role: Role; replacements: Role[]; onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [replacement, setReplacement] = useState(replacements.find((r) => r.isSystem)?.id ?? replacements[0]?.id ?? "");
  const [busy, start] = useTransition();
  const people = `${role.members} ${role.members === 1 ? "person has" : "people have"}`;
  return (
    <>
      <Button variant="danger" size="sm" disabled={busy} onClick={() => setOpen(true)}>
        <Trash2 /> Delete role
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title={`Delete “${role.name}”?`} description={role.members ? `${people} this role. Pick the role they move to.` : "Nobody has this role. It can't be undone."}>
        <div className="space-y-4">
          {role.members ? (
            <div>
              <Label htmlFor="role-replace">Move them to</Label>
              <Select id="role-replace" value={replacement} onChange={(e) => setReplacement(e.target.value)}>
                {replacements.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={busy || (role.members > 0 && !replacement)}
              onClick={() =>
                start(async () => {
                  const res = await deleteRoleAction(agencyId, role.id, role.members ? replacement : null);
                  if (!res.ok) return void toast.error(res.error);
                  toast.success("Role deleted.");
                  setOpen(false);
                  onDeleted();
                })
              }
            >
              {busy ? <Loader2 className="animate-spin" /> : <Trash2 />} Delete role
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
