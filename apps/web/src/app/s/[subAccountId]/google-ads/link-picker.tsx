"use client";

import type { LinkableGoogleAdsAccount } from "@asr/core";
import { Plus, X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Select } from "@/components/ui";
import { linkableGoogleAdsAction, linkGoogleAdsAction } from "./actions";

const fmt = (id: string) => `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}`;

/** "Link a Google Ads account": loads what this person's connections can see, then links the one picked. */
export function GoogleAdsLinkPicker({ subAccountId, linked }: { subAccountId: string; linked: string[] }) {
  const [accounts, setAccounts] = useState<LinkableGoogleAdsAccount[] | null>(null);
  const [pending, start] = useTransition();
  const load = () =>
    start(async () => {
      const r = await linkableGoogleAdsAction(subAccountId);
      if (!r.ok) return void toast.error(r.error);
      for (const e of r.data.errors) toast.error(e);
      setAccounts(r.data.accounts);
    });
  const pick = (customerId: string) =>
    start(async () => {
      const acc = accounts?.find((a) => a.customerId === customerId);
      if (!acc) return;
      const r = await linkGoogleAdsAction(subAccountId, { customerId: acc.customerId, source: acc.source });
      if (!r.ok) return void toast.error(r.error);
      toast.success(`Linked ${acc.name}. Its numbers load in a minute or two.`);
      setAccounts(null);
    });
  if (!accounts)
    return (
      <Button size="sm" variant="secondary" onClick={load} disabled={pending}>
        <Plus /> {linked.length ? "Add Google Ads account" : "Link Google Ads account"}
      </Button>
    );
  const open = accounts.filter((a) => !linked.includes(a.customerId));
  return (
    <span className="inline-flex items-center gap-1">
      <Select aria-label="Google Ads account to link" defaultValue="" disabled={pending || !open.length} onChange={(e) => pick(e.target.value)} className="h-8 max-w-80 text-xs">
        <option value="">{open.length ? "Choose an account…" : accounts.length ? "Every account it can see is linked" : "No accounts found"}</option>
        {open.map((a) => (
          <option key={a.customerId} value={a.customerId}>
            {a.name} · {fmt(a.customerId)}
            {a.currency ? ` · ${a.currency}` : ""}
            {a.source === "agency" ? " · agency MCC" : ""}
          </option>
        ))}
      </Select>
      <Button size="sm" variant="ghost" onClick={() => setAccounts(null)} aria-label="Cancel">
        <X />
      </Button>
    </span>
  );
}
