"use server";

import {
  addMemberByEmail,
  addTeamComment,
  createCommunity,
  createCourseGroup,
  createTeamPost,
  deleteChannel,
  deleteComment,
  deleteCommunity,
  deletePost,
  linkGroupToCourse,
  sendReplyNotice,
  saveChannel,
  setMemberStatus,
  setPostPinned,
  updateCommunity,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, requestOrigin, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string, id?: string) => `/s/${sub}/community${id ? `/${id}` : ""}`;
async function scope(sub: string) {
  const ctx = await requireModule(sub, "community");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

export async function createCommunityAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const s = await scope(sub);
    id = await asUser((tx) => createCommunity(tx, s, formText(form, "name")));
  });
  if (state?.error) return state;
  redirect(path(sub, id));
}

export async function updateCommunityAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => updateCommunity(tx, sub, id, { name: formText(form, "name"), description: formText(form, "description"), status: formText(form, "status") === "published" ? "published" : "draft" }));
    revalidatePath(path(sub, id));
    return { message: "Saved." };
  });
}

export async function deleteCommunityAction(sub: string, id: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteCommunity(tx, sub, id));
  });
  if (state?.error) return state;
  redirect(path(sub));
}

export async function saveChannelAction(sub: string, id: string, channelId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => saveChannel(tx, { agencyId: s.agencyId, subAccountId: sub }, id, { id: channelId ?? undefined, name: formText(form, "name"), teamOnly: form.get("teamOnly") === "on" }));
    revalidatePath(path(sub, id));
  });
}

export async function deleteChannelAction(sub: string, id: string, channelId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteChannel(tx, sub, channelId));
    revalidatePath(path(sub, id));
  });
}

export async function teamPostAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => createTeamPost(tx, s, id, { channelId: formText(form, "channelId"), title: formText(form, "title"), body: String(form.get("body") ?? "") }));
    revalidatePath(path(sub, id));
    return { message: "Posted." };
  });
}

export async function pinAction(sub: string, id: string, postId: string, pinned: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => setPostPinned(tx, sub, postId, pinned));
    revalidatePath(path(sub, id));
  });
}

export async function deletePostAction(sub: string, id: string, postId: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await scope(sub);
    await asUser((tx) => deletePost(tx, sub, postId));
  });
  if (state?.error) return state;
  redirect(path(sub, id));
}

export async function teamCommentAction(sub: string, id: string, postId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const commentId = await asUser((tx) => addTeamComment(tx, s, postId, String(form.get("body") ?? "")));
    revalidatePath(`${path(sub, id)}/p/${postId}`);
    // Email the member who wrote the post (if they want it); a failed email never fails the comment.
    try {
      const origin = await requestOrigin();
      await withService(getDatabase(), (tx) => sendReplyNotice(tx, commentId, origin));
    } catch (error) {
      console.error("reply email failed", error);
    }
  });
}

export async function deleteCommentAction(sub: string, id: string, postId: string, commentId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteComment(tx, sub, commentId));
    revalidatePath(`${path(sub, id)}/p/${postId}`);
  });
}

export async function addMemberAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => addMemberByEmail(tx, s, id, { email: formText(form, "email"), name: formText(form, "name") }));
    revalidatePath(path(sub, id));
    return { message: "Member added. They sign in at the student portal." };
  });
}

export async function setMemberAction(sub: string, id: string, memberId: string, status: "active" | "removed", _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => setMemberStatus(tx, sub, memberId, status));
    revalidatePath(path(sub, id));
  });
}

export async function linkGroupAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const course = formText(form, "courseId");
    await asUser((tx) => linkGroupToCourse(tx, sub, id, course || null));
    revalidatePath(path(sub, id));
    revalidatePath(path(sub));
    return { message: course ? "Linked. The course's students are in the group." : "Unlinked. Members stay in the group." };
  });
}

export async function createCourseGroupAction(sub: string, courseId: string, _: ActionState): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const s = await scope(sub);
    id = await asUser((tx) => createCourseGroup(tx, s, courseId));
  });
  if (state?.error) return state;
  redirect(path(sub, id));
}
