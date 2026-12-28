"use server";

import {
  studentTickJourneyStep,
  muteChannel,
  ASSIGNMENT_FILE_MAX_BYTES,
  ASSIGNMENT_MAX_FILES,
  assignmentFilePath,
  assignmentFileStore,
  assignmentUploadKind,
  findAssignmentFile,
  finishAssignmentUpload,
  ownAssignmentPath,
  removeAssignmentFiles,
  studentLesson,
  toggleCommentLike,
  addMemberComment,
  addStudentLessonComment,
  blockMember,
  avatarImagePath,
  communityImagePath,
  communityImageStore,
  compressAvatarImage,
  compressCommunityImage,
  deleteOwn,
  deleteOwnPendingPost,
  deleteOwnPost,
  editOwnComment,
  editOwnPost,
  followPost,
  MAX_COMMUNITY_IMAGE_BYTES,
  removeCommunityImage,
  replyMemberComment,
  deleteStudentLessonComment,
  moderatorClosePoll,
  moderatorDecideJoin,
  moderatorDecidePost,
  moderatorDeleteComment,
  moderatorDeletePost,
  moderatorPin,
  portalInvite,
  portalInviteJoin,
  portalJoin,
  processPlanChange,
  processSubscriptionCancel,
  saveStudentAvatar,
  saveStudentLocation,
  saveStudentAbout,
  saveStudentProfile,
  sendChatNotice,
  sendReplyNotice,
  sendStudentChat,
  sendStudentCode,
  sendRoutedOtp,
  sendStudentLink,
  checkPortalCode,
  clientIp,
  issuePortalCode,
  portalIssueMessage,
  portalLoginCode,
  portalLoginEmail,
  portalLoginPhone,
  portalVerifyMessage,
  safePortalNext,
  studentSignedIn,
  saveVideoPosition,
  setLessonDone,
  submitAssignment,
  submitMemberPost,
  submitQuiz,
  studentCancelSubscription,
  studentCancelJoin,
  studentChangePlan,
  studentInviteJoin,
  studentJoinGroup,
  studentOnboardingDone,
  studentUnlockCourse,
  toggleLike,
  votePoll,
  UserFacingError, studentSaveNotifyUnlocks } from "@asr/core";
