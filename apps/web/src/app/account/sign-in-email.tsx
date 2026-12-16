"use client";

import { useEffect, useState } from "react";
import { Mail, RotateCw, X } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Button, Field, Input, Label } from "@/components/ui";
import { cancelEmailChangeAction, changeEmailAction, resendEmailChangeAction } from "./security/actions";

/**
 * The sign-in email with "Change email" next to it (My profile and Sign-in & security). A change waits for the link
 * Supabase emails to the new address (and to the current one); until then it shows here with Resend and Cancel.
 */
export function SignInEmail({
  email,
  pendingEmail,
  back,
  viewingAs = false,
}: {
  email: string;
  pendingEmail: string | null;
  /** The page the confirmation link brings them back to. */
  back: "/account" | "/account/security";
  viewingAs?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  // Once a request is pending, the New email form is done with: after "Cancel change" the plain button comes back.
  useEffect(() => {
    if (pendingEmail) setEditing(false);
  }, [pendingEmail]);
  return (
    <div className="space-y-3" data-testid="sign-in-email">
      <div>
        <Label htmlFor="f-current-email" hint="you sign in with it">
          Email
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input id="f-current-email" value={email} readOnly disabled className="min-w-0 flex-1 basis-56" />
          {!editing && !pendingEmail ? (
            <Button type="button" variant="secondary" onClick={() => setEditing(true)} disabled={viewingAs}>
              <Mail className="size-4" /> Change email
            </Button>
          ) : null}
        </div>
      </div>

      {editing && !pendingEmail ? (
        <ActionForm action={changeEmailAction} onSuccess={() => setEditing(false)} className="space-y-3 rounded-lg border border-border p-3">
          <input type="hidden" name="back" value={back} />
          <Field label="New email" name="email" type="email" autoComplete="email" required maxLength={320} autoFocus placeholder="you@example.com" />
          <p className="text-xs text-muted">We email a confirmation link to the new address (and to your current one). Nothing changes until you confirm, and you keep all your accounts and roles.</p>
          <div className="flex flex-wrap gap-2">
            <SubmitButton>Send confirmation link</SubmitButton>
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </ActionForm>
      ) : null}

      {pendingEmail ? (
        <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm" data-testid="email-pending" role="status">
          <p className="text-ink">
            Confirmation sent to <b className="break-all">{pendingEmail}</b>.
          </p>
          <p className="mt-1 text-muted">Open the link in that email (and the one sent to {email}) to finish. Until then you sign in with {email}.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <ActionForm action={resendEmailChangeAction}>
              <input type="hidden" name="back" value={back} />
              <SubmitButton variant="secondary" size="sm" disabled={viewingAs}>
                <RotateCw className="size-3.5" /> Resend
              </SubmitButton>
            </ActionForm>
            <ActionForm action={cancelEmailChangeAction}>
              <input type="hidden" name="back" value={back} />
              <SubmitButton variant="ghost" size="sm" disabled={viewingAs}>
                <X className="size-3.5" /> Cancel change
              </SubmitButton>
            </ActionForm>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The note after a confirmation link brought them back (/auth/confirm adds ?email=confirmed or ?email=half). */
export function EmailChangeNote({ step, email }: { step: string | undefined; email: string }) {
  if (step !== "confirmed" && step !== "half") return null;
  return (
    <p className="mb-6 rounded-lg border border-success/30 bg-success/5 p-4 text-sm text-ink" role="status" data-testid="email-change-note">
      {step === "confirmed" ? (
        <>
          Your sign-in email is now <b className="break-all">{email}</b>. Your accounts, roles and data are unchanged.
        </>
      ) : (
        <>One link confirmed. Open the link we sent to your other address to finish the change.</>
      )}
    </p>
  );
}
