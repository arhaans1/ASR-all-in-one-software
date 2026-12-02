"use client";

import { PERMISSIONS } from "@asr/core/permissions-catalog";
import { Copy, Eye, Loader2, Lock, Pencil, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createRoleAction, deleteRoleAction, renameRoleAction, setRolePermissionAction, setSuperadminKeyAction } from "@/app/permission-actions";
import { PermissionMatrix } from "@/components/permissions/permission-matrix";
import { Badge, Button, Card, Input, Label, Select } from "@/components/ui";
import { Dialog, Sheet } from "@/components/ui/overlay";

type Role = { id: string; key: string | null; name: string; level: string; isSystem: boolean; rank: number; members: number; permissions: string[] };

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
            {!current.isSystem && canEdit ? (
              <Button
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    const res = await deleteRoleAction(agencyId, current.id);
                    if (!res.ok) return void toast.error(res.error);
                    toast.success("Role deleted.");
                    setEditing(null);
                    router.refresh();
                  })
                }
              >
                <Trash2 /> Delete role
              </Button>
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
