"use client";

import { Trash2 } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { deleteTemplateAction } from "../actions";

/** Removes a template after a confirm; documents made from it stay. */
export function DeleteTemplateButton({ subAccountId, templateId, name }: { subAccountId: string; templateId: string; name: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      aria-label={`Remove template ${name}`}
      onClick={() => {
        if (!confirm(`Remove the template "${name}"? Documents made from it stay.`)) return;
        start(async () => {
          const r = await deleteTemplateAction(subAccountId, templateId);
          if (r?.error) toast.error(r.error);
          else if (r?.message) toast.success(r.message);
        });
      }}
    >
      <Trash2 />
    </Button>
  );
}
