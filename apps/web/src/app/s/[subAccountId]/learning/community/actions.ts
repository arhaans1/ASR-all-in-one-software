"use server";

import {
  addMemberByEmail,
  addTeamComment,
  type AuthorKind,
  changeCommunityAuthor,
  transferCommunityPosts,
  type TransferCounts,
  approveJoinRequest,
  createInvite,
  deleteInvite,
  updateInvite,
  joinRequestTarget,
  getPortalSettings, savePortalSettings,
  approvePendingPost,
  declineJoinRequest,
  declinePendingPost,
  setJoinSettings,
  setCommunityRole,
  setPostApproval,
  announcePost,
  createCommunity,
  createCourseGroup,
  createTeamPost,
  deleteScheduledPost,
  postScheduledNow,
  rescheduleTeamPost,
  scheduleTeamPost,
  deleteChannel,
  deleteComment,
  deleteCommunity,
  deleteCommunityEvent,
  EVENT_REPEATS,
  type EventRepeat,
  setEventDateSkipped,
  deletePost,
  removeCommunityImage,
  removeCommunityFiles,
  teamPostStoredFiles,
  removePostImage,
  linkGroupToCourse,
  sendReplyNotice,
  setMemberChat,
  saveChannel,
  saveCommunityEvent,
  setProductAccess,
  setMemberStatus,
  setPollClosed,
  setPostPinned,
  setCommunityStatus,
  updateCommunity,
  UserFacingError,
  communityPortalId,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, requestOrigin, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { startPortalPreview } from "@/lib/learn-preview";
import { emailPortalLink } from "@/lib/portal-link";
import { learningPortals } from "@/lib/learning-portal";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string, id?: string) => `/s/${sub}/learning/community${id ? `/${id}` : ""}`;
async function scope(sub: string) {
  const ctx = await requireModule(sub, "community");
  // New groups go in the community being worked on (docs/MULTI-PORTAL.md "In the CRM").
  const { portal } = await learningPortals(sub);
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId, portalId: portal.id };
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

/** The page's one Publish / Unpublish button (docs/COMMUNITY.md "Publishing"). */
export async function publishCommunityAction(sub: string, id: string, publish: boolean, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => setCommunityStatus(tx, sub, id, publish ? "published" : "draft"));
    revalidatePath(path(sub, id));
    revalidatePath(`/s/${sub}/learning/community`);
    return { message: publish ? "Published. Members can see it in the portal now." : "Back to Draft. Members can't see it until you publish it again." };
  });
}

export async function updateCommunityAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => updateCommunity(tx, sub, id, { name: formText(form, "name"), description: formText(form, "description"), ...(form.has("status") ? { status: formText(form, "status") === "published" ? ("published" as const) : ("draft" as const) } : {}), ...(form.has("coverImageUrl") ? { coverImageUrl: formText(form, "coverImageUrl") } : {}), ...(form.has("iconUrl") ? { iconUrl: formText(form, "iconUrl") } : {}) }));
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
    await asUser((tx) => saveChannel(tx, { agencyId: s.agencyId, subAccountId: sub }, id, { id: channelId ?? undefined, name: formText(form, "name"), teamOnly: form.get("teamOnly") === "on", ...(form.has("emoji") ? { emoji: formText(form, "emoji") } : {}) }));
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
    const publishAt = formText(form, "publishAt");
    if (publishAt) {
      const input = { channelId: formText(form, "channelId"), title: formText(form, "title"), body: String(form.get("body") ?? ""), imageUrl: formText(form, "imageUrl"), pollOptions: String(form.get("pollOptions") ?? ""), publishAt, postAs: formText(form, "postAs") };
      await asUser((tx) => scheduleTeamPost(tx, s, id, input));
      revalidatePath(path(sub, id));
      return { message: form.get("emailMembers") === "on" ? "Scheduled. Scheduled posts aren't emailed: once it's live, use Email members on the post." : "Scheduled. It goes live at that time." };
    }
    const postId = await asUser((tx) => createTeamPost(tx, s, id, { channelId: formText(form, "channelId"), title: formText(form, "title"), body: String(form.get("body") ?? ""), imageUrl: formText(form, "imageUrl"), pollOptions: String(form.get("pollOptions") ?? ""), postAs: formText(form, "postAs") }));
    revalidatePath(path(sub, id));
    if (form.get("emailMembers") !== "on") return { message: "Posted." };
    // The post stays even if the email can't go out; it can be emailed later from the post's card.
    const origin = await requestOrigin();
    try {
      const n = await asUser((tx) => announcePost(tx, sub, postId, origin));
      revalidatePath(path(sub, id));
      return { message: `Posted and emailing ${n} member${n === 1 ? "" : "s"}.` };
    } catch (error) {
      if (error instanceof UserFacingError) return { error: `Posted, but not emailed: ${error.message}` };
      throw error;
    }
  });
}

