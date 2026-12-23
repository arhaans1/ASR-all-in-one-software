"use client";

import { DATA_SCOPES, type DataScope } from "@asr/core/permissions-catalog";
import { useState } from "react";
import { Checkbox, Label, Select } from "../ui";

export type InviteRole = { id: string; key: string | null; name: string; place: "system" | "agency" | "account"; dataScope: DataScope | null; permissions: string[] };

const PLACE_LABEL = { system: "Built in", agency: "Agency roles", account: "This account's roles" } as const;

/**
 * Role, records and module ticks for a client account invite. Picking a role fills the modules it opens and its
 * records setting; both can still be changed before sending.
 */
export function InviteRoleFields({ roles, modules, defaultRoleId }: { roles: InviteRole[]; modules: { key: string; label: string }[]; defaultRoleId: string }) {
  const fill = (roleId: string) => {
    const r = roles.find((x) => x.id === roleId);
    return {
      modules: new Set(modules.filter((m) => r?.permissions.includes(`${m.key}.view`)).map((m) => m.key)),
      scope: (r?.dataScope ?? "all") as DataScope,
    };
  };
  const [roleId, setRoleId] = useState(defaultRoleId);
  const [picked, setPicked] = useState(() => fill(defaultRoleId).modules);
  const [scope, setScope] = useState<DataScope>(() => fill(defaultRoleId).scope);
  const role = roles.find((r) => r.id === roleId);
  const isAdmin = role?.key === "sub_admin";

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="invite-role">Role</Label>
          <Select
            id="invite-role"
            name="roleId"
            value={roleId}
            onChange={(e) => {
              setRoleId(e.target.value);
              const f = fill(e.target.value);
              setPicked(f.modules);
              setScope(f.scope);
            }}
          >
            {(["system", "agency", "account"] as const).map((place) =>
              roles.some((r) => r.place === place) ? (
                <optgroup key={place} label={PLACE_LABEL[place]}>
                  {roles
                    .filter((r) => r.place === place)
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                </optgroup>
              ) : null,
            )}
          </Select>
        </div>
        <div>
          <Label htmlFor="invite-scope">Records they see</Label>
          <Select id="invite-scope" name="dataScope" value={scope} onChange={(e) => setScope(e.target.value as DataScope)}>
            {Object.entries(DATA_SCOPES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-sm font-medium text-ink">Can open</legend>
        <div className="grid gap-x-5 gap-y-2 rounded-lg border border-line bg-surface-muted/50 px-3 py-2.5 sm:grid-cols-2">
          {modules.map((m) => (
            <Checkbox
              key={m.key}
              name="modules"
              value={m.key}
              checked={picked.has(m.key)}
              onChange={(e) => {
                const next = new Set(picked);
                if (e.target.checked) next.add(m.key);
                else next.delete(m.key);
                setPicked(next);
              }}
              className="min-w-0"
              label={<span className="min-w-0">{m.label}</span>}
            />
          ))}
        </div>
        <p className="mt-1.5 text-xs text-muted">
          {isAdmin ? "Admins can also invite people and change settings. " : ""}Filled in from the role; untick a module to leave it out for this person, or tick one to add it.
        </p>
        <p className="mt-1 text-xs text-muted">
          Team Chat is included for everyone. Library opens with Onboarding, Project Studio, Pages, Conversations, Automations, Social planner or Meta Ads.
        </p>
      </fieldset>
    </>
  );
}
