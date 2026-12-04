"use client";

import { Building2, Trash2, Unlink } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import type { ActionState } from "@/lib/actions";
import { companiesFromContactsAction, deleteCompanyAction, unlinkContactAction } from "./actions";

function useAct() {
  const [pending, start] = useTransition();
  const act = (run: () => Promise<ActionState>, ok?: string) =>
    start(async () => {
      const r = await run();
      if (r?.error) toast.error(r.error);
      else if (r?.message ?? ok) toast.success(r?.message ?? ok);
    });
  return { pending, act };
}

/** Makes a company for every company name typed on contacts. */
export function FromContactsButton({ subAccountId }: { subAccountId: string }) {
  const { pending, act } = useAct();
  return (
    <Button variant="secondary" disabled={pending} onClick={() => act(() => companiesFromContactsAction(subAccountId))}>
      <Building2 /> {pending ? "Adding…" : "Add from contacts"}
    </Button>
  );
}

export function DeleteCompanyButton({ subAccountId, companyId, name }: { subAccountId: string; companyId: string; name: string }) {
  const { pending, act } = useAct();
  return (
    <Button
      variant="ghost"
      disabled={pending}
      onClick={() => {
        if (confirm(`Delete “${name}”? Its contacts stay, with the company name still on them.`)) act(() => deleteCompanyAction(subAccountId, companyId));
      }}
    >
      <Trash2 /> Delete
    </Button>
  );
}

export function UnlinkContactButton({ subAccountId, contactId, name }: { subAccountId: string; contactId: string; name: string }) {
  const { pending, act } = useAct();
  return (
    <Button variant="ghost" size="sm" disabled={pending} aria-label={`Remove ${name} from this company`} onClick={() => act(() => unlinkContactAction(subAccountId, contactId), `${name} removed from the company.`)}>
      <Unlink />
    </Button>
  );
}
