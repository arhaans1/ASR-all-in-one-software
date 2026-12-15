"use client";

import { DATA_SCOPES, type DataScope } from "@asr/core/permissions-catalog";
import { Copy, Eye, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createSubAccountRoleAction, deleteSubAccountRoleAction, saveSubAccountRoleAction } from "@/app/permission-actions";
import { Badge, Button, Card, Input, Label, Select } from "../ui";
import { Dialog, Sheet } from "../ui/overlay";
import { PermissionMatrix } from "./permission-matrix";

export type AccountRoleRow = {
  id: string;
  key: string | null;
  name: string;
  place: "system" | "agency" | "account";
  rank: number;
  dataScope: DataScope | null;
  members: number;
  permissions: string[];
  pushedFrom: string | null;
  /** A built-in role this agency edited: the account sees the agency's version. */
  edited: boolean;
};

const SECTIONS = [
  { place: "account", title: "This account's roles", empty: "No roles yet. Create one from a built-in role, e.g. Sales closer or Media buyer." },
  { place: "agency", title: "From your agency", empty: "" },
  { place: "system", title: "Built in", empty: "" },
] as const;

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/**
 * A client account's roles (Team → Roles): its own custom roles, which admins create, edit and delete, plus the
 * agency's and the built-in ones to view or clone. Saving a role applies to everyone who holds it; deleting one in
 * use moves those people to a replacement.
 */
