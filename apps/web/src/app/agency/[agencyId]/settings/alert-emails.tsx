import type { AgencyAlertEmails } from "@asr/core";
import { ALERT_EMAILS_MAX } from "@asr/core";
import { Mail, Trash2 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, CardBody, CardHeader, Field } from "@/components/ui";
import { addAlertEmailAction, removeAlertEmailAction } from "./alert-email-actions";

/** Agency settings → Alert emails: extra addresses that get the agency's alert emails (e.g. a client submitted onboarding). */
export function AlertEmailsCard({ agencyId, settings, canEdit }: { agencyId: string; settings: AgencyAlertEmails; canEdit: boolean }) {
  const own = settings.supportEmail ? <strong className="font-medium text-ink">{settings.supportEmail}</strong> : "your agency owners' sign-in emails";
  return (
    <Card id="alert-emails">
      <CardHeader
        title={<span className="flex items-center gap-2"><Mail className="size-4 text-muted" /> Alert emails</span>}
        description="Who's emailed when something needs your attention, like a client submitting their onboarding form. Your team also sees these in the app's bell."
      />
      <CardBody className="space-y-4">
        <p className="text-sm text-muted">
          Always sent to {own} (your support email under Help → Client support, else your owners). Add up to {ALERT_EMAILS_MAX} more addresses below.
        </p>
        {settings.emails.length ? (
          <ul className="divide-y divide-line rounded-md border border-line" data-testid="alert-emails">
            {settings.emails.map((email) => (
              <li key={email} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="truncate text-ink">{email}</span>
                {canEdit ? (
                  <ActionForm action={removeAlertEmailAction.bind(null, agencyId, email)} successMessage="Alert email removed.">
                    <SubmitButton variant="ghost" size="sm" className="text-danger hover:text-danger" aria-label={`Remove ${email}`}>
                      <Trash2 className="size-4" />
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No extra addresses yet.</p>
        )}
        {canEdit && settings.emails.length < ALERT_EMAILS_MAX ? (
          <ActionForm action={addAlertEmailAction.bind(null, agencyId)} resetOnSuccess successMessage="Alert email added." className="flex items-end gap-2">
            <div className="flex-1">
              <Field label="Add an email" name="email" type="email" required placeholder="ops@youragency.com" />
            </div>
            <SubmitButton>Add</SubmitButton>
          </ActionForm>
        ) : null}
        {!canEdit ? <p className="text-xs text-muted">Only agency owners can change these.</p> : null}
      </CardBody>
    </Card>
  );
}
