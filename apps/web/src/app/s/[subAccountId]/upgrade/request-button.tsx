"use client";

import { Check, Send } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { requestUpgradeAction } from "@/app/permission-actions";
import { Button } from "@/components/ui";

export function RequestUpgradeButton({ subAccountId, feature, agencyName, requested }: { subAccountId: string; feature: string; agencyName: string; requested: boolean }) {
  const [done, setDone] = useState(requested);
  const [busy, start] = useTransition();
  if (done) {
    return (
      <p className="inline-flex items-center gap-1.5 text-sm text-success">
        <Check className="size-4" /> Requested. {agencyName} will see it on their dashboard.
      </p>
    );
  }
  return (
    <Button
      disabled={busy}
      onClick={() =>
        start(async () => {
          const res = await requestUpgradeAction(subAccountId, feature);
          if (!res.ok) return void toast.error(res.error);
          setDone(true);
        })
      }
    >
      <Send /> Request upgrade
    </Button>
  );
}
