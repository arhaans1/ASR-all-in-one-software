"use client";

import type { AdAccountSummary } from "@asr/core";
import { Plus, X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Select } from "@/components/ui";
import { agencyAdAccountsAction, linkClientAdAccountAction, unlinkClientAdAccountAction } from "./actions";

/** Adds one of the agency's ad accounts to a client account (it can have several). */
export function LinkClientAccount({ agencyId, subAccountId, linked }: { agencyId: string; subAccountId: string; linked: string[] }) {
  const [accounts, setAccounts] = useState<AdAccountSummary[] | null>(null);
  const [pending, start] = useTransition();
  const load = () =>
    start(async () => {
      const r = await agencyAdAccountsAction(agencyId);
      if (!r.ok) return void toast.error(r.error);
      setAccounts(r.data);
    });
  const pick = (id: string) =>
    start(async () => {
      const acc = accounts?.find((a) => a.id === id);
      if (!acc) return;
      const r = await linkClientAdAccountAction(agencyId, subAccountId, { id: acc.id });
      if (!r.ok) return void toast.error(r.error);
      toast.success(`Linked ${acc.name}.`);
      setAccounts(null);
    });
  if (!accounts)
    return (
      <Button size="sm" variant="secondary" onClick={load} disabled={pending}>
        <Plus /> {linked.length ? "Add ad account" : "Link ad account"}
      </Button>
    );
  const open = accounts.filter((a) => !linked.includes(a.id));
  return (
    <span className="inline-flex items-center gap-1">
      <Select aria-label="Ad account to add" defaultValue="" disabled={pending || !open.length} onChange={(e) => pick(e.target.value)} className="h-8 max-w-64 text-xs">
        <option value="">{open.length ? "Choose an ad account to add…" : "All the agency's ad accounts are linked"}</option>
        {open.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}{a.business ? ` · ${a.business}` : ""}
          </option>
        ))}
      </Select>
      <Button size="sm" variant="ghost" onClick={() => setAccounts(null)} aria-label="Cancel">
        <X />
      </Button>
    </span>
  );
}

/** Unlinks one ad account from a client account. */
export function UnlinkClientAccount({ agencyId, subAccountId, accountRowId, name }: { agencyId: string; subAccountId: string; accountRowId: string; name: string }) {
  const [pending, start] = useTransition();
  const unlink = () =>
    start(async () => {
      if (!window.confirm(`Unlink ${name}? Its numbers leave this client's dashboard; campaigns made in it stay listed.`)) return;
      const r = await unlinkClientAdAccountAction(agencyId, subAccountId, accountRowId);
      if (!r.ok) return void toast.error(r.error);
      toast.success(`Unlinked ${name}.`);
    });
  return (
    <Button size="sm" variant="ghost" className="text-danger" onClick={unlink} disabled={pending}>
      Unlink
    </Button>
  );
}