import type { AssignmentFile, QuizResult } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { requestOrigin, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { readBoardCard } from "./_ui/board-data";
import { nameBadgesFor } from "./_ui/name-badges";
import { portalBase, portalCookiePaths, portalHome, portalIdOf } from "@/lib/portal-base";
import { cleanUpPostFiles, storedPostFiles } from "./_ui/feed/cleanup";
import { appUserId } from "@/lib/team-portal";
import { otpService, whatsAppCodesOffered } from "@/lib/whatsapp-otp";
import { currentStudent, LEARN_COOKIE, LEARN_PREVIEW_BACK_COOKIE, LEARN_PREVIEW_COOKIE, LEARN_SIGNED_OUT_COOKIE, openStudentSession, portalService, portalTx, portalViewer } from "@/lib/learn";

const recent = new Map<string, number[]>();

export async function requestLinkAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const email = String(form.get("email") ?? "").trim();
  const ip = ((await headers()).get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  const key = `${subAccountId}:${ip}`;
  const hits = (recent.get(key) ?? []).filter((t) => Date.now() - t < 600_000);
  if (hits.length >= 5) return { error: "Too many requests. Please try again in a few minutes." };
  recent.set(key, [...hits, Date.now()]);
  if (recent.size > 5000) recent.clear();
  try {
    const origin = await requestOrigin();
    const next = String(form.get("next") ?? "") || null;
    // This portal's members get a link; someone in the account without access to it, a "no access yet" email.
    const portalId = await portalIdOf(subAccountId);
    await portalService((tx) => sendStudentLink(tx, subAccountId, email, origin, {}, { next, portalId, noAccess: true }));
  } catch (error) {
    console.error("student link failed", error);
  }
  return { ok: true, message: "If that email has access, a sign-in link is on its way. Check your inbox (and spam)." };
}

/**
 * Sends a 6-digit sign-in code (docs/COURSES.md "Signing in"), the portal's counterpart of /login's codes. The answer never
 * says whether the email is a member's: a code is recorded either way (same limits), and the email goes out after the
 * reply, so timing doesn't tell either.
 */
export async function sendPortalCodeAction(subAccountId: string, input: { email: string }): Promise<DataResult<{ email: string }>> {
  return runDataAction(async () => {
    const email = portalLoginEmail(String(input?.email ?? ""));
    const scope = { subAccountId, portalId: await portalIdOf(subAccountId) };
    const ip = clientIp(await headers());
    const issued = await withService(getDatabase(), (tx) => issuePortalCode(tx, scope, { email, ip }));
    const refused = portalIssueMessage(issued);
    if (refused) throw new UserFacingError(refused);
    const origin = await requestOrigin();
    after(async () => {
      try {
        const sent = await withService(getDatabase(), (tx) => sendStudentCode(tx, scope, { email, code: issued.code, origin }));
        if (sent === "failed") console.error("portal sign-in code not sent", subAccountId);
      } catch (error) {
        console.error("portal sign-in code not sent", error instanceof Error ? error.message.slice(0, 300) : error);
      }
    });
    return { email };
  }, "sendPortalCode");
}

/**
 * The same on WhatsApp (docs/COURSES.md "WhatsApp codes"): from the
 * agency's own number when it has one ready, else ASR's, like /login's. Only a member with
 * that number gets a message, after the reply; anyone else gets the same answer and nothing is sent.
 */
export async function sendPortalWhatsAppCodeAction(subAccountId: string, input: { phone: string; country?: string }): Promise<DataResult<{ phone: string }>> {
  return runDataAction(async () => {
    const phone = portalLoginPhone(input?.phone, input?.country, undefined, await whatsAppCodesOffered({ subAccountId }));
    const scope = { subAccountId, portalId: await portalIdOf(subAccountId) };
    const ip = clientIp(await headers());
    const issued = await withService(getDatabase(), (tx) => issuePortalCode(tx, scope, { phone, ip }));
    const refused = portalIssueMessage(issued);
    if (refused) throw new UserFacingError(refused);
    const code = issued.code;
    after(async () => {
      if (!code) return;
      try {
        await sendRoutedOtp(otpService, { subAccountId }, phone, code);
      } catch (error) {
        console.error("portal sign-in code not sent on WhatsApp", subAccountId, error instanceof Error ? error.message.slice(0, 300) : error);
      }
    });
    return { phone };
  }, "sendPortalWhatsAppCode");
}

/**
 * Checks the code and, when it's right, opens the same 30-day session as a sign-in link, for this portal only. `next`: the
 * share link they opened signed out (a path inside the portal, checked again here).
 */
export async function verifyPortalCodeAction(subAccountId: string, input: { email?: string; phone?: string; code: string; next?: string | null }): Promise<DataResult<{ next: string }>> {
  return runDataAction(async () => {
    // The number comes back in E.164 from the send step.
    const id = input?.phone ? { phone: portalLoginPhone(input.phone, null, undefined, await whatsAppCodesOffered({ subAccountId })) } : { email: portalLoginEmail(String(input?.email ?? "")) };
    const code = portalLoginCode(String(input?.code ?? ""));
    const portalId = await portalIdOf(subAccountId);
    // Thrown only after the transaction, so a wrong try is counted.
    const r = await withService(getDatabase(), (tx) => checkPortalCode(tx, { subAccountId, portalId }, { ...id, code }));
    const contactId = r.contactId;
    if (r.status !== "ok" || !contactId) throw new UserFacingError(portalVerifyMessage(r));
    // "Signed in to the student portal" automations; a failure here never blocks the sign-in.
    await portalService((tx) => studentSignedIn(tx, subAccountId, contactId)).catch((e) => console.error("student sign-in automations", e));
    const base = await portalBase(subAccountId);
    openStudentSession(await cookies(), { portalId, base, contactId, secure: (await requestOrigin()).startsWith("https:") });
    const next = safePortalNext(input?.next);
    return { next: next ? `${base}${next}` : portalHome(base) };
  }, "verifyPortalCode");
}

/**
 * Joining the main community from the About page (docs/COURSES.md "About page"). Rate limited like the sign-in form;
 * a hidden "website" field catches simple bots. "joined" and "member" both get a sign-in link and the same words, so
 * the form never tells who already has access.
 */
export async function joinCommunityAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  if (String(form.get("website") ?? "")) return { ok: true, message: "Thanks! Check your inbox." };
  const ip = ((await headers()).get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  const key = `join:${subAccountId}:${ip}`;
  const hits = (recent.get(key) ?? []).filter((t) => Date.now() - t < 600_000);
  if (hits.length >= 5) return { error: "Too many tries. Please try again in a few minutes." };
  recent.set(key, [...hits, Date.now()]);
  if (recent.size > 5000) recent.clear();
  const email = String(form.get("email") ?? "");
  try {
    const outcome = await portalService((tx) =>
      portalJoin(tx, subAccountId, {
        firstName: String(form.get("firstName") ?? ""),
        lastName: String(form.get("lastName") ?? ""),
        email,
        answers: [0, 1, 2].map((i) => form.get(`answer${i}`)).filter((v): v is string => typeof v === "string"),
      }),
    );
    if (outcome === "joined" || outcome === "member") {
      const origin = await requestOrigin();
      const portalId = await portalIdOf(subAccountId);
      await portalService((tx) => sendStudentLink(tx, subAccountId, email, origin, {}, { portalId })).catch((error) => console.error("join link failed", error));
      return { ok: true, message: "You're in. We've emailed you a sign-in link: check your inbox (and spam)." };
    }
    if (outcome === "requested" || outcome === "pending") return { ok: true, message: "Thanks! Your request is with the team. Once they approve it, we'll email you a sign-in link." };
    return { error: "Joining isn't open right now. If you already have access, sign in below." };
  } catch (error) {
    if (error instanceof UserFacingError) return { error: error.message };
    console.error("portal join failed", error);
    return { error: "Couldn't join just now. Please try again." };
  }
}

/** Where an invite link's space lives in the portal: the community home, or the group's page. */
function inviteSpacePath(invite: { kind: "general" | "group"; communityId: string }) {
  return invite.kind === "general" ? "/" : `/groups/${invite.communityId}`;
}

/**
 * A signed-out visitor joins by an invite link (docs/COURSES.md "Invite links"): rate limited, with the honeypot like
 * the About page's form. "joined" and "member" both get a sign-in link that opens the space, and the same words.
 */
export async function inviteJoinAction(subAccountId: string, token: string, _: ActionState, form: FormData): Promise<ActionState> {
  if (String(form.get("website") ?? "")) return { ok: true, message: "Thanks! Check your inbox." };
  const ip = ((await headers()).get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  const key = `invite:${subAccountId}:${ip}`;
  const hits = (recent.get(key) ?? []).filter((t) => Date.now() - t < 600_000);
  if (hits.length >= 5) return { error: "Too many tries. Please try again in a few minutes." };
  recent.set(key, [...hits, Date.now()]);
  if (recent.size > 5000) recent.clear();
  const email = String(form.get("email") ?? "");
  try {
    // Only this portal's invite links (app.portal_invite keeps to it, docs/MULTI-PORTAL.md).
    const { outcome, invite } = await portalService(async (tx) => {
      const found = await portalInvite(tx, subAccountId, token);
      const joined = found
        ? await portalInviteJoin(tx, subAccountId, token, {
            firstName: String(form.get("firstName") ?? ""),
            lastName: String(form.get("lastName") ?? ""),
            email,
          })
        : null;
      return { invite: found, outcome: joined };
    });
    if ((outcome === "joined" || outcome === "member") && invite) {
      const origin = await requestOrigin();
      const next = inviteSpacePath(invite);
      const portalId = await portalIdOf(subAccountId);
      await portalService((tx) => sendStudentLink(tx, subAccountId, email, origin, {}, { next: next === "/" ? null : next, portalId })).catch((error) => console.error("invite link email failed", error));
      return { ok: true, message: "You're in. We've emailed you a sign-in link: check your inbox (and spam)." };
    }
    if (outcome === "closed") return { error: "We couldn't add you with this link. Please contact the business if you think that's wrong." };
    return { error: "This invite link no longer works." };
  } catch (error) {
    if (error instanceof UserFacingError) return { error: error.message };
    console.error("invite join failed", error);
    return { error: "Couldn't join just now. Please try again." };
  }
}

/** A signed-in member joins by an invite link, then lands in the space. */
export async function memberInviteJoinAction(subAccountId: string, token: string, _: ActionState): Promise<ActionState> {
  const contactId = await member(subAccountId);
  let path: string;
  try {
    const result = await portalService(async (tx) => {
      const invite = await portalInvite(tx, subAccountId, token);
      const outcome = await studentInviteJoin(tx, subAccountId, contactId, token);
      return { invite, outcome };
    });
    if (result.outcome === "closed") return { error: "You can't join this space with this link. Please contact the business if you think that's wrong." };
    if (result.outcome === "invalid" || !result.invite) return { error: "This invite link no longer works." };
    path = inviteSpacePath(result.invite);
  } catch (error) {
    console.error("member invite join failed", error);
    return { error: "Couldn't join just now. Please try again." };
  }
  revalidatePath(`/learn/${subAccountId}`, "layout");
  const base = await portalBase(subAccountId);
  redirect(path === "/" ? portalHome(base) : `${base}${path}`);
}

export async function setLessonDoneAction(subAccountId: string, courseId: string, lessonId: string, done: boolean): Promise<void> {
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(portalHome(await portalBase(subAccountId)));
  await portalService((tx) => setLessonDone(tx, subAccountId, contactId, lessonId, done));
  revalidatePath(`/learn/${subAccountId}/c/${courseId}`);
}

/** Saves where the signed-in student is in a lesson's video, so it picks up there next time. */
export async function saveVideoPositionAction(subAccountId: string, lessonId: string, position: number, duration: number | null): Promise<void> {
  const contactId = await currentStudent(subAccountId);
  if (!contactId) return;
  await portalService((tx) => saveVideoPosition(tx, subAccountId, contactId, lessonId, position, duration));
}

/** Grades the lesson's quiz for the signed-in student; passing completes the lesson. */
export async function submitQuizAction(
  subAccountId: string,
  courseId: string,
  lessonId: string,
  answers: Record<string, number[]>,
): Promise<{ result: QuizResult } | { error: string }> {
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(portalHome(await portalBase(subAccountId)));
  try {
    const result = await portalService((tx) => submitQuiz(tx, subAccountId, contactId, lessonId, answers));
    if (!result) return { error: "This quiz isn't available." };
    revalidatePath(`/learn/${subAccountId}/c/${courseId}`);
    return { result };
  } catch (error) {
    if (error instanceof UserFacingError) return { error: error.message };
    console.error("quiz submit failed", error);
    return { error: "Couldn't check your answers. Please try again." };
  }
}

/** The student's own read of the lesson's assignment, when it takes files (signed session). */
async function assignmentWithFiles(subAccountId: string, contactId: string, lessonId: string) {
  const lesson = await portalService((tx) => studentLesson(tx, subAccountId, contactId, lessonId));
  const assignment = lesson?.assignment;
  if (!assignment) throw new UserFacingError("This assignment isn't available.");
  if (!assignment.files) throw new UserFacingError("This assignment takes a written answer only.");
  if (assignment.submission && assignment.submission.status !== "changes") throw new UserFacingError("Your answer can be changed once the team asks for changes.");
  return assignment;
}

/**
 * One-time upload addresses for files the student attaches to an assignment answer (portal students have no Supabase
 * session, and requests on Vercel stop at 4.5 MB): only for the signed-in student, when the lesson takes files, up to
 * 3 files of up to 10 MB, in their own folder. The files are checked when the answer is handed in.
 */
export async function startAssignmentUploadAction(
  subAccountId: string,
  lessonId: string,
  chosen: { name: string; size: number }[],
): Promise<{ uploads: { path: string; url: string; contentType: string }[] } | { error: string }> {
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(portalHome(await portalBase(subAccountId)));
  try {
    if (!Array.isArray(chosen) || chosen.length === 0) return { uploads: [] };
    if (chosen.length > ASSIGNMENT_MAX_FILES) return { error: "Attach up to 3 files." };
    await assignmentWithFiles(subAccountId, contactId, lessonId);
    const store = assignmentFileStore();
    const uploads = [];
    for (const file of chosen) {
      const name = String(file?.name ?? "");
      const kind = assignmentUploadKind(name);
      if (!kind) return { error: `"${name}" can't be attached. Attach a PDF, Word, Excel or PowerPoint file, or a photo.` };
      if (!(Number(file.size) > 0)) return { error: `"${name}" is empty.` };
      if (Number(file.size) > ASSIGNMENT_FILE_MAX_BYTES) return { error: `"${name}" is over 10 MB. Files can be up to 10 MB each.` };
      const path = assignmentFilePath(subAccountId, contactId, kind.ext);
      uploads.push({ path, url: await store.uploadUrl(path), contentType: kind.contentType });
    }
    return { uploads };
  } catch (error) {
    if (error instanceof UserFacingError) return { error: error.message };
    console.error("assignment upload start failed", error);
    return { error: "Couldn't start the upload. Please try again." };
  }
}

/**
 * Hands in the signed-in student's answer to the lesson's assignment (again only after the team asked for changes),
 * with files when the lesson takes them: earlier files they kept (`keep`, paths of their current answer) and files
 * they just uploaded (`uploaded`, from startAssignmentUploadAction), each read back and checked by its bytes. New
 * files are removed again if the hand-in is refused, and files the answer dropped once it's saved.
 */
export async function submitAssignmentAction(
  subAccountId: string,
  courseId: string,
  lessonId: string,
  input: { answer: string; keep?: string[]; uploaded?: { path: string; name: string }[] },
): Promise<{ ok: true } | { error: string }> {
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(portalHome(await portalBase(subAccountId)));
  const keep = Array.isArray(input?.keep) ? input.keep.map(String) : [];
  const uploaded = (Array.isArray(input?.uploaded) ? input.uploaded : []).map((u) => ({ path: String(u?.path ?? ""), name: String(u?.name ?? "") }));
  const store = assignmentFileStore();
  const fresh = uploaded.map((u) => u.path).filter((path) => ownAssignmentPath(path, subAccountId, contactId));
  const stored: string[] = [];
  try {
    let files: AssignmentFile[] = [];
    if (keep.length || uploaded.length) {
      const assignment = await assignmentWithFiles(subAccountId, contactId, lessonId);
      const kept = keep.map((path) => findAssignmentFile(assignment.submission?.files, path)).filter((f): f is AssignmentFile => !!f);
      if (kept.length + uploaded.length > ASSIGNMENT_MAX_FILES) throw new UserFacingError("Attach up to 3 files.");
      files = kept;
      for (const u of uploaded) {
        const file = await finishAssignmentUpload(store, subAccountId, contactId, u.path, u.name);
        stored.push(file.path);
        files.push(file);
      }
    }
    const result = await portalService((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, String(input?.answer ?? ""), files));
    if (!result) throw new UserFacingError("This assignment isn't available.");
    await removeAssignmentFiles(result.removed, store);
    revalidatePath(`/learn/${subAccountId}/c/${courseId}`);
    return { ok: true };
  } catch (error) {
    await removeAssignmentFiles([...new Set([...fresh, ...stored])], store);
    if (error instanceof UserFacingError) return { error: error.message };
    const issue = (error as { issues?: { message: string }[] }).issues?.[0];
    if (issue) return { error: issue.message };
    console.error("assignment submit failed", error);
    return { error: "Couldn't hand in your answer. Please try again." };
  }
}

/** A student's comment (or reply) under a lesson. */
export async function addLessonCommentAction(subAccountId: string, courseId: string, lessonId: string, parentId: string | null, body: string): Promise<{ ok: true } | { error: string }> {
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(portalHome(await portalBase(subAccountId)));
  try {
    const id = await portalService((tx) => addStudentLessonComment(tx, subAccountId, contactId, lessonId, parentId, body));
    if (!id) return { error: "Comments aren't open on this lesson." };
    revalidatePath(`/learn/${subAccountId}/c/${courseId}`);
    return { ok: true };
  } catch (error) {
    if (error instanceof UserFacingError) return { error: error.message };
    if ((error as { name?: string }).name === "ZodError") return { error: (error as { issues?: { message: string }[] }).issues?.[0]?.message ?? "Check your comment." };
    console.error("lesson comment failed", error);
    return { error: "Couldn't post your comment. Please try again." };
  }
}

export async function deleteLessonCommentAction(subAccountId: string, courseId: string, commentId: string): Promise<{ ok: boolean }> {
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(portalHome(await portalBase(subAccountId)));
  const ok = await portalService((tx) => deleteStudentLessonComment(tx, subAccountId, contactId, commentId));
  revalidatePath(`/learn/${subAccountId}/c/${courseId}`);
  return { ok };
}

/** Ends a team member's "Preview as member" and goes back to where they started it in the app. */
export async function exitPreviewAction(subAccountId: string): Promise<void> {
  const jar = await cookies();
  const back = jar.get(LEARN_PREVIEW_BACK_COOKIE)?.value ?? "";
  for (const path of portalCookiePaths(await portalIdOf(subAccountId), await portalBase(subAccountId))) {
    jar.delete({ name: LEARN_PREVIEW_COOKIE, path });
    jar.delete({ name: LEARN_PREVIEW_BACK_COOKIE, path });
  }
  // Started inside the portal (the header's Preview as member): back to that page, of this portal only.
  const here = await portalBase(subAccountId);
  if (here && (back === here || back === `${here}/leaderboard`)) redirect(back);
  redirect(/^\/s\/[0-9a-f-]{36}\/learning(\/(courses|community|members)(\/[0-9a-f-]{36})?)?(\?tab=[a-z]+)?$/i.test(back) && back.startsWith(`/s/${subAccountId}/`) ? back : `/s/${subAccountId}/learning/courses`);
}

export async function signOutAction(subAccountId: string): Promise<void> {
  const base = await portalBase(subAccountId);
  // The session cookie is for the whole portal domain there (the access route), else for /learn/<slug or account>.
  const jar = await cookies();
  // Who signed out (their app login, when there is one), so someone else signing in to the app here isn't held back.
  const who = (await appUserId()) ?? "1";
  for (const path of portalCookiePaths(await portalIdOf(subAccountId), base)) {
    jar.delete({ name: LEARN_COOKIE, path });
    // The sign-in page doesn't sign a team member straight back in with their app login, now or on a later portal link,
    // until they sign in again (open-portal and the sign-in link remove it).
    jar.set(LEARN_SIGNED_OUT_COOKIE, who, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path, maxAge: 30 * 24 * 3600 });
  }
  redirect(portalHome(base, "?signedout=1"));
}

async function member(subAccountId: string) {
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(portalHome(await portalBase(subAccountId)));
  return contactId;
}

/**
 * The member closed the welcome pop-up, accepted the guidelines or hid the checklist (docs/COURSES.md "Onboarding"). In
 * a team member's preview there's no student session: nothing is saved, and the pop-up just closes on their screen.
 */
export async function onboardingDoneAction(subAccountId: string, what: "welcome" | "guidelines" | "checklist"): Promise<void> {
  if (!["welcome", "guidelines", "checklist"].includes(what)) return;
  const contactId = await currentStudent(subAccountId);
  if (!contactId) return;
  await portalService((tx) => studentOnboardingDone(tx, subAccountId, contactId, what));
  revalidatePath(`/learn/${subAccountId}`, "layout");
}

export async function memberPostAction(subAccountId: string, communityId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const contactId = await member(subAccountId);
  // An attached image: checked (images only, up to 5 MB), compressed and stored by the server, since
  // portal members have no Supabase session (CLAUDE.md exception). It's removed again if the post fails.
  const file = form.get("image");
  let imageUrl: string | null = null;
  const store = communityImageStore();
  try {
    if (file instanceof File && file.size > 0) {
      if (file.size > MAX_COMMUNITY_IMAGE_BYTES) return { error: "Images can be up to 5 MB." };
      const { data } = await compressCommunityImage(Buffer.from(await file.arrayBuffer()));
      imageUrl = await store.put(communityImagePath(subAccountId, contactId), data);
    }
    const posted = await portalService((tx) =>
      submitMemberPost(tx, subAccountId, contactId, { channelId: String(form.get("channelId") ?? ""), title: String(form.get("title") ?? ""), body: String(form.get("body") ?? ""), imageUrl }),
    );
    if (posted.pending) {
      revalidatePath(`/learn/${subAccountId}`, "layout");
      return { ok: true, at: Date.now(), message: "Sent. The team checks posts here first: it shows up once they approve it." };
    }
  } catch (error) {
    if (imageUrl) await removeCommunityImage(imageUrl, subAccountId, store);
    if (!(error instanceof UserFacingError)) console.error("member post failed", error);
    return { error: error instanceof UserFacingError ? error.message : "Couldn't post. Please try again." };
  }
  revalidatePath(`/learn/${subAccountId}`, "layout");
  return { ok: true, at: Date.now() };
}

export async function memberCommentAction(subAccountId: string, communityId: string, postId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const contactId = await member(subAccountId);
  try {
    const commentId = await portalService((tx) => addMemberComment(tx, subAccountId, contactId, postId, String(form.get("body") ?? "")));
    await notifyReply(commentId);
  } catch (error) {
    return { error: error instanceof UserFacingError ? error.message : "Couldn't comment. Please try again." };
  }
  revalidatePath(`/learn/${subAccountId}`, "layout");
  return { ok: true, at: Date.now() };
}

/** A member replies to a comment (docs/COMMUNITY.md "Replies to comments"); the comment's author gets the reply email. */
export async function memberReplyAction(subAccountId: string, commentId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const contactId = await member(subAccountId);
  try {
    const replyId = await portalService((tx) => replyMemberComment(tx, subAccountId, contactId, commentId, String(form.get("body") ?? "")));
    await notifyReply(replyId);
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("member reply failed", error);
    return { error: error instanceof UserFacingError ? error.message : "Couldn't reply. Please try again." };
  }
  revalidatePath(`/learn/${subAccountId}`, "layout");
  return { ok: true, at: Date.now() };
}

/** A member follows a post (new comments come to their bell) or stops (docs/COMMUNITY.md "Following posts"). */
export async function followPostAction(subAccountId: string, postId: string, follow: boolean) {
  const contactId = await member(subAccountId);
  await portalService((tx) => followPost(tx, subAccountId, contactId, postId, follow));
  revalidatePath(`/learn/${subAccountId}`, "layout");
}

/** A member edits the title and text of their own post (docs/COMMUNITY.md "Editing your posts and comments"). */
export async function editOwnPostAction(subAccountId: string, postId: string, hasImage: boolean, _: ActionState, form: FormData): Promise<ActionState> {
  const contactId = await member(subAccountId);
  try {
    await portalService((tx) =>
      editOwnPost(tx, subAccountId, contactId, postId, { title: String(form.get("title") ?? ""), body: String(form.get("body") ?? ""), hasImage }),
    );
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("edit post failed", error);
    return { error: error instanceof UserFacingError ? error.message : "Couldn't save. Please try again." };
  }
  revalidatePath(`/learn/${subAccountId}`, "layout");
  return { ok: true, at: Date.now() };
}

/** A member edits their own comment. */
export async function editOwnCommentAction(subAccountId: string, commentId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const contactId = await member(subAccountId);
  try {
    await portalService((tx) => editOwnComment(tx, subAccountId, contactId, commentId, String(form.get("body") ?? "")));
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("edit comment failed", error);
    return { error: error instanceof UserFacingError ? error.message : "Couldn't save. Please try again." };
  }
  revalidatePath(`/learn/${subAccountId}`, "layout");
  return { ok: true, at: Date.now() };
}

/** Emails the post's author about a reply (if they want it). A failed email never fails the comment. */
async function notifyReply(commentId: string) {
  try {
    const origin = await requestOrigin();
    await portalService((tx) => sendReplyNotice(tx, commentId, origin));
  } catch (error) {
    console.error("reply email failed", error);
  }
}

export async function saveProfileAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const contactId = await member(subAccountId);
  return runAction(async () => {
    await portalService(async (tx) => {
      // Headline and links first (1162): a link that isn't a web address stops the save with its own message.
      const about = await saveStudentAbout(tx, subAccountId, contactId, {
        headline: String(form.get("headline") ?? ""),
        links: form.getAll("links").map(String),
      });
      await saveStudentProfile(tx, subAccountId, contactId, {
        bio: String(form.get("bio") ?? ""),
        link: about.links[0] ?? "",
        notifyReplies: form.get("notifyReplies") === "on",
        notifyAnnouncements: form.get("notifyAnnouncements") === "on",
      });
      await studentSaveNotifyUnlocks(tx, subAccountId, contactId, form.get("notifyUnlocks") === "on");
      await saveStudentLocation(tx, subAccountId, contactId, String(form.get("location") ?? ""));
    });
    revalidatePath(`/learn/${subAccountId}`, "layout");
    return { message: "Saved." };
  }, "saveMemberProfile");
}