export async function postScheduledNowAction(sub: string, id: string, scheduledId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => postScheduledNow(tx, s, scheduledId));
    revalidatePath(path(sub, id));
    return { message: "Posted." };
  });
}

export async function deleteScheduledAction(sub: string, id: string, scheduledId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteScheduledPost(tx, sub, scheduledId));
    revalidatePath(path(sub, id));
    return { message: "Deleted." };
  });
}

export async function rescheduleAction(sub: string, id: string, scheduledId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => rescheduleTeamPost(tx, sub, scheduledId, formText(form, "publishAt")));
    revalidatePath(path(sub, id));
    return { message: "Moved." };
  });
}

export async function announceAction(sub: string, id: string, postId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const origin = await requestOrigin();
    const n = await asUser((tx) => announcePost(tx, sub, postId, origin));
    revalidatePath(path(sub, id));
    return { message: `Emailing ${n} member${n === 1 ? "" : "s"}. Track it under Broadcasts.` };
  });
}

/** Gives (or stops giving) access to this community through a product. */
export async function productGrantAction(sub: string, id: string, productId: string | null, _: ActionState, form?: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const target = productId ?? formText(form ?? new FormData(), "productId");
    if (!target) return { error: "Pick a product." };
    await asUser((tx) => setProductAccess(tx, sub, target, { communityId: productId ? null : id }));
    revalidatePath(path(sub, id));
    revalidatePath(`/s/${sub}/payments`);
    return { message: productId ? "Removed." : "Added. New buyers of that product get this group." };
  });
}

/** Deletes a post or comment from the moderation list on the Community page. */
export async function moderateAction(sub: string, kind: "post" | "comment", id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    if (kind === "post") await removeCommunityImage(await asUser((tx) => deletePost(tx, sub, id)), sub);
    else await asUser((tx) => deleteComment(tx, sub, id));
    revalidatePath(path(sub));
    return { message: "Deleted." };
  });
}

export async function pinAction(sub: string, id: string, postId: string, pinned: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => setPostPinned(tx, sub, postId, pinned));
    revalidatePath(path(sub, id));
  });
}

export async function pollClosedAction(sub: string, id: string, postId: string, closed: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => setPollClosed(tx, sub, postId, closed));
    revalidatePath(path(sub, id));
    return { message: closed ? "Poll closed." : "Poll open again." };
  });
}

export async function deletePostAction(sub: string, id: string, postId: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await scope(sub);
    // A member's uploaded image goes with the post (the file is removed with the server key once RLS allowed the delete).
    // Phase 2: its other images and files too, read (RLS) before the delete.
    const extra = await asUser((tx) => teamPostStoredFiles(tx, sub, postId)).catch(() => null);
    const image = await asUser((tx) => deletePost(tx, sub, postId));
    await removeCommunityImage(image, sub);
    if (extra) {
      for (const url of extra.images) if (url !== image) await removeCommunityImage(url, sub);
      await removeCommunityFiles(extra.files, sub);
    }
  });
  if (state?.error) return state;
  redirect(path(sub, id));
}

