"use client";

import { Pencil, Trash2 } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { LibraryLinkPicker } from "@/components/library-link-picker";
import { FormDialog } from "@/components/form-dialog";
import { Input, Label, Textarea } from "@/components/ui";
import { createSnippetAction, deleteSnippetAction, updateSnippetAction } from "./actions";

type S = { id: string; name: string; subject: string; body: string };

function Fields({ s }: { s?: S }) {
  return (
    <div className="space-y-3">
      <div>
        <Label htmlFor="snip-name">Name</Label>
        <Input id="snip-name" name="name" required maxLength={80} defaultValue={s?.name ?? ""} placeholder="Price list" />
      </div>
      <div>
        <Label htmlFor="snip-body" hint="merge fields work: {{contact.first_name | there}}, {{user.first_name}}, {{custom_values.…}}">Reply</Label>
        <Textarea id="snip-body" name="body" required rows={6} maxLength={5000} defaultValue={s?.body ?? ""} placeholder={"Hi {{contact.first_name | there}}, thanks for asking! Our prices are…\n\n{{user.first_name}}, {{location.name}}"} />
        <LibraryLinkPicker className="mt-1.5" target={() => document.getElementById("snip-body")} ariaLabel="Insert a link to a Library file" />
      </div>
      <div>
        <Label htmlFor="snip-subject" hint="optional · used when the email has no subject yet">Email subject</Label>
        <Input id="snip-subject" name="subject" maxLength={200} defaultValue={s?.subject ?? ""} />
      </div>
    </div>
  );
}

export function NewSnippetButton({ subAccountId }: { subAccountId: string }) {
  return (
    <FormDialog trigger="New snippet" title="New snippet" action={createSnippetAction.bind(null, subAccountId)} submitLabel="Save snippet" successMessage="Snippet saved." wide>
      <Fields />
    </FormDialog>
  );
}

export function SnippetRowActions({ subAccountId, snippet }: { subAccountId: string; snippet: S }) {
  const [pending, start] = useTransition();
  return (
    <div className="flex justify-end gap-1">
      <FormDialog
        trigger={<Pencil className="size-4" aria-label={`Edit ${snippet.name}`} />}
        triggerVariant="ghost"
        plusIcon={false}
        title="Edit snippet"
        action={updateSnippetAction.bind(null, subAccountId, snippet.id)}
        submitLabel="Save"
        successMessage="Snippet saved."
        wide
      >
        <Fields s={snippet} />
      </FormDialog>
      <button
        type="button"
        className="rounded p-1.5 text-muted hover:bg-surface-muted hover:text-danger"
        aria-label={`Delete ${snippet.name}`}
        disabled={pending}
        onClick={() => {
          if (!confirm(`Delete the snippet “${snippet.name}”?`)) return;
          start(async () => {
            const r = await deleteSnippetAction(subAccountId, snippet.id);
            if (r && "error" in r && r.error) toast.error(r.error);
            else toast.success("Snippet deleted.");
          });
        }}
      >
        <Trash2 className="size-4" />
      </button>
    </div>
  );
}
