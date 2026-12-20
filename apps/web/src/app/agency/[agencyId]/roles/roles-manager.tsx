"use client";

import { AGENCY_OWNER_LOCKED_KEYS, PERMISSIONS } from "@asr/core/permissions-catalog";
import { Copy, Eye, Loader2, Lock, Pencil, Plus, RotateCcw, Send, Sparkles, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { createRoleAction, deleteRoleAction, renameRoleAction, resetSystemRoleAction, saveSystemRoleAction, setRoleDefaultAction, setRolePermissionAction, setSuperadminKeyAction } from "@/app/permission-actions";
import { PermissionMatrix } from "@/components/permissions/permission-matrix";
import { Badge, Button, Card, Checkbox, Input, Label, Select } from "@/components/ui";
import { Dialog, Sheet } from "@/components/ui/overlay";

type Role = {
  id: string;
  key: string | null;
  name: string;
  level: string;
  isSystem: boolean;
  rank: number;
  members: number;
  permissions: string[];
  pushDefault: boolean;
  /** A system role this agency changed; Reset to default goes back to the built-in version. */
  edited: boolean;
  /** Built-in keys added by an update since the agency's edit, not in its version yet. */
  newDefaults: string[];
};

const KEY_LABEL = new Map(PERMISSIONS.map((p) => [p.key, p.label]));

const LEVEL_LABEL: Record<string, string> = { agency: "Agency roles (staff)", sub_account: "Client account roles" };

export function RolesManager({
  agencyId,
  roles,
  canEdit,
  editableSystem,
  platformOwner,
  superadmin,
  actorHolds,
}: {
  agencyId: string;
  roles: Role[];
  canEdit: boolean;
  /** System roles this person can change for the agency (team.manage, at or below their own rank). */
  editableSystem: string[];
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
  // The latest ticks, for an Undo pressed after other changes.
  const grantedNow = useRef(granted);
  grantedNow.current = granted;
  const [name, setName] = useState("");

  const editableIds = new Set(editableSystem);
  const canChange = (r: Role) => (r.isSystem ? editableIds.has(r.id) : canEdit);
  const keep = current?.key === "agency_owner" ? new Set<string>(AGENCY_OWNER_LOCKED_KEYS) : undefined;

  /** A system role saves its whole key set (the agency's own version); a custom role one key at a time. */
  /** The last tick saved, shown at the top of the open role with its Undo (a toast's button sits under the sheet). */
  const [lastChange, setLastChange] = useState<{ text: string; undo?: () => void } | null>(null);
  /** `inline`: a tick, announced in the sheet (lastChange); anything else gets a toast. */
  const saveSystem = (role: Role, next: Set<string>, prev: Set<string>, dismissNew = false, done?: string, undo?: () => void, inline = false) => {
    setGranted(next);
    start(async () => {
      const res = await saveSystemRoleAction(agencyId, role.id, [...next], dismissNew);
      if (!res.ok) {
        setGranted(prev);
        toast.error(res.error);
      } else {
        if (done && inline) setLastChange({ text: done, undo });
        else if (done) toast.success(done);
        router.refresh();
      }
    });
  };
  /**
   * One permission on or off: saved at once for everyone with the role, with a line at the top of the role that says
   * so and can undo it (QA 20 Dec: ticks used to save silently).
   */
  const toggleKey = (role: Role, key: string, on: boolean, from: Set<string>, undoable = true) => {
    const prev = new Set(from);
    const next = new Set(from);
    if (on) next.add(key);
    else next.delete(key);
    const done = undoable ? "Saved for everyone with this role." : "Undone.";
    const undo = undoable ? () => toggleKey(role, key, !on, grantedNow.current, false) : undefined;
    if (role.isSystem) return saveSystem(role, next, prev, false, done, undo, true);
    setGranted(next);
    start(async () => {
      const res = await setRolePermissionAction(agencyId, role.id, key, on);
      if (!res.ok) {
        setGranted(prev);
        toast.error(res.error);
      } else {
        setLastChange({ text: done, undo });
        router.refresh();
      }
    });
  };

  const openRole = (r: Role) => {
    setLastChange(null);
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
                      {r.edited ? <Badge tone="warning">Edited</Badge> : null}
                      {r.newDefaults.length ? <Badge tone="brand">{r.newDefaults.length} new</Badge> : null}
                      {r.pushDefault ? <Badge tone="success">In every client account</Badge> : null}
                    </p>
                    <p className="text-xs text-muted">
                      {r.permissions.length} {r.permissions.length === 1 ? "permission" : "permissions"} · {r.members} {r.members === 1 ? "person" : "people"}
                    </p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => openRole(r)} aria-label={`${canChange(r) ? "Edit" : "View"} ${r.name}`}>
                    {canChange(r) ? <Pencil /> : <Eye />} {canChange(r) ? "Edit" : "View"}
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

      <Sheet wide open={current !== null} onOpenChange={(o) => !o && setEditing(null)} title={current ? current.name : ""} description={
          current?.isSystem
            ? canChange(current)
              ? "A built-in role. Your changes apply to everyone with it in your agency straight away; Reset to default brings back the built-in permissions."
              : "A built-in role. Only someone who can manage roles (at this level or above) can change it for your agency."
            : "Changes apply to everyone with this role straight away."
        }
      >
        {current ? (
          <div className="space-y-5">
            {lastChange ? (
              <p role="status" className="flex items-center justify-between gap-3 rounded-md bg-success/10 px-3 py-2 text-sm text-ink" data-testid="role-last-change">
                {lastChange.text}
                {lastChange.undo ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={lastChange.undo}>
                    Undo
                  </Button>
                ) : null}
              </p>
            ) : null}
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
            {current.isSystem && canChange(current) ? (
              <SystemRoleBar
                role={current}
                busy={busy}
                onAddNew={() => saveSystem(current, new Set([...granted, ...current.newDefaults]), new Set(granted), false, "Added the new permissions.")}
                onKeepOff={() => saveSystem(current, new Set(granted), new Set(granted), true, "Kept them off.")}
                onReset={() =>
                  start(async () => {
                    const res = await resetSystemRoleAction(agencyId, current.id);
                    if (!res.ok) return void toast.error(res.error);
                    toast.success("Back to the built-in permissions.");
                    setEditing(null);
                    router.refresh();
                  })
                }
              />
            ) : null}
            <PermissionMatrix
              levels={current.level === "agency" ? ["agency", "sub_account"] : ["sub_account"]}
              enabledSuperadmin={enabled}
              actorHolds={actorHolds ? new Set(actorHolds) : null}
              disabled={!canChange(current) || busy}
              mode={{
                kind: "role",
                granted,
                keep,
                fresh: current.newDefaults.length ? new Set(current.newDefaults) : undefined,
                onToggle: (key, on) => toggleKey(current, key, on, granted),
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

/** An editable system role: "Edited" and Reset to default, and the built-in permissions an update added since the edit. */
function SystemRoleBar({ role, busy, onAddNew, onKeepOff, onReset }: { role: Role; busy: boolean; onAddNew: () => void; onKeepOff: () => void; onReset: () => void }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="space-y-3">
      {role.newDefaults.length ? (
        <div className="rounded-lg border border-brand/30 bg-brand-soft p-3" data-testid="role-new-defaults">
          <p className="flex items-center gap-2 text-sm font-medium text-ink">
            <Sparkles className="size-4 text-brand" /> New in an update: the built-in {role.name} role now also has
          </p>
          <ul className="mt-1.5 list-disc pl-6 text-sm text-ink">
            {role.newDefaults.map((k) => (
              <li key={k}>{KEY_LABEL.get(k) ?? k}</li>
            ))}
          </ul>
          <p className="mt-1.5 text-xs text-muted">You changed this role, so these weren't added to your version. They're marked “New” below.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={onAddNew}>
              Add them
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onKeepOff}>
              Keep them off
            </Button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-3">
        <p className="text-sm text-ink">
          {role.edited ? (
            <>
              <Badge tone="warning">Edited</Badge> <span className="text-muted">Your agency's version of this built-in role.</span>
            </>
          ) : (
            <span className="text-muted">Using the built-in permissions. Updates to them reach this role automatically.</span>
          )}
        </p>
        {role.edited ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirm(true)}>
            <RotateCcw /> Reset to default
          </Button>
        ) : null}
      </div>
      <Dialog open={confirm} onOpenChange={setConfirm} title={`Reset “${role.name}” to default?`} description={`Everyone with this role in your agency gets the built-in permissions back${role.members ? ` (${role.members} ${role.members === 1 ? "person" : "people"})` : ""}. Your changes to it are dropped.`}>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirm(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setConfirm(false);
              onReset();
            }}
          >
            <RotateCcw /> Reset to default
          </Button>
        </div>
      </Dialog>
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
