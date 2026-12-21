"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { Select } from "@/components/ui";
import { assignGoogleAdsAction } from "./actions";

/** "Assign to…": links one of the MCC's client accounts to a client account (it can be linked to several). */
export function AssignGoogleAdsAccount({ agencyId, customerId, name, clients, assigned }: { agencyId: string; customerId: string; name: string; clients: { id: string; name: string }[]; assigned: string[] }) {
  const [pending, start] = useTransition();
  const open = clients.filter((c) => !assigned.includes(c.id));
  const pick = (subAccountId: string) =>
    start(async () => {
      if (!subAccountId) return;
      const r = await assignGoogleAdsAction(agencyId, { customerId, subAccountId });
      if (!r.ok) return void toast.error(r.error);
      toast.success(`Linked ${name} to ${clients.find((c) => c.id === subAccountId)?.name ?? "the client"}.`);
    });
  return (
    <Select aria-label={`Assign ${name} to a client account`} value="" disabled={pending || !open.length} onChange={(e) => pick(e.target.value)} className="h-8 max-w-64 text-xs">
      <option value="">{pending ? "Linking…" : open.length ? "Assign to a client…" : "Linked to every client"}</option>
      {open.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </Select>
  );
}
