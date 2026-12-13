"use client";

import { Loader2 } from "lucide-react";
import { useActionState, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button, Select } from "@/components/ui";
import { Dialog, DialogClose } from "@/components/ui/overlay";
import type { ActionState } from "@/lib/actions";
import { bulkConversationsAction } from "./actions";
import { BULK_FORM_ID } from "./bulk-form";
import { ONLY_IN_APP } from "./thread-menu";

const boxes = () => [...document.querySelectorAll<HTMLInputElement>(`input[type=checkbox][form="${BULK_FORM_ID}"][name="ids"]`)];

/**
 * Bulk actions (docs/CONVERSATIONS.md "Bulk actions"): the list's row checkboxes belong to this form (form="…"),
 * so ticking rows and picking an action changes them all at once.
 */
export function ConversationBulkBar({ subAccountId, team, meId, canDelete = false }: { subAccountId: string; team: { userId: string; name: string }[]; meId: string; canDelete?: boolean }) {
  const [picked, setPicked] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const confirmed = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [action, setAction] = useState("");
  const [state, formAction, pending] = useActionState(async (prev: ActionState, data: FormData) => {
    const result = await bulkConversationsAction(subAccountId, prev, data);
    if (result?.error) toast.error(result.error);
    else if (result?.message) toast.success(result.message);
    return result;
  }, undefined);

  useEffect(() => {
    const count = () => setPicked(boxes().filter((b) => b.checked).length);
    document.addEventListener("change", count);
    count();
    return () => document.removeEventListener("change", count);
  }, []);
  useEffect(() => {
    if (!state?.ok) return;
    for (const b of boxes()) b.checked = false;
    setPicked(0);
    setAction("");
  }, [state]);

  const all = picked > 0 && picked === boxes().length;
  return (
    <form
      ref={formRef}
      id={BULK_FORM_ID}
      action={formAction}
      onSubmit={(e) => {
        // "Delete" asks first (docs/CONVERSATIONS.md "Deleting messages and conversations").
        if (action === "delete" && !confirmed.current) {
          e.preventDefault();
          setConfirming(true);
        }
        confirmed.current = false;
      }}
      className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-xs text-muted" data-bulk-bar="">
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={all}
          aria-label="Select all conversations"
          onChange={(e) => {
            for (const b of boxes()) b.checked = e.target.checked;
            setPicked(e.target.checked ? boxes().length : 0);
          }}
        />
        {picked ? `${picked} selected` : "Select"}
      </label>
      {picked ? (
        <>
          <Select name="action" value={action} onChange={(e) => setAction(e.target.value)} aria-label="Bulk action" className="h-8 w-auto flex-1 text-xs">
            <option value="">Choose an action…</option>
            <option value="read">Mark as read</option>
            <option value="unread">Mark as unread</option>
            <option value="close">Close</option>
            <option value="reopen">Reopen</option>
            <option value="star">Star</option>
            <option value="unstar">Remove star</option>
            <optgroup label="Assign to">
              {team.map((m) => (
                <option key={m.userId} value={`assign:${m.userId}`}>
                  {m.userId === meId ? `${m.name} (you)` : m.name}
                </option>
              ))}
              <option value="assign:">Nobody (unassign)</option>
            </optgroup>
            {canDelete ? <option value="delete">Delete…</option> : null}
          </Select>
          <Button type="submit" size="sm" disabled={!action || pending}>
            {pending ? <Loader2 className="animate-spin" /> : null} Apply
          </Button>
          <Dialog open={confirming} onOpenChange={setConfirming} title={picked === 1 ? "Delete 1 conversation?" : `Delete ${picked} conversations?`}>
            <p className="text-sm text-muted">All their messages and notes are removed. {ONLY_IN_APP}</p>
            <p className="mt-2 text-sm text-muted">The contacts stay with their deals, notes and other history. If they message again, a new conversation starts.</p>
            <div className="mt-5 flex justify-end gap-2">
              <DialogClose asChild>
                <Button type="button" variant="secondary" size="sm">
                  Cancel
                </Button>
              </DialogClose>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => {
                  setConfirming(false);
                  confirmed.current = true;
                  formRef.current?.requestSubmit();
                }}
              >
                {picked === 1 ? "Delete conversation" : "Delete conversations"}
              </Button>
            </div>
          </Dialog>
        </>
      ) : null}
    </form>
  );
}
