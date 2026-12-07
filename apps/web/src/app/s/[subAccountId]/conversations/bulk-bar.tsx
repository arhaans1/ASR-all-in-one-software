"use client";

import { Loader2 } from "lucide-react";
import { useActionState, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button, Select } from "@/components/ui";
import type { ActionState } from "@/lib/actions";
import { bulkConversationsAction } from "./actions";
import { BULK_FORM_ID } from "./bulk-form";

const boxes = () => [...document.querySelectorAll<HTMLInputElement>(`input[type=checkbox][form="${BULK_FORM_ID}"][name="ids"]`)];

/**
 * Bulk actions (docs/CONVERSATIONS.md "Bulk actions"): the list's row checkboxes belong to this form (form="…"),
 * so ticking rows and picking an action changes them all at once.
 */
export function ConversationBulkBar({ subAccountId, team, meId }: { subAccountId: string; team: { userId: string; name: string }[]; meId: string }) {
  const [picked, setPicked] = useState(0);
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
    <form id={BULK_FORM_ID} action={formAction} className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-xs text-muted" data-bulk-bar="">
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
          </Select>
          <Button type="submit" size="sm" disabled={!action || pending}>
            {pending ? <Loader2 className="animate-spin" /> : null} Apply
          </Button>
        </>
      ) : null}
    </form>
  );
}