/** Moderators: take the image off a post and keep the text. */
export async function removePostImageAction(sub: string, id: string, postId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await removeCommunityImage(await asUser((tx) => removePostImage(tx, sub, postId)), sub);
    revalidatePath(`${path(sub, id)}/p/${postId}`);
    return { message: "Image removed." };
  });
}

/** A team comment on a post, or with `parentId` a reply under that comment. */
export async function teamCommentAction(sub: string, id: string, postId: string, parentId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const commentId = await asUser((tx) => addTeamComment(tx, s, postId, String(form.get("body") ?? ""), parentId, formText(form, "postAs")));
    revalidatePath(`${path(sub, id)}/p/${postId}`);
    // Email the member who wrote the post, or the comment answered (if they want it); a failed email never fails the comment.
    try {
      const origin = await requestOrigin();
      await withService(getDatabase(), (tx) => sendReplyNotice(tx, commentId, origin));
    } catch (error) {
      console.error("reply email failed", error);
    }
  });
}

/**
 * Owners and admins: who a team post, comment / reply or scheduled post is by (docs/COMMUNITY.md "Post as and
 * changing authors"). Only the author changes; nobody is notified and no points move. Logged in the activity log.
 */
export async function changeAuthorAction(sub: string, id: string, kind: AuthorKind, itemId: string, postId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const r = await asUser((tx) => changeCommunityAuthor(tx, sub, kind, itemId, formText(form, "toUserId")));
    revalidatePath(path(sub, id));
    if (postId) revalidatePath(`${path(sub, id)}/p/${postId}`);
    return { message: r.changed ? "Author changed." : "It's already by them." };
  });
}

/**
 * Owners and admins: moves everything one team member wrote to another, in the whole account or one community.
 * With `preview` it only counts.
 */
export async function transferPostsAction(sub: string, id: string, input: { fromUserId: string; toUserId: string; communityId: string | null; preview: boolean }): Promise<DataResult<TransferCounts>> {
  return runDataAction(async () => {
    await scope(sub);
    // A public endpoint: only plain strings, and anything but an explicit false only counts.
    const clean = {
      fromUserId: typeof input?.fromUserId === "string" ? input.fromUserId : "",
      toUserId: typeof input?.toUserId === "string" ? input.toUserId : "",
      communityId: typeof input?.communityId === "string" && input.communityId ? input.communityId : null,
      preview: input?.preview !== false,
    };
    const r = await asUser((tx) => transferCommunityPosts(tx, sub, clean));
    if (r.moved) {
      revalidatePath(path(sub));
      revalidatePath(path(sub, id));
    }
    return r;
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
    const email = formText(form, "email");
    await asUser((tx) => addMemberByEmail(tx, s, id, { email, name: formText(form, "name") }));
    revalidatePath(path(sub, id));
    if (form.get("invite") !== "on") return { message: "Member added. No email was sent: use \"Send sign-in link\" in the list when they're ready." };
    const r = await emailPortalLink(asUser, sub, email, { communityId: id }, { invite: true, origin: await requestOrigin() });
    return r.status === "sent" ? { message: r.message } : { error: r.message };
  });
}

/** "Preview" in the members list: the portal as this member sees the community, read only. */
export async function previewMemberAction(sub: string, id: string, contactId: string): Promise<void> {
  await scope(sub);
  const origin = await requestOrigin();
  // In the community's own portal (docs/MULTI-PORTAL.md).
  const portalId = (await asUser((tx) => communityPortalId(tx, sub, id))) ?? sub;
  redirect(await startPortalPreview(sub, contactId, `/community/${id}`, `${path(sub, id)}?tab=members`, origin.startsWith("https:"), portalId));
}

/** "Send sign-in link" in the members list: a fresh 24-hour link, the same one the portal's sign-in form sends. */
export async function memberLinkAction(sub: string, id: string, email: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const r = await emailPortalLink(asUser, sub, email, { communityId: id }, { invite: false, origin: await requestOrigin() });
    return r.status === "sent" ? { message: r.message } : { error: r.message };
  });
}

