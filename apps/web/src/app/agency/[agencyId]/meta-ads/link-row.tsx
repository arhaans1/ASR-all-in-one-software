"use client";

import type { AdAccountSummary } from "@asr/core";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Select } from "@/components/ui";
import { agencyAdAccountsAction, linkClientAdAccountAction } from "./actions";

/** Pick (or change) a client's ad account from the agency's accounts. */
export function LinkClientAccount({ agencyId, subAccountId, current }: { agencyId: string; subAccountId: string; current: string | null }) {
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
      const r = await linkClientAdAccountAction(agencyId, subAccountId, { id: acc.id, name: acc.name });
      if (!r.ok) return void toast.error(r.error);
      toast.success(`Linked ${acc.name}.`);
      setAccounts(null);
    });
  if (!accounts)
    return (
      <Button size="sm" variant="secondary" onClick={load} disabled={pending}>
        {current ? "Change" : "Link ad account"}
      </Button>
    );
  return (
    <Select aria-label="Ad account" defaultValue="" disabled={pending} onChange={(e) => pick(e.target.value)} className="h-8 max-w-64 text-xs">
      <option value="">Choose an ad account…</option>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}{a.business ? ` · ${a.business}` : ""}
        </option>
      ))}
    </Select>
  );
}
