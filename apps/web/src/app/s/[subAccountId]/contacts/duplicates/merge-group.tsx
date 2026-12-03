"use client";

import { Merge } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, cn } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { mergeContactsAction } from "../actions";

export type MergeCandidate = { id: string; name: string; email: string | null; phone: string | null; source: string | null; tags: string[]; added: string };

/** Pick the contact to keep; the others are merged into it. Used on the Duplicates page and by the table's Merge. */
export function MergePicker({
  subAccountId,
  candidates,
  onDone,
  submitLabel = "Merge",
}: {
  subAccountId: string;
  candidates: MergeCandidate[];
  onDone?: () => void;
  submitLabel?: string;
}) {
  const router = useRouter();
  const [keep, setKeep] = useState(candidates[0]?.id ?? "");
  const [confirm, setConfirm] = useState(false);
  const [pending, start] = useTransition();
  const kept = candidates.find((c) => c.id === keep);

  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label="Contact to keep" className="divide-y divide-line rounded-xl border border-line">
        {candidates.map((c) => (
          <label key={c.id} className={cn("flex cursor-pointer items-start gap-3 px-3 py-2.5", keep === c.id && "bg-brand-soft/60")}>
            <input type="radio" name={`keep-${candidates[0]?.id}`} checked={keep === c.id} onChange={() => setKeep(c.id)} className="mt-1 size-4 accent-[var(--brand)]" />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-medium text-ink">
                {c.name} {keep === c.id ? <Badge tone="brand">Keep</Badge> : null}
              </p>
              <p className="truncate text-muted">{[c.email, c.phone, c.source].filter(Boolean).join(" · ") || "No email or phone"}</p>
              <p className="text-xs text-subtle">
                Added {c.added}
                {c.tags.length ? ` · ${c.tags.slice(0, 4).join(", ")}${c.tags.length > 4 ? "…" : ""}` : ""}
              </p>
            </div>
          </label>
        ))}
      </div>
      <div className="flex justify-end">
        <Button size="sm" onClick={() => setConfirm(true)} disabled={pending || candidates.length < 2}>
          <Merge /> {submitLabel}
        </Button>
      </div>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Merge into ${kept?.name ?? "this contact"}?`}
        description="Notes, deals, bookings, orders, messages, automation runs, courses and the rest move to the kept contact. Its blank details are filled in, tags are combined, and the other contacts are removed. This can't be undone."
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
          <Button
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await mergeContactsAction(
                  subAccountId,
                  keep,
                  candidates.map((c) => c.id),
                );
                if (r?.error) {
                  toast.error(r.error);
                  return;
                }
                toast.success(r?.message ?? "Merged.");
                setConfirm(false);
                onDone?.();
                router.refresh();
              })
            }
          >
            <Merge /> Merge
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
