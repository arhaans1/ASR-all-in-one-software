"use client";

import { History } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { restoreVersionAction } from "@/app/generator-actions";
import { Button, Card } from "@/components/ui";

const TIME = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });

/** Version history with restore (editors). Every change keeps the previous version. */
export function Versions({ subAccountId, itemId, versions, canRestore }: { subAccountId: string; itemId: string; versions: { version: number; title: string; created_at: string; author: string | null }[]; canRestore: boolean }) {
  const [busy, start] = useTransition();
  const router = useRouter();
  if (!versions.length) return null;
  return (
    <Card className="mt-8 p-5">
      <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-ink">
        <History className="size-4" /> Version history
      </p>
      <ul className="space-y-1 text-sm">
        {versions.map((v) => (
          <li key={v.version} className="flex items-center justify-between gap-2">
            <span className="text-muted">
              v{v.version} · {v.title} · {TIME.format(new Date(v.created_at))}
              {v.author ? ` · replaced by ${v.author}` : ""}
            </span>
            {canRestore ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    const res = await restoreVersionAction(subAccountId, itemId, v.version);
                    if (!res.ok) return void toast.error(res.error);
                    toast.success(`Restored v${v.version}.`);
                    router.refresh();
                  })
                }
              >
                Restore
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}
