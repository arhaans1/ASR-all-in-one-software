"use client";

import { Building2, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setStaffAccessAction } from "@/app/permission-actions";
import { Button, Label, Select } from "../ui";
import { Sheet } from "../ui/overlay";

type Option = { id: string; name: string };

/**
 * Where an agency team member works: every client account with one agency role, or only the
 * accounts they're assigned to (each with its own role, e.g. Manager or Staff).
 */
export function StaffAccess({
  agencyId,
  person,
  roles,
  subAccounts,
}: {
  agencyId: string;
  person: { userId: string; name: string; agencyWide: { roleId: string; roleName: string } | null; assigned: { subAccountId: string; roleId: string }[] };
  roles: Option[];
  subAccounts: Option[];
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"all" | "assigned">(person.agencyWide ? "all" : "assigned");
  const [wideRole, setWideRole] = useState(person.agencyWide?.roleId ?? roles.find((r) => r.name === "Agency admin")?.id ?? roles[0]?.id ?? "");
  const [assigned, setAssigned] = useState<Record<string, string>>(() => Object.fromEntries(person.assigned.map((a) => [a.subAccountId, a.roleId])));
  const [busy, start] = useTransition();
  const router = useRouter();
  const staffRole = roles.find((r) => r.name === "Agency staff")?.id ?? roles[roles.length - 1]?.id ?? "";

  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Building2 /> Client accounts
      </Button>
      <Sheet open={open} onOpenChange={setOpen} title={`Where ${person.name} works`} description="All client accounts with one role, or only the accounts you assign.">
        <div className="space-y-5">
          <div className="space-y-2">
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="radio" name="mode" className="mt-1 accent-brand" checked={mode === "all"} onChange={() => setMode("all")} />
              <span>
                <span className="font-medium">Every client account</span>
                <span className="block text-xs text-muted">Including accounts created later.</span>
              </span>
            </label>
            {mode === "all" ? (
              <div className="pl-6">
                <Label htmlFor="sa-role">Agency role</Label>
                <Select id="sa-role" value={wideRole} onChange={(e) => setWideRole(e.target.value)}>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </Select>
              </div>
            ) : null}
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="radio" name="mode" className="mt-1 accent-brand" checked={mode === "assigned"} onChange={() => setMode("assigned")} />
              <span>
                <span className="font-medium">Only the accounts I choose</span>
                <span className="block text-xs text-muted">They can&apos;t see the agency&apos;s other accounts or settings.</span>
              </span>
            </label>
          </div>
          {mode === "assigned" ? (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {subAccounts.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="truncate text-sm text-ink">{s.name}</span>
                  <Select
                    aria-label={`Role in ${s.name}`}
                    className="w-44"
                    value={assigned[s.id] ?? ""}
                    onChange={(e) => setAssigned((a) => ({ ...a, [s.id]: e.target.value }))}
                  >
                    <option value="">No access</option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </Select>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex justify-end">
            <Button
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const res = await setStaffAccessAction(agencyId, person.userId, {
                    agencyWideRoleId: mode === "all" ? wideRole : null,
                    assigned: subAccounts.map((s) => ({ subAccountId: s.id, roleId: mode === "assigned" ? assigned[s.id] || null : null })),
                  });
                  if (!res.ok) return void toast.error(res.error);
                  toast.success("Access saved.");
                  setOpen(false);
                  router.refresh();
                })
              }
            >
              {busy ? <Loader2 className="animate-spin" /> : null} Save
            </Button>
          </div>
          {mode === "assigned" && staffRole ? <p className="text-xs text-muted">Tip: Agency staff get module access only; Agency manager can also manage the account and its team.</p> : null}
        </div>
      </Sheet>
    </>
  );
}
