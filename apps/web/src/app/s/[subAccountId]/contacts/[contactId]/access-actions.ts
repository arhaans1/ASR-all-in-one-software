"use server";

import { addContactToCommunity, enrollContact, setEnrollmentStatus, setMemberStatus } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

// The contact page's "Courses and communities" card (docs/CONTACTS.md "Payments and access"). Same rules as the
// course's Students tab and the community's Members list: RLS on course_enrollments / community_members.
const page = (sub: string, contactId: string) => `/s/${sub}/contacts/${contactId}`;

export async function enrollContactAction(sub: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(sub, "courses");
    await asUser((tx) => enrollContact(tx, { agencyId: ctx.agency.id, subAccountId: sub }, formText(form, "courseId"), contactId));
    revalidatePath(page(sub, contactId));
    return { message: "Course access given." };
  });
}

export async function setContactEnrollmentAction(sub: string, contactId: string, enrollmentId: string, status: "active" | "revoked", _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "courses");
    await asUser((tx) => setEnrollmentStatus(tx, sub, enrollmentId, status));
    revalidatePath(page(sub, contactId));
    return { message: status === "active" ? "Access given back." : "Access removed." };
  });
}

export async function addContactCommunityAction(sub: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(sub, "community");
    await asUser((tx) => addContactToCommunity(tx, { agencyId: ctx.agency.id, subAccountId: sub }, formText(form, "communityId"), contactId));
    revalidatePath(page(sub, contactId));
    return { message: "Added to the community." };
  });
}

export async function setContactMemberAction(sub: string, contactId: string, memberId: string, status: "active" | "removed", _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(sub, "community");
    await asUser((tx) => setMemberStatus(tx, sub, memberId, status));
    revalidatePath(page(sub, contactId));
    return { message: status === "active" ? "Added back." : "Removed from the community." };
  });
}
