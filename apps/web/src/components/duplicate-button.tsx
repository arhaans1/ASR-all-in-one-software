"use client";

import { Copy } from "lucide-react";
import type { ActionState } from "@/lib/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";

/**
 * "Duplicate" in an editor's header (docs/DUPLICATE.md): makes a copy of the saved item and opens it. With unsaved
 * changes it asks first, since the copy is made from what was last saved.
 */
export function DuplicateButton({ action, dirty = false }: { action: (state: ActionState, form: FormData) => Promise<ActionState>; dirty?: boolean }) {
  return (
    <ActionForm action={action} className="contents">
      <SubmitButton size="sm" variant="ghost" confirm={dirty ? "Your unsaved changes won't be in the copy. Duplicate the last saved version?" : undefined}>
        <Copy /> Duplicate
      </SubmitButton>
    </ActionForm>
  );
}
