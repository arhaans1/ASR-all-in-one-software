import "server-only";
import { activateAdded, addedMessage, type AddedPerson } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { appUrl } from "./app-url";
import { asUser, requireUser } from "./session";

type Person = Omit<Parameters<typeof activateAdded>[0], "origin" | "asUser" | "asService" | "addedBy"> & { addedBy?: string };

/**
 * Puts the person an invitation was just written for on the team at once and emails them how to sign in
 * (docs/ARCHITECTURE.md "Adding people"). The invitation must be from the signed-in person's own asUser call.
 */
export async function addToTeam(p: Person): Promise<AddedPerson> {
  const user = await requireUser();
  const meta = (user.user_metadata ?? {}) as { full_name?: string };
  return activateAdded({
    ...p,
    addedBy: p.addedBy ?? (meta.full_name || user.email || null),
    origin: await appUrl(p.agency.branding),
    asUser: (fn) => asUser(fn),
    asService: (fn) => withService(getDatabase(), fn),
  });
}

/** The same as a form's result: the message, and the link when they still have to accept (their account couldn't be made). */
export function addedState(email: string, r: AddedPerson): { message: string; link?: string } {
  return { message: addedMessage(email.trim().toLowerCase(), r), ...(r.status === "invited" ? { link: r.link } : {}) };
}