/**
 * The member's profile photo (docs/COMMUNITY.md "Members tab"): checked (images only, up to 5 MB), cropped to a 400 px
 * WebP square and stored by the server, since portal members have no Supabase session (CLAUDE.md exception). The photo
 * it replaces is removed; so is the new one if saving it is refused. "remove" takes the photo off.
 */
export async function saveAvatarAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const contactId = await member(subAccountId);
  const store = communityImageStore(process.env, fetch, "Photo uploads aren't set up yet.");
  const remove = form.get("remove") === "1";
  const file = form.get("photo");
  if (!remove && !(file instanceof File && file.size > 0)) return { error: "Choose a photo." };
  if (file instanceof File && file.size > MAX_COMMUNITY_IMAGE_BYTES) return { error: "Photos can be up to 5 MB." };
  let url: string | null = null;
  try {
    if (!remove && file instanceof File) {
      const data = await compressAvatarImage(Buffer.from(await file.arrayBuffer()));
      url = await store.put(avatarImagePath(subAccountId, contactId), data);
    }
    const previous = await portalService((tx) => saveStudentAvatar(tx, subAccountId, contactId, url));
    if (previous && previous !== url) await removeCommunityImage(previous, subAccountId, store);
  } catch (error) {
    if (url) await removeCommunityImage(url, subAccountId, store);
    if (!(error instanceof UserFacingError)) console.error("avatar upload failed", error);
    return { error: error instanceof UserFacingError ? error.message : "Couldn't save your photo. Please try again." };
  }
  revalidatePath(`/learn/${subAccountId}`, "layout");
  return { ok: true, at: Date.now(), message: remove ? "Photo removed." : "Photo saved." };
}

