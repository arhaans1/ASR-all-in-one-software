"use client";

import type { ExitGoal, WorkflowStep, WorkflowTrigger } from "@asr/core/workflow-schema";
import { History, Loader2, RotateCcw } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { zoneTime } from "@/lib/zone-time";
import { listWorkflowVersionsAction, restoreWorkflowVersionAction } from "../actions";

type Version = { id: string; name: string; savedAt: string; replacedAt: string; replacedBy: string | null; trigger: string; stepCount: number; steps: string[] };
export type RestoredWorkflow = { name: string; trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn: ExitGoal[] };

/**
 * "History" in the workflow builder (docs/AUTOMATIONS-MCP.md "Version history"): the versions earlier saves replaced,
 * each with its trigger and steps, and Restore (itself a save, so the current version is kept and can be put back).
 */
export function VersionHistory({ subAccountId, workflowId, timeZone, dirty, canEdit, onRestored }: { subAccountId: string; workflowId: string; timeZone: string; dirty: boolean; canEdit: boolean; onRestored: (wf: RestoredWorkflow) => void }) {
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [confirm, setConfirm] = useState<Version | null>(null);
  const [loading, startLoad] = useTransition();
  const [restoring, startRestore] = useTransition();

  const load = () =>
    startLoad(async () => {
      const res = await listWorkflowVersionsAction(subAccountId, workflowId);
      if (!res.ok) return void toast.error(res.error);
      setVersions(res.data);
    });
  const restore = (v: Version) =>
    startRestore(async () => {
      const res = await restoreWorkflowVersionAction(subAccountId, workflowId, v.id);
      if (!res.ok) return void toast.error(res.error);
      onRestored(res.data);
      setConfirm(null);
      setOpen(false);
      setVersions(null);
      if (res.data.warning) toast.warning(`Version restored, but it can't be turned on yet. ${res.data.warning}`, { duration: 12_000 });
      else toast.success("Version restored. The one it replaced is in History if you need it back.");
    });

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (o) load();
        }}
        wide
        title="Version history"
        description="Each save keeps the version it replaced (the newest 50). Restoring one is a save too, so nothing is lost."
        trigger={
          <Button size="sm" variant="ghost">
            <History /> History
          </Button>
        }
      >
        {loading && !versions ? (
          <p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" /> Loading versions…</p>
        ) : versions && versions.length === 0 ? (
          <p className="text-sm text-muted">No earlier versions yet. They appear here after you save changes.</p>
        ) : (
          <ol className="max-h-[60vh] space-y-3 overflow-y-auto" aria-label="Earlier versions">
            {versions?.map((v) => (
              <li key={v.id} className="rounded-lg border border-line p-3">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{v.name}</p>
                    <p className="text-xs text-muted">
                      Saved {zoneTime(v.savedAt, timeZone)} · replaced {zoneTime(v.replacedAt, timeZone)}
                      {v.replacedBy ? ` by ${v.replacedBy}` : ""}
                    </p>
                  </div>
                  {canEdit ? (
                    <Button size="sm" variant="secondary" onClick={() => setConfirm(v)} aria-label={`Restore the version saved ${zoneTime(v.savedAt, timeZone)}`}>
                      <RotateCcw /> Restore
                    </Button>
                  ) : null}
                </div>
                <details className="mt-2 text-sm">
                  <summary className="cursor-pointer text-muted">
                    {v.trigger} · {v.stepCount === 1 ? "1 step" : `${v.stepCount} steps`}
                  </summary>
                  <ol className="mt-2 list-decimal space-y-0.5 pl-5">
                    {v.steps.map((s, i) => (
                      <li key={i} className={s.startsWith("  ↳") ? "list-none text-muted" : undefined}>
                        {s.trim()}
                      </li>
                    ))}
                  </ol>
                </details>
              </li>
            ))}
          </ol>
        )}
      </Dialog>
      <Dialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Restore this version?"
        description={
          dirty
            ? "Your unsaved changes will be lost. The workflow as last saved stays in History."
            : "The workflow as it is now stays in History, so you can put it back."
        }
      >
        <p className="text-sm">Contacts already in the workflow carry on from the same step number, as after any other edit.</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
          <Button onClick={() => confirm && restore(confirm)} disabled={restoring}>
            {restoring ? <Loader2 className="animate-spin" /> : <RotateCcw />} Restore version
          </Button>
        </div>
      </Dialog>
    </>
  );
}
