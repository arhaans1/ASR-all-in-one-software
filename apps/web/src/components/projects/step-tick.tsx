"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";

export type TickAction = (taskId: string, done: boolean) => Promise<{ ok: true; data: boolean } | { ok?: false; error: string }>;

/** "Mark done" / "Undo" for an onboarding step the client ticks themselves (the agency's link and custom steps). */
export function StepTick({ taskId, done, onTick }: { taskId: string; done: boolean; onTick: TickAction }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      size="sm"
      variant={done ? "ghost" : "secondary"}
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await onTick(taskId, !done);
          if ("error" in res) return void toast.error(res.error);
          router.refresh();
        })
      }
    >
      {done ? "Undo" : "Mark done"}
    </Button>
  );
}