export async function likeAction(subAccountId: string, communityId: string, postId: string): Promise<void> {
  const contactId = await member(subAccountId);
  await portalService((tx) => toggleLike(tx, subAccountId, contactId, postId));
  revalidatePath(`/learn/${subAccountId}`, "layout");
}

/** A member likes a comment, or takes the like back (docs/COMMUNITY.md "Likes on comments"). */
export async function commentLikeAction(subAccountId: string, commentId: string): Promise<void> {
  const contactId = await member(subAccountId);
  await portalService((tx) => toggleCommentLike(tx, subAccountId, contactId, commentId));
  revalidatePath(`/learn/${subAccountId}`, "layout");
}

/** A member's vote on a team post's poll (choice null takes it back). A closed or removed poll just shows as it is. */
export async function pollVoteAction(subAccountId: string, communityId: string, postId: string, choice: number | null): Promise<void> {
  const contactId = await member(subAccountId);
  try {
    await portalService((tx) => votePoll(tx, subAccountId, contactId, postId, choice));
  } catch (error) {
    if (!(error instanceof UserFacingError)) throw error;
  }
  revalidatePath(`/learn/${subAccountId}`, "layout");
}

/** A member who has reached a course's community level opens it (docs/COURSES.md "Unlock at a level"). */
export async function unlockCourseAction(subAccountId: string, courseId: string): Promise<void> {
  const contactId = await member(subAccountId);
  const result = await portalService((tx) => studentUnlockCourse(tx, subAccountId, contactId, courseId));
  revalidatePath(`/learn/${subAccountId}`, "layout");
  redirect(`${await portalBase(subAccountId)}/c/${courseId}${result === "unlocked" ? "?unlocked=1" : ""}`);
}