export async function setMemberAction(sub: string, id: string, memberId: string, status: "active" | "removed", _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => setMemberStatus(tx, sub, memberId, status));
    revalidatePath(path(sub, id));
  });
}

/** Makes a member a moderator of this community or group, or takes it away (docs/COMMUNITY.md "Roles and moderation"). */
export async function setModeratorAction(sub: string, id: string, contactId: string, on: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    await asUser((tx) => setCommunityRole(tx, s, id, [contactId], on ? "moderator" : null));
    revalidatePath(path(sub, id));
    return { message: on ? "They're a moderator here now. They moderate right in the member portal." : "They're not a moderator here any more." };
  });
}

export async function memberChatAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const on = form.get("memberChat") === "on";
    await asUser((tx) => setMemberChat(tx, sub, on));
    revalidatePath(path(sub, id));
    revalidatePath(`/s/${sub}/learning/settings`);
    return { message: on ? "Members can message each other." : "Member chat is off." };
  });
}

/** "Check members' posts first" (docs/COMMUNITY.md "Post approval"), per community or group. */
export async function postApprovalAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const on = form.get("postApproval") === "on";
    await asUser((tx) => setPostApproval(tx, sub, id, on));
    revalidatePath(path(sub, id));
    revalidatePath(`/s/${sub}/learning/settings`);
    return { message: on ? "Members' new posts now wait for approval." : "Members' posts go up straight away. Posts already waiting still need a decision." };
  });
}

export async function approvePostAction(sub: string, id: string, pendingId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => approvePendingPost(tx, sub, pendingId));
    revalidatePath(path(sub, id));
    return { message: "Approved. It's in the feed now." };
  });
}

export async function declinePostAction(sub: string, id: string, pendingId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    // A member's uploaded image goes too (removed with the server key once RLS allowed the delete).
    await removeCommunityImage(await asUser((tx) => declinePendingPost(tx, sub, pendingId)), sub);
    revalidatePath(path(sub, id));
    return { message: "Declined." };
  });
}

/** Who can join a group from the portal, and the questions they answer (docs/COMMUNITY.md "Joining groups"). */
export async function joinSettingsAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const mode = formText(form, "joinMode");
    await asUser((tx) => setJoinSettings(tx, sub, id, { mode, questions: String(form.get("joinQuestions") ?? "") }));
    revalidatePath(path(sub, id));
    return { message: mode === "open" ? "Members can join this group themselves." : mode === "request" ? "Members can ask to join; you approve them on Members." : "Only people you add, or who buy it, can join." };
  });
}

/** Invite links (docs/COURSES.md "Invite links"): make one, turn it off or on, or delete it (admins; RLS). */
export async function createInviteAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) =>
      createInvite(tx, sub, id, { label: formText(form, "label"), expiresOn: formText(form, "expiresOn"), maxUses: formText(form, "maxUses") }),
    );
    revalidatePath(path(sub, id));
    return { message: "Invite link made. Copy it below and share it." };
  });
}

export async function setInviteOffAction(sub: string, id: string, inviteId: string, off: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => updateInvite(tx, sub, inviteId, { off }));
    revalidatePath(path(sub, id));
    return { message: off ? "The link is off: nobody can join with it." : "The link works again." };
  });
}

export async function deleteInviteAction(sub: string, id: string, inviteId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteInvite(tx, sub, inviteId));
    revalidatePath(path(sub, id));
    return { message: "Invite link deleted. People who joined with it stay in." };
  });
}

export async function approveJoinAction(sub: string, id: string, requestId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    const target = await asUser(async (tx) => {
      const t = await joinRequestTarget(tx, sub, requestId);
      await approveJoinRequest(tx, sub, requestId);
      return t;
    });
    revalidatePath(path(sub, id));
    // From the About page (docs/COURSES.md "About page"): they had no access before, so they get a sign-in link.
    if (target?.kind === "general" && target.email) {
      const sent = await emailPortalLink(asUser, sub, target.email, { communityId: target.communityId }, { invite: true, origin: await requestOrigin() });
      return { message: `Approved. They're a member now. ${sent.message}` };
    }
    return { message: "Approved. They're a member now." };
  });
}

