"use client";

import { Merge, UserRound } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useEffect, useRef } from "react";
import { useActionFormState, useFormPending } from "@/components/action-form";
import { buttonClass } from "@/components/ui";

/** In "Add contact", once the number or email turned out to be someone's: open that contact, or put these details on it. */
export function ExistingContact({ subAccountId }: { subAccountId: string }) {
  const state = useActionFormState();
  const pending = useFormPending();
  const target = useRef<HTMLInputElement>(null);
  // Only the Merge button sends it: "Add contact" after changing the number adds a contact again.
  useEffect(() => {
    if (target.current) target.current.value = "";
  }, [state]);
  if (!state?.ref || !["duplicate_phone", "duplicate_email"].includes(state.code ?? "")) return null;
  const merge = () => {
    if (!target.current) return;
    target.current.value = state.ref!;
    target.current.form?.requestSubmit();
  };
  return (
    <div className="rounded-xl border border-line bg-surface-muted/60 p-3 text-sm" data-testid="existing-contact">
      <p className="text-muted">Each phone number and email belongs to one contact. Open theirs, or merge to add what you typed here to it. Nothing they already have is replaced.</p>
      <input ref={target} type="hidden" name="mergeInto" defaultValue="" />
      <div className="mt-2.5 flex flex-wrap gap-2">
        <Link href={`/s/${subAccountId}/contacts/${state.ref}`} className={buttonClass("secondary", "sm")}>
          <UserRound /> Open contact
        </Link>
        <button type="button" onClick={merge} disabled={pending} className={buttonClass("secondary", "sm")}>
          <Merge /> Merge
        </button>
      </div>
    </div>
  );
}
