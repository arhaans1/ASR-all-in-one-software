"use client";

import { FormDialog } from "@/components/form-dialog";
import { Field } from "@/components/ui";
import { setTeamPhoneAction } from "@/app/team-actions";

export type TeamPhoneInfo = { hasPhone: boolean; phone: string | null; canEdit: boolean };

/**
 * A team member's phone number (the one on their My profile), or that there's none, with "Add" / "Change" for admins who may
 * edit it. "Notify team" sends WhatsApp to it.
 */
export function TeamPhone({ agencyId, subAccountId, userId, name, info, onSaved, className = "" }: { agencyId: string; subAccountId: string | null; userId: string; name: string; info: TeamPhoneInfo | undefined; onSaved?: () => void; className?: string }) {
  if (!info) return null;
  return (
    <span className={`inline-flex flex-wrap items-center gap-x-1.5 text-xs ${className}`}>
      {info.hasPhone ? <span className="text-muted">{info.phone ?? "Phone number saved"}</span> : <span className="font-medium text-amber-700">No phone number</span>}
      {info.canEdit ? (
        <FormDialog
          trigger={info.hasPhone ? "Change" : "Add number"}
          triggerVariant="ghost"
          triggerSize="sm"
          plusIcon={false}
          triggerLabel={`${info.hasPhone ? "Change" : "Add"} ${name}'s phone number`}
          title={`${name}'s phone number`}
          description="The number with their WhatsApp. Team notifications from automations go to it, and it's the phone on their own My profile."
          action={setTeamPhoneAction.bind(null, agencyId, subAccountId, userId)}
          submitLabel="Save number"
          successMessage="Phone number saved."
          onSuccess={onSaved}
        >
          <Field label="Phone number" name="phone" type="tel" defaultValue={info.phone ?? ""} placeholder="+91 98765 43210" hint="with the country code; empty removes it" autoFocus maxLength={30} />
        </FormDialog>
      ) : info.hasPhone ? null : (
        <span className="text-muted">(they can add it on My profile)</span>
      )}
    </span>
  );
}
