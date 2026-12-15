"use client";

import { Loader2, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { deleteSubmissionsAction } from "../../actions";

// docs/FORMS.md "Find and delete submissions". The table's rows are drawn on the server, each with a plain checkbox
// (data-sub-check); this bar counts the ticked ones in `containerId`, ticks the page with the header's box
// (data-sub-all), and deletes them after a confirmation. Admins only (the page shows it to them; RLS decides).

const checks = (root: HTMLElement) => [...root.querySelectorAll<HTMLInputElement>("input[data-sub-check]")];

export function SubmissionsSelectionBar({ subAccountId, formId, containerId }: { subAccountId: string; formId: string; containerId: string }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [pending, start] = useTransition();

  useEffect(() => {
    const root = document.getElementById(containerId);
    if (!root) return;
    const sync = () => {
      const all = checks(root);
      const on = all.filter((c) => c.checked).map((c) => c.value);
      setSelected(on);
      const head = root.querySelector<HTMLInputElement>("input[data-sub-all]");
      if (head) {
        head.checked = all.length > 0 && on.length === all.length;
        head.indeterminate = on.length > 0 && on.length < all.length;
      }
    };
    const onChange = (e: Event) => {
      const t = e.target as HTMLInputElement;
      if (t.matches?.("input[data-sub-all]")) for (const c of checks(root)) c.checked = t.checked;
      sync();
    };
    root.addEventListener("change", onChange);
    sync();
    return () => root.removeEventListener("change", onChange);
  }, [containerId]);

  const remove = () =>
    start(async () => {
      const res = await deleteSubmissionsAction(subAccountId, formId, selected);
      if (!res.ok) return void toast.error(res.error);
      const root = document.getElementById(containerId);
      if (root) for (const c of checks(root)) c.checked = false;
      setSelected([]);
      setConfirm(false);
      toast.success(res.data.deleted === 1 ? "1 response deleted." : `${res.data.deleted} responses deleted.`);
      router.refresh();
    });

  if (!selected.length) return null;
  const n = selected.length;
  return (
    <div role="region" aria-label="Selected responses" className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface px-4 py-2.5 text-sm shadow-xs" data-testid="submissions-selection">
      <span className="font-medium">{n === 1 ? "1 response selected" : `${n} responses selected`}</span>
      <Button type="button" size="sm" variant="danger" onClick={() => setConfirm(true)}>
        <Trash2 className="size-4" /> Delete
      </Button>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={n === 1 ? "Delete this response?" : `Delete ${n} responses?`}
        description="The answers and any attached files are deleted for good. The contacts they created stay, with what was saved on them."
      >
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
          <Button type="button" variant="danger" onClick={remove} disabled={pending}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : null} Delete {n === 1 ? "response" : `${n} responses`}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

/** "Delete" on one response's page: back to the list once it's gone. */
export function DeleteSubmissionButton({ subAccountId, formId, submissionId }: { subAccountId: string; formId: string; submissionId: string }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [pending, start] = useTransition();
  const remove = () =>
    start(async () => {
      const res = await deleteSubmissionsAction(subAccountId, formId, [submissionId]);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Response deleted.");
      router.push(`/s/${subAccountId}/forms/${formId}/submissions`);
    });
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setConfirm(true)}>
        <Trash2 className="size-4" /> Delete
      </Button>
      <Dialog open={confirm} onOpenChange={setConfirm} title="Delete this response?" description="The answers and any attached files are deleted for good. The contact stays.">
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
          <Button type="button" variant="danger" onClick={remove} disabled={pending}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : null} Delete response
          </Button>
        </div>
      </Dialog>
    </>
  );
}
