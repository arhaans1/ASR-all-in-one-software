import { UserFacingError } from "@asr/core";
import { formText } from "@/lib/actions";
import { docAccess } from "@/lib/docs";
import { requireModule } from "@/lib/session";

// Shared by the docs actions (actions.ts, import-action.ts). Not a "use server" file: these aren't actions.

/** The Library folder a form names (import from a folder's "New file" menu); the database checks it's this account's. */
export const formFolder = (form: FormData) => {
  const id = formText(form, "folderId");
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
};

/** Docs open to the person, with what they may do (the database checks every write again). */
export async function access(sub: string, need: "view" | "edit" | "delete") {
  const ctx = await requireModule(sub, "docs");
  const can = docAccess(ctx);
  if (!can.view) throw new UserFacingError("You can't open docs here.");
  if (need === "edit" && !can.edit) throw new UserFacingError("You can view docs here but not edit them.");
  if (need === "delete" && !can.delete) throw new UserFacingError("Only people who can delete docs can do that.");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}
