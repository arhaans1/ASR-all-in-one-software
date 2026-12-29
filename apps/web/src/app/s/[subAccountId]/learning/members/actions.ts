"use server";

import {
  addContactsToGroup,
  addPeopleToPortal,
  contactEmails,
  emailPortalLinkLimit,
  giveCourseToContacts,
  parsePeopleList,
  portalMemberAccess,
  type PortalMemberCourse,
  type PortalMemberGroup,
  removedMemberMessage,
  removeMember,
  setCommunityRole,
  UserFacingError,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formText, requestOrigin, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { plural } from "@/lib/plural";
import { emailPortalSignIn } from "@/lib/portal-link";
import { asPortalUser } from "@/lib/learning-portal";
import { asUser } from "@/lib/session";
import { requireLearning } from "../access";

// Members & access (docs/COURSES.md "Courses & Community area"): bulk actions on the people ticked in the list, and
// adding people by email or CSV. Everything runs as the signed-in person (RLS, app.can and app.remove_member's checks).

const path = (sub: string) => `/s/${sub}/learning/members`;

const bulkInput = z.object({
  action: z.enum(["course", "group", "moderator", "unmoderator", "link", "remove", "block"]),
  contactIds: z.array(z.uuid()).min(1, "Tick at least one person"),
  targetId: z.uuid().optional(),
});

async function sendLinks(sub: string, emails: string[], portalId: string): Promise<number> {
  // The link goes to the portal's own address (sendStudentLink); the app's address is the last fallback.
  const origin = await requestOrigin();
  let sent = 0;
  for (const email of emails) if ((await emailPortalSignIn(sub, email, origin, portalId)) === "sent") sent++;
  return sent;
}

export async function bulkMembersAction(sub: string, input: z.input<typeof bulkInput>): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireLearning(sub);
    const { action, contactIds, targetId } = bulkInput.parse(input);
    const scope = { agencyId: ctx.agency.id, subAccountId: sub };
    let message: string;
    if (action === "course" || action === "group") {
      if (!targetId) throw new UserFacingError(action === "course" ? "Choose a course." : "Choose a group.");
      if (action === "course" && !ctx.courses) throw new UserFacingError("You don't have access to courses here.");
      if (action === "group" && !ctx.community) throw new UserFacingError("You don't have access to the community here.");
      const n = await asUser((tx) => (action === "course" ? giveCourseToContacts(tx, scope, targetId, contactIds) : addContactsToGroup(tx, scope, targetId, contactIds)));
      message = `${action === "course" ? "Gave the course to" : "Added to the group:"} ${plural(n, "person", "people")}. No email was sent: use "Send sign-in link" when they're ready.`;
    } else if (action === "moderator" || action === "unmoderator") {
      // Moderators of the main community or one group (docs/COMMUNITY.md "Roles and moderation").
      if (!targetId) throw new UserFacingError("Choose the main community or a group.");
      if (!ctx.community) throw new UserFacingError("You don't have access to the community here.");
      const on = action === "moderator";
      const n = await asUser((tx) => setCommunityRole(tx, scope, targetId, contactIds, on ? "moderator" : null));
      message = on
        ? `${plural(n, "person", "people")} can moderate there now, right in the member portal.`
        : `${plural(n, "person", "people")} ${n === 1 ? "isn't a moderator" : "aren't moderators"} there any more.`;
    } else if (action === "link") {
      if (contactIds.length > emailPortalLinkLimit) throw new UserFacingError(`Send links to at most ${emailPortalLinkLimit} people at a time.`);
      const people = await asUser((tx) => contactEmails(tx, sub, contactIds));
      const sent = await sendLinks(sub, people.map((p) => p.email), ctx.portal.id);
      const missed = contactIds.length - sent;
      message = `Sign-in link sent to ${plural(sent, "person", "people")}.${missed ? ` ${plural(missed, "person", "people")} didn't get one (no email address, no access yet, or the email couldn't be sent).` : ""}`;
    } else {
      const block = action === "block";
      const totals = await asUser(async (tx) => {
        let courses = 0;
        let communities = 0;
        for (const id of contactIds) {
          const r = await removeMember(tx, id, { block });
          courses += r.courses;
          communities += r.communities;
        }
        return { courses, communities, blocked: block };
      });
      message = `${plural(contactIds.length, "person", "people")}: ${removedMemberMessage(totals)}`;
    }
    revalidatePath(path(sub));
    return message;
  }, "bulkMembers");
}

/** "Add people": email addresses typed or pasted, or a CSV file, given a course and / or a group. */
export async function addPeopleAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireLearning(sub);
    const file = form.get("file");
    const csv = file instanceof File && file.size ? (file.size > 1_000_000 ? null : await file.text()) : "";
    if (csv === null) throw new UserFacingError("That file is too big: use a CSV under 1 MB.");
    const { people, skipped } = parsePeopleList(`${formText(form, "emails")}\n${csv}`);
    const courseId = ctx.courses ? formText(form, "courseId") || null : null;
    const communityId = ctx.community ? formText(form, "communityId") || null : null;
    const r = await asUser((tx) => addPeopleToPortal(tx, { agencyId: ctx.agency.id, subAccountId: sub }, people, { courseId, communityId }));
    let sent = 0;
    const invite = form.get("invite") === "on";
    if (invite && people.length <= emailPortalLinkLimit) sent = await sendLinks(sub, people.map((p) => p.email), ctx.portal.id);
    revalidatePath(path(sub));
    const parts = [
      `Added ${plural(r.contactIds.length, "person", "people")}${r.created ? ` (${r.created} new ${r.created === 1 ? "contact" : "contacts"})` : ""}.`,
      skipped ? `${plural(skipped, "line")} without an email address ${skipped === 1 ? "was" : "were"} skipped.` : "",
      invite
        ? people.length > emailPortalLinkLimit
          ? `No emails were sent: send sign-in links to at most ${emailPortalLinkLimit} people at a time from the list.`
          : `Sign-in link sent to ${plural(sent, "person", "people")}.`
        : "No email was sent.",
    ];
    return { message: parts.filter(Boolean).join(" ") };
  });
}

/** One person's courses and groups for the table's panel, in the community being worked on, read as the person (RLS). */
export async function memberAccessAction(sub: string, contactId: string): Promise<DataResult<{ courses: PortalMemberCourse[]; groups: PortalMemberGroup[] }>> {
  return runDataAction(async () => {
    const ctx = await requireLearning(sub);
    const id = z.uuid().parse(contactId);
    const access = await asPortalUser(ctx.portal.id, (tx) => portalMemberAccess(tx, sub, id));
    if (!access) throw new UserFacingError("They have no courses or groups here any more. Refresh the page.");
    return { courses: ctx.courses ? access.courses : [], groups: ctx.community ? access.groups : [] };
  });
}
