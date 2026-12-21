"use client";

import { PERMISSIONS, SUB_ACCOUNT_MODULES, type PermissionDef } from "@asr/core/permissions-catalog";
import { ChevronDown, Lock, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { cn } from "../ui/cn";

const AGENCY_GROUPS: Record<string, string> = {
  sub_accounts: "Client accounts",
  team: "Agency team",
  snapshots: "Templates",
  saas_plans: "Client plans",
  white_label: "White-label",
  billing: "Billing",
  ai_settings: "AI settings",
  ai_skills: "AI skills",
  api: "MCP and API",
  tenant: "Agency data",
  onboarding: "Client onboarding",
  agency_meta: "Meta Ads",
  agency_google_ads: "Google Ads",
};

export type MatrixMode =
  /**
   * A role: each key on or off. `keep`: keys that can't be switched off (the Agency owner role's); `fresh`: keys added
   * to a built-in role by an update that this agency's version doesn't have yet (marked "New").
   */
  | { kind: "role"; granted: Set<string>; onToggle: (key: string, on: boolean) => void; keep?: Set<string>; fresh?: Set<string> }
  /** A person: the role's default, plus allow / deny overrides. */
  | { kind: "member"; roleGrants: Set<string>; overrides: Map<string, "allow" | "deny">; onOverride: (key: string, effect: "allow" | "deny" | null) => void };

/**
 * Permissions grouped by module: the module's on/off toggle ("<module>.view") and its granular
 * keys. Super-admin-only keys are locked unless the platform owner switched them on for the
 * agency; keys the editor doesn't hold themselves are disabled (you can only give what you have).
 */
export function PermissionMatrix({
  mode,
  levels,
  enabledSuperadmin,
  actorHolds,
  disabled,
}: {
  mode: MatrixMode;
  levels: ("agency" | "sub_account")[];
  enabledSuperadmin: Set<string>;
  /** Keys the person editing holds (null: don't restrict, e.g. the platform owner). */
  actorHolds: Set<string> | null;
  disabled?: boolean;
}) {
  const groups: { id: string; label: string; keys: PermissionDef[] }[] = [];
  if (levels.includes("sub_account")) {
    for (const [module, label] of Object.entries(SUB_ACCOUNT_MODULES)) groups.push({ id: module, label, keys: PERMISSIONS.filter((p) => p.level === "sub_account" && p.module === module) });
  }
  if (levels.includes("agency")) {
    // The agency menu's sections someone sees (docs/HIERARCHY.md "Agency sections"), Client delivery among them.
    const sections = PERMISSIONS.filter((p) => p.level === "agency" && p.module === "agency_sections");
    const delivery = PERMISSIONS.filter((p) => p.key === "client_delivery.manage");
    const at = sections.findIndex((p) => p.key === "agency_sections.templates") + 1;
    groups.push({ id: "agency:sections", label: "Agency sections", keys: [...sections.slice(0, at), ...delivery, ...sections.slice(at)] });
    for (const [module, label] of Object.entries(AGENCY_GROUPS)) groups.push({ id: `agency:${module}`, label: `Agency: ${label}`, keys: PERMISSIONS.filter((p) => p.level === "agency" && p.module === module) });
  }
  return (
    <div className="divide-y divide-line rounded-lg border border-line">
      {groups.map((g) => (
        <ModuleGroup key={g.id} label={g.label} keys={g.keys} mode={mode} enabledSuperadmin={enabledSuperadmin} actorHolds={actorHolds} disabled={disabled} />
      ))}
    </div>
  );
}

function effective(mode: MatrixMode, key: string) {
  if (mode.kind === "role") return mode.granted.has(key);
  const o = mode.overrides.get(key);
  return o ? o === "allow" : mode.roleGrants.has(key);
}

function ModuleGroup({ label, keys, mode, enabledSuperadmin, actorHolds, disabled }: { label: string; keys: PermissionDef[]; mode: MatrixMode; enabledSuperadmin: Set<string>; actorHolds: Set<string> | null; disabled?: boolean }) {
  const view = keys.find((k) => k.key.endsWith(".view"));
  const freshHere = mode.kind === "role" && mode.fresh ? keys.filter((k) => mode.fresh!.has(k.key)).length : 0;
  const [open, setOpen] = useState(freshHere > 0);
  const moduleOn = view ? effective(mode, view.key) : true;
  const onCount = keys.filter((k) => effective(mode, k.key)).length;
  return (
    <div>
      <div className="flex items-center gap-3 px-3 py-2.5">
        <button type="button" onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={open}>
          <ChevronDown className={cn("size-4 shrink-0 text-subtle transition", open ? "" : "-rotate-90")} />
          <span className="truncate text-sm font-medium text-ink">{label}</span>
          <span className="shrink-0 text-xs text-muted">
            {onCount}/{keys.length}
          </span>
          {freshHere ? <NewTag /> : null}
        </button>
        {view ? <KeyControl def={view} mode={mode} enabledSuperadmin={enabledSuperadmin} actorHolds={actorHolds} disabled={disabled} compact /> : null}
      </div>
      {open ? (
        <ul className="space-y-1.5 border-t border-line bg-surface-muted/40 px-3 py-2.5 pl-9">
          {keys
            .filter((k) => k !== view)
            .map((k) => (
              <li key={k.key} className={cn("flex items-center justify-between gap-3", view && !moduleOn && "opacity-50")}>
                <span className="flex min-w-0 items-center gap-1.5 text-sm text-ink">
                  <span className="truncate">{k.label}</span>
                  {mode.kind === "role" && mode.fresh?.has(k.key) ? <NewTag /> : null}
                  {k.superadminOnly ? <Lock className="size-3.5 shrink-0 text-warning" aria-label="Super-admin-only" /> : k.sensitive ? <ShieldAlert className="size-3.5 shrink-0 text-subtle" aria-label="Sensitive" /> : null}
                </span>
                <KeyControl def={k} mode={mode} enabledSuperadmin={enabledSuperadmin} actorHolds={actorHolds} disabled={disabled} />
              </li>
            ))}
        </ul>
      ) : null}
    </div>
  );
}

function KeyControl({ def, mode, enabledSuperadmin, actorHolds, disabled, compact }: { def: PermissionDef; mode: MatrixMode; enabledSuperadmin: Set<string>; actorHolds: Set<string> | null; disabled?: boolean; compact?: boolean }) {
  const locked = def.superadminOnly && !enabledSuperadmin.has(def.key);
  const cantGive = actorHolds !== null && !actorHolds.has(def.key);
  if (mode.kind === "role") {
    const on = mode.granted.has(def.key);
    const kept = on && Boolean(mode.keep?.has(def.key));
    const title = kept
      ? "The Agency owner role always keeps this, so someone can manage roles and the team"
      : locked
        ? "Only the platform owner can switch this on for your agency"
        : cantGive
          ? "You can only give permissions you have"
          : undefined;
    return (
      <input
        type="checkbox"
        className="size-4 accent-brand"
        aria-label={def.label}
        title={title}
        checked={on}
        disabled={disabled || kept || ((locked || cantGive) && !on)}
        onChange={(e) => mode.onToggle(def.key, e.target.checked)}
      />
    );
  }
  const title = locked ? "Only the platform owner can switch this on for your agency" : cantGive ? "You can only give permissions you have" : undefined;
  const o = mode.overrides.get(def.key) ?? null;
  const roleOn = mode.roleGrants.has(def.key);
  const options: { v: "allow" | "deny" | null; label: string }[] = [
    { v: null, label: compact ? (roleOn ? "Role: on" : "Role: off") : roleOn ? "Role (on)" : "Role (off)" },
    { v: "allow", label: "Allow" },
    { v: "deny", label: "Deny" },
  ];
  return (
    <div role="radiogroup" aria-label={def.label} className="inline-flex shrink-0 overflow-hidden rounded-md border border-line text-xs" title={title}>
      {options.map((opt) => {
        const active = o === opt.v;
        const blocked = disabled || (opt.v === "allow" && (locked || cantGive));
        return (
          <button
            key={String(opt.v)}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={blocked && !active}
            onClick={() => mode.onOverride(def.key, opt.v)}
            className={cn(
              "px-2 py-1 transition",
              active ? (opt.v === "deny" ? "bg-danger/15 font-medium text-danger" : opt.v === "allow" ? "bg-success/15 font-medium text-success" : "bg-surface-muted font-medium text-ink") : "text-muted hover:text-ink",
              blocked && !active && "cursor-not-allowed opacity-40",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** Marks a key added to a built-in role by an update that this agency's edited version doesn't have yet. */
function NewTag() {
  return <span className="shrink-0 rounded bg-brand-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand">New</span>;
}