export function AccountRoles({
  subAccountId,
  roles,
  enabledSuperadmin,
  actorHolds,
  myRank,
}: {
  subAccountId: string;
  roles: AccountRoleRow[];
  enabledSuperadmin: string[];
  /** Keys the editor holds here (null: the platform owner, no limit). */
  actorHolds: string[] | null;
  /** The editor's own rank here: roles above it can be viewed, not changed. */
  myRank: number;
}) {
  const [creating, setCreating] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = roles.find((r) => r.id === openId) ?? null;
  const usable = roles.filter((r) => r.rank <= myRank);

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <Button onClick={() => setCreating(usable.find((r) => r.key === "sub_member")?.id ?? usable[0]?.id ?? "")} disabled={usable.length === 0}>
          <Plus /> New role
        </Button>
      </div>
      {SECTIONS.map((sec) => {
        const list = roles.filter((r) => r.place === sec.place);
        if (list.length === 0 && !sec.empty) return null;
        return (
          <Card key={sec.place}>
            <div className="border-b border-line px-5 py-3">
              <p className="text-sm font-semibold text-ink">{sec.title}</p>
            </div>
            {list.length === 0 ? (
              <p className="px-5 py-4 text-sm text-muted">{sec.empty}</p>
            ) : (
              <ul className="divide-y divide-line">
                {list.map((r) => {
                  const editable = r.place === "account" && r.rank <= myRank;
                  return (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 font-medium text-ink">
                          {r.name}
                          {r.pushedFrom ? <Badge>From agency</Badge> : null}
                          {r.place === "system" && r.edited ? <Badge tone="warning">Edited by your agency</Badge> : null}
                          {r.dataScope && r.dataScope !== "all" ? <Badge>{r.dataScope === "assigned" ? "Assigned records" : "Team records"}</Badge> : null}
                        </p>
                        <p className="text-xs text-muted">
                          {r.permissions.length} {r.permissions.length === 1 ? "permission" : "permissions"} · {people(r.members)} here
                        </p>
                      </div>
                      <div className="flex gap-2">
                        {r.rank <= myRank ? (
                          <Button size="sm" variant="ghost" onClick={() => setCreating(r.id)}>
                            <Copy /> Clone
                          </Button>
                        ) : null}
                        <Button size="sm" variant="secondary" onClick={() => setOpenId(r.id)}>
                          {editable ? <Pencil /> : <Eye />} {editable ? "Edit" : "View"}
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        );
      })}

      <CreateRoleDialog subAccountId={subAccountId} roles={usable} from={creating} onClose={() => setCreating(null)} onCreated={(id) => setOpenId(id)} />
      {open ? (
        <RoleSheet
          key={open.id}
          subAccountId={subAccountId}
          role={open}
          editable={open.place === "account" && open.rank <= myRank}
          replacements={usable.filter((r) => r.id !== open.id)}
          enabledSuperadmin={enabledSuperadmin}
          actorHolds={actorHolds}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </div>
  );
}

function CreateRoleDialog({ subAccountId, roles, from, onClose, onCreated }: { subAccountId: string; roles: AccountRoleRow[]; from: string | null; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [source, setSource] = useState<string>("");
  const [scope, setScope] = useState<DataScope | "">("");
  const [busy, start] = useTransition();
  const router = useRouter();
  const cloneFrom = source || from || "";
  return (
    <Dialog
      open={from !== null}
      onOpenChange={(o) => {
        if (!o) {
          onClose();
          setSource("");
        }
      }}
      title="New role"
      description="Start from a role, then choose its modules and permissions. A new role never gets permissions you don't have yourself."
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const res = await createSubAccountRoleAction(subAccountId, { name, cloneFrom, dataScope: scope || null });
            if (!res.ok) return void toast.error(res.error);
            toast.success("Role created. Choose its permissions.");
            setName("");
            setSource("");
            onClose();
            router.refresh();
            onCreated(res.data);
          });
        }}
      >
        <div>
          <Label htmlFor="acr-name">Name</Label>
          <Input id="acr-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="e.g. Sales closer" autoFocus />
        </div>
        <div>
          <Label htmlFor="acr-from">Start from</Label>
          <Select id="acr-from" value={cloneFrom} onChange={(e) => setSource(e.target.value)}>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.place === "system" ? "" : r.place === "agency" ? " (agency)" : " (this account)"}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="acr-scope">Records they see</Label>
          <Select id="acr-scope" value={scope} onChange={(e) => setScope(e.target.value as DataScope | "")}>
            <option value="">Same as the role it starts from</option>
            {Object.entries(DATA_SCOPES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy || !cloneFrom}>
            {busy ? <Loader2 className="animate-spin" /> : <Copy />} Create role
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RoleSheet({
  subAccountId,
  role,
  editable,
  replacements,
  enabledSuperadmin,
  actorHolds,
  onClose,
}: {
  subAccountId: string;
  role: AccountRoleRow;
  editable: boolean;
  replacements: AccountRoleRow[];
  enabledSuperadmin: string[];
  actorHolds: string[] | null;
  onClose: () => void;
}) {
  const [name, setName] = useState(role.name);
  const [scope, setScope] = useState<DataScope | "">(role.dataScope ?? "");
  const [granted, setGranted] = useState(() => new Set(role.permissions));
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [replacement, setReplacement] = useState(replacements.find((r) => r.key === "sub_member")?.id ?? replacements[0]?.id ?? "");
  const [busy, start] = useTransition();
  const router = useRouter();
  const dirty = name.trim() !== role.name || (scope || null) !== role.dataScope || granted.size !== role.permissions.length || role.permissions.some((k) => !granted.has(k));

  const save = () =>
    start(async () => {
      const res = await saveSubAccountRoleAction(subAccountId, role.id, { name, dataScope: scope || null, permissions: [...granted] });
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.data ? `Saved. ${people(res.data)} now have the new access.` : "Saved.");
      setConfirming(false);
      router.refresh();
    });
  const remove = () =>
    start(async () => {
      const res = await deleteSubAccountRoleAction(subAccountId, role.id, role.members ? replacement : null);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Role deleted.");
      onClose();
      router.refresh();
    });

  return (
    <Sheet
      wide
      open
      onOpenChange={(o) => !o && onClose()}
      title={role.name}
      description={
        editable
          ? `Changes apply to everyone with this role (${people(role.members)} here) when you save.`
          : role.place === "system"
            ? role.edited
              ? "Edited by your agency: this is its version of the built-in role. It can't be changed here; clone it to make your own."
              : "Built-in roles can't be changed. Clone one to make your own."
            : role.place === "agency"
              ? "Your agency manages this role. Clone it to make your own version."
              : "This role ranks above yours, so you can view it but not change it."
      }
    >
      <div className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="ars-name">Name</Label>
            <Input id="ars-name" value={name} onChange={(e) => setName(e.target.value)} disabled={!editable || busy} maxLength={60} />
          </div>
          <div>
            <Label htmlFor="ars-scope">Records they see</Label>
            <Select id="ars-scope" value={scope} onChange={(e) => setScope(e.target.value as DataScope | "")} disabled={!editable || busy}>
              <option value="">Set per person</option>
              {Object.entries(DATA_SCOPES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <PermissionMatrix
          levels={["sub_account"]}
          enabledSuperadmin={new Set(enabledSuperadmin)}
          actorHolds={actorHolds ? new Set(actorHolds) : null}
          disabled={!editable || busy}
          mode={{
            kind: "role",
            granted,
            onToggle: (key, on) => {
              const next = new Set(granted);
              if (on) next.add(key);
              else next.delete(key);
              setGranted(next);
            },
          }}
        />
        {editable ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button variant="danger" size="sm" disabled={busy} onClick={() => setDeleting(true)}>
              <Trash2 /> Delete role
            </Button>
            <Button disabled={!dirty || busy || !name.trim()} onClick={() => (role.members ? setConfirming(true) : save())}>
              {busy ? <Loader2 className="animate-spin" /> : null} Save role
            </Button>
          </div>
        ) : null}
      </div>

      <Dialog open={confirming} onOpenChange={setConfirming} title={`Update ${people(role.members)}?`} description={`Everyone with “${role.name}” gets these permissions${scope ? " and records setting" : ""} straight away. Exceptions set for single people stay.`}>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : null} Update {people(role.members)}
          </Button>
        </div>
      </Dialog>

      <Dialog open={deleting} onOpenChange={setDeleting} title={`Delete “${role.name}”?`} description={role.members ? `${people(role.members)} here ${role.members === 1 ? "has" : "have"} this role. Pick the role they move to.` : "Nobody has this role. It can't be undone."}>
        <div className="space-y-4">
          {role.members ? (
            <div>
              <Label htmlFor="ars-replace">Move them to</Label>
              <Select id="ars-replace" value={replacement} onChange={(e) => setReplacement(e.target.value)}>
                {replacements.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDeleting(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={remove} disabled={busy || (role.members > 0 && !replacement)}>
              {busy ? <Loader2 className="animate-spin" /> : <Trash2 />} Delete role
            </Button>
          </div>
        </div>
      </Dialog>
    </Sheet>
  );
}
