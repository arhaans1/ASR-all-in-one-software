/** Why Email or WhatsApp can't be used right now (shown on the disabled button), or null when it can. */
export type SendBlockers = { email: string | null; whatsapp: string | null };

/**
 * The reason a header or action-bar Email / WhatsApp button is greyed out (docs/CONTACTS.md "Contact page"), in the
 * order someone would fix it: their access, a block, the account's channel, the contact's address, Do not disturb.
 */
export function sendBlocker(
  kind: "email" | "whatsapp",
  s: { can: boolean; channel: boolean; to: string | null; dnd: string[]; blocked: boolean },
): string | null {
  const label = kind === "email" ? "email" : "WhatsApp";
  if (!s.can) return "You can't send messages from this account. Ask an admin for Conversations access.";
  if (s.blocked) return "Messages with this contact are blocked. Unblock them from ⋯ first.";
  if (!s.channel) return kind === "email" ? "Email isn't set up for this account yet. Set it up under Conversations → Channels." : "No WhatsApp number is connected. Connect one under Conversations → Channels.";
  if (!s.to) return kind === "email" ? "Add their email address first (Contact info)." : "Add their phone number first (Contact info).";
  if (s.dnd.includes(kind)) return `Do not disturb is on for ${label}. Turn it off under Messaging preferences.`;
  return null;
}