export async function deleteOwnAction(subAccountId: string, communityId: string, kind: "post" | "comment", id: string, postId: string): Promise<void> {
  const contactId = await member(subAccountId);
  if (kind === "post") {
    const extra = await storedPostFiles(subAccountId, contactId, "post", id); // Phase 2: all its images and files
    const image = await portalService((tx) => deleteOwnPost(tx, subAccountId, contactId, id));
    await removeCommunityImage(image, subAccountId);
    if (image !== null) await cleanUpPostFiles(subAccountId, extra);
  } else await portalService((tx) => deleteOwn(tx, subAccountId, contactId, kind, id));
  // Before the redirect (which throws): otherwise the feed it lands on still shows the post.
  revalidatePath(`/learn/${subAccountId}`, "layout");
  if (kind === "post") redirect(`${await portalBase(subAccountId)}/community/${communityId}`);
}

/** Joins an open group, or asks to join one by request (docs/COMMUNITY.md "Joining groups"). */
export async function joinGroupAction(subAccountId: string, communityId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const contactId = await member(subAccountId);
  const answers = [0, 1, 2].map((i) => String(form.get(`answer${i}`) ?? ""));
  try {
    const result = await portalService((tx) => studentJoinGroup(tx, subAccountId, contactId, communityId, answers));
    revalidatePath(`/learn/${subAccountId}`, "layout");
    if (result === "requested" || result === "pending") return { ok: true, at: Date.now(), message: "Request sent. You'll get in once the team approves it." };
    return { ok: true, at: Date.now(), message: "You're in! Welcome to the group." };
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("join group failed", error);
    return { error: error instanceof UserFacingError ? error.message : "Couldn't join. Please try again." };
  }
}

