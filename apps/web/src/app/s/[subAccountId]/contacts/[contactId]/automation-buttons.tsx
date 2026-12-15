"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { stopAutomationRunAction } from "./automation-actions";

/** Stop one run of an automation for this contact (admins), with a confirm. */
export function StopRunButton({ subAccountId, contactId, enrollmentId, name }: { subAccountId: string; contactId: string; enrollmentId: string; name: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      aria-label={`Stop “${name}” for this contact`}
      onClick={() => {
        if (!confirm(`Stop “${name}” for this contact? Steps not done yet won't run. You can add them again later.`)) return;
        start(async () => {
          const r = await stopAutomationRunAction(subAccountId, contactId, enrollmentId, undefined);
          if (r?.error) toast.error(r.error);
          else if (r?.message) toast.success(r.message);
        });
      }}
    >
      Stop
    </Button>
  );
}
