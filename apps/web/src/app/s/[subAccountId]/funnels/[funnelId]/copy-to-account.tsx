"use client";

import { ArrowRightLeft } from "lucide-react";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Button, Label, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import type { ActionState } from "@/lib/actions";

/** "Copy to account" in a funnel's header (docs/FUNNELS.md "Copying a funnel to another client account"). */
export function CopyToAccountButton({
  accounts,
  action,
}: {
  accounts: { id: string; name: string }[];
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="Copy to another client account"
      description="A draft copy of this funnel, with its own pages, forms, automations, pipeline and webinar, in another account of your agency. Products, calendars and the Meta dataset belong to this account, so you set those again there."
      trigger={
        <Button size="sm" variant="ghost">
          <ArrowRightLeft /> Copy to account
        </Button>
      }
    >
      <ActionForm action={action} onSuccess={() => setOpen(false)} className="space-y-3">
        <div>
          <Label htmlFor="copy-target">Client account</Label>
          <Select id="copy-target" name="target" required defaultValue="">
            <option value="" disabled>
              Choose an account
            </option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex justify-end">
          <SubmitButton>Copy funnel</SubmitButton>
        </div>
      </ActionForm>
    </Dialog>
  );
}