export async function cancelJoinAction(subAccountId: string, communityId: string): Promise<void> {
  const contactId = await member(subAccountId);
  await portalService((tx) => studentCancelJoin(tx, subAccountId, contactId, communityId));
  revalidatePath(`/learn/${subAccountId}`, "layout");
}

/** A member deletes their own post that's still waiting for approval (docs/COMMUNITY.md "Post approval"). */
export async function deletePendingAction(subAccountId: string, id: string): Promise<void> {
  const contactId = await member(subAccountId);
  const extra = await storedPostFiles(subAccountId, contactId, "pending", id); // Phase 2: all its images and files
  const image = await portalService((tx) => deleteOwnPendingPost(tx, subAccountId, contactId, id));
  await removeCommunityImage(image, subAccountId);
  if (image !== null) await cleanUpPostFiles(subAccountId, extra);
  revalidatePath(`/learn/${subAccountId}`, "layout");
}

/** The buyer cancels their own subscription: it ends at the end of the paid period. */
export async function changeMyPlanAction(subAccountId: string, subscriptionId: string, productId: string): Promise<{ error?: string }> {
  const contactId = await member(subAccountId);
  const db = getDatabase();
  try {
    await withService(db, (tx) => studentChangePlan(tx, subAccountId, contactId, subscriptionId, productId));
    const sent = await processPlanChange((fn) => withService(db, fn), subscriptionId);
    if (sent.status === "failed") {
      console.error("member plan change failed", subscriptionId, sent.error);
      return { error: /UPI or a bank mandate/.test(sent.error ?? "") ? "This subscription is paid by UPI or a bank mandate, which can't change plan. Cancel it and subscribe to the new plan instead." : "Couldn't change the plan right now. Please try again in a few minutes, or contact the business." };
    }
  } catch (error) {
    return { error: error instanceof UserFacingError ? error.message : "Couldn't change the plan right now. Please try again." };
  }
  revalidatePath(`/learn/${subAccountId}/account`);
  return {};
}

