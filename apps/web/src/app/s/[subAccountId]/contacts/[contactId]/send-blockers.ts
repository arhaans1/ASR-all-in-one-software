/** Why Email or WhatsApp can't be used right now (shown on the disabled button), or null when it can. */
export type SendBlockers = { email: string | null; whatsapp: string | null };

/** A WhatsApp group contact (docs/CONVERSATIONS.md "WhatsApp groups"): it has no phone; only the number in the group can send to it. */
export type WhatsAppGroupTarget = {
  waGroupJid: string;
  /** The linked (QR) number the group is on; null when the group is turned off. */
  waGroupChannelId: string | null;
  /** That number's phone, when it's known. */
  number: string | null;
  /** That number is linked, so it can send. */
  linked: boolean;
};

/** Why nothing can be sent to this WhatsApp group right now, or null when it can. */
export function whatsappGroupBlocker(group: Pick<WhatsAppGroupTarget, "waGroupChannelId" | "linked">): string | null {
  if (!group.waGroupChannelId) return "This group is turned off. Turn it on under Conversations → Channels → Groups.";
  if (!group.linked) return "The WhatsApp number in this group isn't connected. Link it again under Conversations → Channels.";
  return null;
}

/** The WhatsApp channel the contact page sends on: groups only from a linked (QR) number, people on the API first. */
export function contactWhatsAppChannel(channels: string[], isGroup: boolean): "whatsapp" | "whatsapp_qr" | null {
  if (isGroup) return "whatsapp_qr";
  return channels.includes("whatsapp") ? "whatsapp" : channels.includes("whatsapp_qr") ? "whatsapp_qr" : null;
}

/**
 * The reason a header or action-bar Email / WhatsApp button is greyed out (docs/CONTACTS.md "Contact page"), in the
 * order someone would fix it: their access, a block, the account's channel, the contact's address, Do not disturb.
 * A WhatsApp group needs no phone: its group has to be on and its number linked instead.
 */
export function sendBlocker(
  kind: "email" | "whatsapp",
  s: { can: boolean; channel: boolean; to: string | null; dnd: string[]; blocked: boolean; group?: WhatsAppGroupTarget | null },
): string | null {
  const label = kind === "email" ? "email" : "WhatsApp";
  if (!s.can) return "You can't send messages from this account. Ask an admin for Conversations access.";
  if (s.blocked) return "Messages with this contact are blocked. Unblock them from ⋯ first.";
  if (kind === "whatsapp" && s.group) {
    const why = whatsappGroupBlocker(s.group);
    if (why) return why;
  } else {
    if (!s.channel) return kind === "email" ? "Email isn't set up for this account yet. Set it up under Conversations → Channels." : "No WhatsApp number is connected. Connect one under Conversations → Channels.";
    if (!s.to) return kind === "email" ? "Add their email address first (Contact info)." : "Add their phone number first (Contact info).";
  }
  if (s.dnd.includes(kind)) return `Do not disturb is on for ${label}. Turn it off under Messaging preferences.`;
  return null;
}
