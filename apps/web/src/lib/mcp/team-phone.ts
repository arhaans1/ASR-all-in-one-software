import "server-only";
import type { TeamPhone } from "@asr/core";

/** A team member's phone number in tool results: whether there is one, and the number only when the person asking may change it. */
export const phoneOut = (p: TeamPhone | undefined) => (p ? { has_phone: p.hasPhone, phone: p.phone, can_set_phone: p.canEdit } : {});
