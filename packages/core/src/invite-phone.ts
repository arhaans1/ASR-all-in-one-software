import { z } from "zod";
import { normalizePhone } from "./phone";

/** What a phone field is missing, for a form about someone else ("their phone number") or about yourself. */
export const THEIR_PHONE_REQUIRED = "Enter their phone number too. They can sign in with a WhatsApp code sent to it.";

/**
 * The phone number someone is invited, or signs up, with: required, in E.164 (docs/ARCHITECTURE.md "Phone numbers on
 * invitations"). Typed without a country code it's read as Indian; the forms' country box sends other countries' numbers
 * in full.
 */
export function invitePhone(missing: string = THEIR_PHONE_REQUIRED) {
  return z
    .string(missing)
    .trim()
    .transform((v, c) => {
      const r = v ? normalizePhone(v) : ({ ok: false, error: missing } as const);
      if (r.ok && /^\+[1-9]\d{7,14}$/.test(r.e164)) return r.e164;
      c.addIssue({ code: "custom", message: r.ok ? "That number doesn't look right. Check the country and the number." : r.error });
      return z.NEVER;
    });
}