export async function cancelMySubscriptionAction(subAccountId: string, subscriptionId: string): Promise<{ error?: string }> {
  const contactId = await member(subAccountId);
  const db = getDatabase();
  try {
    const r = await withService(db, (tx) => studentCancelSubscription(tx, subAccountId, contactId, subscriptionId));
    if (r === "requested") {
      const sent = await processSubscriptionCancel((fn) => withService(db, fn), subscriptionId);
      if (sent.status === "failed") {
        console.error("member cancel failed", subscriptionId, sent.error);
        return { error: "Couldn't cancel it right now. Please try again in a few minutes, or contact the business." };
      }
    }
  } catch (error) {
    return { error: error instanceof UserFacingError ? error.message : "Couldn't cancel it right now. Please try again." };
  }
  revalidatePath(`/learn/${subAccountId}/account`);
  return {};
}

/** Member chat: sends a message to another member (docs/COMMUNITY.md "Member chat"). */
export async function sendChatAction(subAccountId: string, otherId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const contactId = await member(subAccountId);
  let messageId: string;
  try {
    messageId = await portalService((tx) => sendStudentChat(tx, subAccountId, contactId, otherId, String(form.get("body") ?? "")));
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("chat message failed", error);
    return { error: error instanceof UserFacingError ? error.message : "Couldn't send. Please try again." };
  }
  // The other member may get an email about it; a failed email never fails the message.
  try {
    const origin = await requestOrigin();
    await portalService((tx) => sendChatNotice(tx, messageId, origin));
  } catch (error) {
    console.error("chat email failed", error);
  }
  revalidatePath(`/learn/${subAccountId}/chats`, "layout");
  return { ok: true, at: Date.now() };
}

