"use client";

import type { ContactEmail } from "@asr/core";
import { MoreHorizontal, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, buttonClass, inputClass } from "@/components/ui";
import { DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import { AboutRow, useAbout } from "./about-column";
import { addContactEmailAction, changeContactEmailAction } from "./record-actions";

/**
 * The contact's other emails (docs/CONTACTS.md "Other emails"): ones they typed on a form, or that came with a merge. They
 * find this contact and sign in to the member portal; messages go to the main one above.
 */
export function OtherEmails({ subAccountId, contactId, emails, canEdit, hasEmail }: { subAccountId: string; contactId: string; emails: ContactEmail[]; canEdit: boolean; hasEmail: boolean }) {
  const router = useRouter();
  const { track } = useAbout();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, start] = useTransition();
  if (!emails.length && (!canEdit || !hasEmail)) return null;
  const run = (action: ReturnType<typeof addContactEmailAction>, done: string, after?: () => void) =>
    start(async () => {
      const res = await track(action);
      if (!res?.ok) return void toast.error(res?.error ?? "Something went wrong. Please try again.");
      toast.success(done);
      after?.();
      router.refresh();
    });
  const change = (id: string, op: Parameters<typeof changeContactEmailAction>[3], done: string) => run(changeContactEmailAction(subAccountId, contactId, id, op), done);
  return (
    <AboutRow label="Other emails" text={emails.map((e) => e.email).join(" ")}>
      <ul className="space-y-1" data-testid="other-emails">
        {emails.map((e) => (
          <li key={e.id} className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate" title={e.email}>
              {e.email}
            </span>
            {e.canSignIn ? null : <Badge tone="warning">No sign-in</Badge>}
            {canEdit ? (
              <DropdownMenu
                trigger={
                  <button type="button" disabled={pending} aria-label={`Change ${e.email}`} className={buttonClass("ghost", "sm", "ml-auto px-1.5")}>
                    <MoreHorizontal />
                  </button>
                }
              >
                <DropdownItem onSelect={() => change(e.id, e.canSignIn ? "stop_sign_in" : "allow_sign_in", e.canSignIn ? "This email can't sign in any more." : "This email can sign in now.")}>
                  {e.canSignIn ? "Stop sign-in with this email" : "Allow sign-in with this email"}
                </DropdownItem>
                <DropdownItem onSelect={() => change(e.id, "make_main", "Main email changed.")}>Make main email</DropdownItem>
                <DropdownItem danger onSelect={() => change(e.id, "remove", "Email removed.")}>
                  Remove
                </DropdownItem>
              </DropdownMenu>
            ) : null}
          </li>
        ))}
      </ul>
      {adding ? (
        <form
          className="mt-1.5 flex gap-1.5"
          onSubmit={(ev) => {
            ev.preventDefault();
            run(addContactEmailAction(subAccountId, contactId, draft), "Email added.", () => {
              setDraft("");
              setAdding(false);
            });
          }}
        >
          <input type="email" required autoFocus value={draft} onChange={(ev) => setDraft(ev.target.value)} aria-label="Another email" placeholder="name@example.com" className={`${inputClass} h-8 min-w-0 flex-1`} />
          <Button size="sm" type="submit" disabled={pending}>
            Add
          </Button>
        </form>
      ) : canEdit ? (
        <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-1 pt-0.5 text-xs font-medium text-brand hover:underline">
          <Plus className="size-3.5" /> Add another email
        </button>
      ) : null}
    </AboutRow>
  );
}
