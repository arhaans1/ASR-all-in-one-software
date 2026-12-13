"use client";

import { FormDialog } from "@/components/form-dialog";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { removeMemberAction, unblockMemberAction } from "@/app/s/[subAccountId]/member-actions";

/**
 * "Remove member" (docs/COURSES.md "Remove a member"): one confirm takes them out of every course and every community
 * and group in this account, with "Block from rejoining" so nothing gives it back until someone unblocks them.
 */
export function RemoveMemberButton({ subAccountId, contactId, name, back, label = "Remove member", size = "sm" }: { subAccountId: string; contactId: string; name: string; back?: string; label?: string; size?: "sm" | "md" }) {
  return (
    <FormDialog
      trigger={label}
      triggerVariant="ghost"
      triggerSize={size}
      triggerClassName="text-danger"
      triggerLabel={`${label}: ${name}`}
      plusIcon={false}
      title={`Remove ${name}?`}
      description="They lose every course and every community and group in this account, however they got it (a payment, the team, an automation, a bundle). Nothing is refunded and subscriptions aren't cancelled."
      action={removeMemberAction.bind(null, subAccountId, contactId, back)}
      submitLabel="Remove member"
      submitVariant="danger"
    >
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="block" defaultChecked className="mt-0.5 size-4" data-testid="block-member" />
        <span>
          Block from rejoining
          <span className="block text-xs text-muted">A later purchase, automation, join request or the team won&apos;t give them access until someone unblocks them.</span>
        </span>
      </label>
      <p className="text-xs text-muted">Their posts and comments stay; delete them from the feed if you need to. A note is added to their contact.</p>
    </FormDialog>
  );
}

export function UnblockMemberButton({ subAccountId, contactId, name, back }: { subAccountId: string; contactId: string; name: string; back?: string }) {
  return (
    <ActionForm action={unblockMemberAction.bind(null, subAccountId, contactId, back)}>
      <SubmitButton variant="ghost" size="sm" aria-label={`Unblock ${name}`} confirm={`Unblock ${name}? Nothing is given back by itself; a purchase, an automation or the team can give access again.`}>
        Unblock
      </SubmitButton>
    </ActionForm>
  );
}
