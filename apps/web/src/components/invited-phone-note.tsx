import { formatPhone } from "@asr/core/phone";

/**
 * On the invitation pages: the number that will sign this person in (app.invitation_sign_in_phone). Whoever invited them
 * typed it, so they see it before accepting.
 */
export function InvitedPhoneNote({ phone }: { phone: string }) {
  return (
    <p data-testid="invited-phone" className="mb-4 rounded-lg border border-line bg-surface-muted px-3 py-2.5 text-sm text-muted">
      WhatsApp sign-in codes for your account go to <b className="font-medium whitespace-nowrap text-ink">{formatPhone(phone)}</b>. Not your number? Ask for a new
      invitation, or change it in My profile → Sign-in &amp; security once you&apos;ve joined.
    </p>
  );
}
