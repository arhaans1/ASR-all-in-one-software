"use client";

import type { WorkflowDeleteImpact } from "@asr/core";
import { AlertTriangle, Loader2, Pause, Trash2 } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, Input, Label } from "@/components/ui";
import { Dialog, DialogClose } from "@/components/ui/overlay";
import { deleteWorkflowsAction, pauseWorkflowsAction, workflowDeleteImpactAction } from "./actions";

type Item = { id: string; name: string };
const STATUS = { active: ["success", "On"], paused: ["warning", "Paused"], draft: ["neutral", "Draft"] } as const;
const SHOWN = 6;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const REF_WORDS = { start: "starts", end: "ends", trigger: "starts on emails from" } as const;

/**
 * "Delete" for one automation or the ticked ones (docs/AUTOMATIONS-MCP.md "Deleting automations"): names them, warns
 * about contacts in progress and other automations that point at them, offers Pause instead, and asks for DELETE to be
 * typed when one is on, contacts are in progress or several go at once.
 */
export function DeleteWorkflowsDialog({
  subAccountId,
  items,
  open,
  onOpenChange,
  onDeleted,
  onPaused,
}: {
  subAccountId: string;
  items: Item[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After the delete: the ones that went (the list drops them at once). */
  onDeleted: (gone: Item[]) => void;
  /** After "Pause instead". */
  onPaused?: () => void;
}) {
  const [impact, setImpact] = useState<WorkflowDeleteImpact | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [pending, start] = useTransition();
  const ids = items.map((i) => i.id).join(",");

  useEffect(() => {
    if (!open || !ids) return;
    let live = true;
    setImpact(null);
    setFailed(null);
    setTyped("");
    workflowDeleteImpactAction(subAccountId, ids.split(",")).then(
      (res) => {
        if (!live) return;
        if ("error" in res) setFailed(res.error);
        else setImpact(res.data);
      },
      () => live && setFailed("Couldn't check what uses it."),
    );
    return () => {
      live = false;
    };
  }, [open, ids, subAccountId]);

  const one = items.length === 1;
  const list = impact?.workflows ?? items.map((i) => ({ ...i, status: "draft", inProgress: 0 }));
  const on = impact ? impact.workflows.filter((w) => w.status === "active") : [];
  const inProgress = impact?.inProgress ?? 0;
  // Typing DELETE: for several at once, one that's on, contacts in progress, or when the check failed.
  const mustType = !one || on.length > 0 || inProgress > 0 || failed !== null;
  const ready = (impact !== null || failed !== null) && (!mustType || typed.trim().toUpperCase() === "DELETE");
  const title = one ? `Delete “${items[0]?.name ?? "this workflow"}”?` : `Delete ${plural(items.length, "workflow")}?`;

  const remove = () =>
    start(async () => {
      const res = await deleteWorkflowsAction(subAccountId, items.map((i) => i.id));
      if ("error" in res) return void toast.error(res.error);
      onOpenChange(false);
      const gone = res.data;
      if (!gone.length) toast.info(one ? "It was already deleted." : "They were already deleted.");
      else toast.success(gone.length === 1 ? `Deleted “${gone[0]!.name}”.` : `Deleted ${plural(gone.length, "workflow")}.`);
      onDeleted(gone.length ? gone : items);
    });

  const pause = () =>
    start(async () => {
      const res = await pauseWorkflowsAction(subAccountId, on.map((w) => w.id));
      if ("error" in res) return void toast.error(res.error);
      onOpenChange(false);
      toast.success(res.data === 1 ? `Paused “${on.length === 1 ? on[0]!.name : "1 workflow"}”. Nothing was deleted.` : `Paused ${plural(res.data, "workflow")}. Nothing was deleted.`);
      onPaused?.();
    });

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)} title={title} description="This can't be undone. Its history, versions and contacts' runs go with it; messages already sent stay.">
      <div className="space-y-4 text-sm" data-delete-workflows="">
        {!one ? (
          <ul className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-line p-2" aria-label="Workflows to delete">
            {list.slice(0, SHOWN).map((w) => {
              const [tone, label] = STATUS[w.status as "draft"] ?? STATUS.draft;
              return (
                <li key={w.id} className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium text-ink">{w.name}</span>
                  {impact ? <Badge tone={tone}>{label}</Badge> : null}
                  {w.inProgress ? <span className="shrink-0 text-xs text-muted">{w.inProgress} in progress</span> : null}
                </li>
              );
            })}
            {list.length > SHOWN ? <li className="text-xs text-muted">and {list.length - SHOWN} more</li> : null}
          </ul>
        ) : null}

        {!impact && !failed ? (
          <p className="flex items-center gap-2 text-muted" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Checking contacts in progress and what uses {one ? "it" : "them"}…
          </p>
        ) : null}
        {failed ? <p className="text-muted">{failed} Type DELETE to delete anyway.</p> : null}

        {impact && (inProgress > 0 || on.length > 0) ? (
          <div role="alert" className="flex gap-2 rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-ink">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
            <div className="space-y-1">
              {inProgress > 0 ? (
                <p className="font-medium">
                  {plural(inProgress, "contact")} {inProgress === 1 ? "is" : "are"} in progress and will stop.
                </p>
              ) : null}
              {on.length > 0 ? <p>{one ? "It's on: new contacts stop starting it." : `${plural(on.length, "workflow")} ${on.length === 1 ? "is" : "are"} on: new contacts stop starting them.`}</p> : null}
            </div>
          </div>
        ) : null}

        {impact && impact.references.length ? (
          <div className="rounded-lg border border-warning/40 bg-warning/5 px-3 py-2" data-workflow-references="">
            <p className="font-medium text-ink">{one ? "Other automations use it:" : "Other automations use these:"}</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted">
              {impact.references.slice(0, SHOWN).map((r) => (
                <li key={`${r.id}:${r.targetId}:${r.kind}`}>
                  <span className="text-ink">“{r.name}”</span> {REF_WORDS[r.kind]} “{r.targetName}”
                </li>
              ))}
              {impact.references.length > SHOWN ? <li>and {impact.references.length - SHOWN} more</li> : null}
            </ul>
            <p className="mt-1 text-xs text-muted">Their “Start / End another automation” steps are skipped and an email trigger on it never fires. Change them afterwards.</p>
          </div>
        ) : null}

        <p className="text-muted">
          {on.length ? "Only want it to stop? Pause instead: nothing is lost and you can turn it back on." : "Want to keep it for later? Leave it paused or as a draft instead: paused automations don't run."}
        </p>

        {mustType ? (
          <div>
            <Label htmlFor="confirm-delete-workflows">Type DELETE to confirm</Label>
            <Input id="confirm-delete-workflows" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="DELETE" />
          </div>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <DialogClose asChild>
            <Button type="button" variant="secondary" size="sm" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          {on.length && onPaused ? (
            <Button type="button" variant="secondary" size="sm" onClick={pause} disabled={pending}>
              <Pause /> Pause instead
            </Button>
          ) : null}
          <Button type="button" variant="danger" size="sm" onClick={remove} disabled={pending || !ready}>
            {pending ? <Loader2 className="animate-spin" /> : <Trash2 />} {one ? "Delete workflow" : `Delete ${plural(items.length, "workflow")}`}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