/** Member chat: blocks or unblocks another member. */
export async function blockMemberAction(subAccountId: string, otherId: string, on: boolean): Promise<void> {
  const contactId = await member(subAccountId);
  await portalService((tx) => blockMember(tx, subAccountId, contactId, otherId, on));
  revalidatePath(`/learn/${subAccountId}/chats`, "layout");
}

// ── Moderating in the portal (docs/COMMUNITY.md "Roles and moderation") ──────────────────────
// Owners, admins and moderators; every app.student_mod_* function checks the viewer's role in that community itself.

async function moderate(subAccountId: string, fn: (contactId: string) => Promise<unknown>): Promise<{ error?: string }> {
  const contactId = await member(subAccountId);
  try {
    await fn(contactId);
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("portal moderation failed", error);
    return { error: error instanceof UserFacingError ? error.message : "That didn't work. Please try again." };
  }
  revalidatePath(`/learn/${subAccountId}`, "layout");
  return {};
}

export async function modPinAction(subAccountId: string, postId: string, pinned: boolean) {
  return moderate(subAccountId, (me) => portalService((tx) => moderatorPin(tx, subAccountId, me, postId, pinned)));
}

export async function modClosePollAction(subAccountId: string, postId: string, closed: boolean) {
  return moderate(subAccountId, (me) => portalService((tx) => moderatorClosePoll(tx, subAccountId, me, postId, closed)));
}

export async function modDeletePostAction(subAccountId: string, postId: string) {
  return moderate(subAccountId, async (me) => {
    const extra = await storedPostFiles(subAccountId, me, "post", postId); // Phase 2: all its images and files
    const image = await portalService((tx) => moderatorDeletePost(tx, subAccountId, me, postId));
    await removeCommunityImage(image, subAccountId);
    if (image !== null) await cleanUpPostFiles(subAccountId, extra);
  });
}

export async function modDeleteCommentAction(subAccountId: string, commentId: string) {
  return moderate(subAccountId, (me) => portalService((tx) => moderatorDeleteComment(tx, subAccountId, me, commentId)));
}

export async function modDecidePostAction(subAccountId: string, pendingId: string, approve: boolean) {
  return moderate(subAccountId, async (me) => {
    const extra = approve ? null : await storedPostFiles(subAccountId, me, "pending", pendingId); // Phase 2
    const r = await portalService((tx) => moderatorDecidePost(tx, subAccountId, me, pendingId, approve));
    if (!approve) await removeCommunityImage(r.imageUrl, subAccountId);
    if (!approve) await cleanUpPostFiles(subAccountId, extra);
  });
}

export async function modDecideJoinAction(subAccountId: string, requestId: string, approve: boolean) {
  return moderate(subAccountId, (me) => portalService((tx) => moderatorDecideJoin(tx, subAccountId, me, requestId, approve)));
}

/**
 * The right rail's leaderboard for another period (Week, Month, All): the top 10 and the member's own rank. Signed-in
 * members and a team member's preview (read only).
 */
export async function leaderboardWidgetAction(subAccountId: string, period: "7d" | "30d" | "all") {
  const viewer = await portalViewer(subAccountId);
  if (!viewer || !["7d", "30d", "all"].includes(period)) return null;
  const card = await portalTx((tx) => readBoardCard(tx, subAccountId, viewer.contactId, period));
  if (!card) return null;
  const earned = await nameBadgesFor(subAccountId, card.top.map((r) => r.contact_id));
  return { ...card, top: card.top.map((r) => ({ ...r, badges: r.contact_id ? (earned[r.contact_id] ?? []) : [] })) };
}

/** A member mutes a channel (no unread badge) or unmutes it (docs/COMMUNITY.md "Channels"). */
export async function channelMuteAction(subAccountId: string, channelId: string, muted: boolean): Promise<void> {
  const contactId = await member(subAccountId);
  await portalService((tx) => muteChannel(tx, subAccountId, contactId, channelId, muted));
  revalidatePath(`/learn/${subAccountId}`, "layout");
}

/** A member ticks (or unticks) one of their own journey steps (docs/COMMUNITY.md "Member journey"). */
export async function journeyTickAction(subAccountId: string, stepId: string, done: boolean): Promise<void> {
  const contactId = await member(subAccountId);
  await portalService((tx) => studentTickJourneyStep(tx, subAccountId, contactId, stepId, done));
  revalidatePath(`/learn/${subAccountId}`, "layout");
}