/** The portal's About page for signed-out visitors (docs/COURSES.md "About page"): on or off, and its text. */
export async function aboutPageAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    // The main community's own portal (docs/MULTI-PORTAL.md).
    const s = { ...(await scope(sub)), portalId: (await asUser((tx) => communityPortalId(tx, sub, id))) ?? sub };
    const on = form.get("aboutPage") === "on";
    await asUser((tx) => savePortalSettings(tx, s, { aboutPage: on, aboutText: String(form.get("aboutText") ?? "") }));
    revalidatePath(path(sub, id));
    return { message: on ? "The About page is on: signed-out visitors see it at the portal's address." : "The About page is off: signed-out visitors see only the sign-in form." };
  });
}

/** Onboarding in the portal (docs/COURSES.md "Onboarding"): the welcome pop-up, the guidelines and the first-week checklist. */
export async function onboardingAction(sub: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    // The main community's own portal (docs/MULTI-PORTAL.md).
    const s = { ...(await scope(sub)), portalId: (await asUser((tx) => communityPortalId(tx, sub, id))) ?? sub };
    const before = await asUser((tx) => getPortalSettings(tx, sub, s.portalId));
    const guidelines = String(form.get("guidelines") ?? "");
    const saved = await asUser((tx) =>
      savePortalSettings(tx, s, {
        welcomePopup: form.get("welcomePopup") === "on",
        welcomeTitle: String(form.get("welcomeTitle") ?? ""),
        welcomeText: String(form.get("welcomeText") ?? ""),
        guidelines,
        checklist: form.get("checklist") === "on",
      }),
    );
    revalidatePath(path(sub, id));
    const changed = before.guidelines !== null && saved.guidelines !== null && before.guidelines !== saved.guidelines;
    return { message: changed ? "Saved. The guidelines changed, so members accept them again next time they open the portal." : "Saved." };
  });
}

export async function declineJoinAction(sub: string, id: string, requestId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => declineJoinRequest(tx, sub, requestId));
    revalidatePath(path(sub, id));
    return { message: "Declined." };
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

export async function saveEventAction(sub: string, communityId: string, eventId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    // The link in reminder emails points back here (scheme and host only).
    const origin = new URL(await requestOrigin()).origin;
    await asUser((tx) =>
      saveCommunityEvent(tx, s, communityId, {
        id: eventId ?? undefined,
        title: formText(form, "title"),
        description: formText(form, "description"),
        startsAt: formText(form, "startsAt"),
        durationMinutes: Number(formText(form, "durationMinutes")),
        location: formText(form, "location"),
        reminders: form.getAll("reminders").map(String).filter((v): v is "1d" | "1h" => v === "1d" || v === "1h"),
        origin,
        // Repeating events (docs/COMMUNITY.md "Repeating events"); "" turns repeating off.
        repeat: ((v) => (EVENT_REPEATS as readonly string[]).includes(v) ? (v as EventRepeat) : "")(formText(form, "repeat")),
        repeatUntil: formText(form, "repeatUntil"),
        rsvpEnabled: form.get("rsvpEnabled") === "on",
      }),
    );
    revalidatePath(path(sub, communityId));
    return { message: eventId ? "Event saved." : "Event added. Members see it on the Calendar tab." };
  });
}

/** Skips one date of a repeating event, or brings it back. */
export async function skipEventDateAction(sub: string, communityId: string, eventId: string, date: string, skip: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => setEventDateSkipped(tx, sub, eventId, date, skip));
    revalidatePath(path(sub, communityId));
  });
}

export async function deleteEventAction(sub: string, communityId: string, eventId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteCommunityEvent(tx, sub, eventId));
    revalidatePath(path(sub, communityId));
  });
}
