"use server";

import {
  communityFileStore,
  communityFilePath,
  communityImagePath,
  communityImageStore,
  communityUploadKind,
  compressCommunityImage,
  COMMUNITY_FILE_MAX_BYTES,
  countPostView,
  fetchLinkPreview,
  finishCommunityFileUpload,
  firstVideoLink,
  hidePostForMe,
  isReaction,
  MAX_COMMUNITY_IMAGE_BYTES,
  moderatorHide,
  moderatorResolveReport,
  postFile,
  POST_MAX_FILES,
  POST_MAX_IMAGES,
  react,
  reactors,
  removeCommunityFiles,
  removeCommunityImage,
  reportContent,
  POST_REPORT_REASONS,
  savePost,
  studentMemberDirectory,
  submitRichPost,
  textLinks,
  UserFacingError,
  type ReactionSummary,
  type Reactor,
  type PostReportReason,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase, portalHome } from "@/lib/portal-base";
import { currentStudent, portalService, portalTx, portalViewer } from "@/lib/learn";

/**
 * The member portal's Community Phase 2 actions (docs/COMMUNITY.md "Rich posts"): rich posts with several images and
 * files, reactions, saving, hiding, reports and moderators' hide / resolve. Every action checks the signed student
 * session first; the app.* functions check membership and roles themselves.
 */

async function member(subAccountId: string) {
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(portalHome(await portalBase(subAccountId)));
  return contactId;
}
/** For actions that only read: a team member's preview too (portalTx rolls back whatever a read records). */
async function reader(subAccountId: string) {
  const viewer = await portalViewer(subAccountId);
  if (!viewer) redirect(portalHome(await portalBase(subAccountId)));
  return viewer.contactId;
}
const refresh = (subAccountId: string) => revalidatePath(`/learn/${subAccountId}`, "layout");
const fail = (error: unknown, what: string) => {
  if (!(error instanceof UserFacingError)) console.error(`portal ${what} failed`, error);
  return { error: error instanceof UserFacingError ? error.message : "That didn't work. Please try again." };
};

// Uploads per member per 10 minutes (images and files), so a stuck script can't fill the bucket.
const recent = new Map<string, number[]>();
function limit(key: string, max: number) {
  const hits = (recent.get(key) ?? []).filter((t) => Date.now() - t < 600_000);
  if (hits.length >= max) throw new UserFacingError("You've uploaded a lot just now. Please wait a few minutes.");
  recent.set(key, [...hits, Date.now()]);
  if (recent.size > 5000) recent.clear();
}

/**
 * One image for the post being written: checked (images only, up to 5 MB), re-encoded as WebP and stored in the
 * member's own community folder (CLAUDE.md exception). One request per image (requests stop at 4.5 MB on Vercel; the
 * browser shrinks images first). Removed again if the post isn't made.
 */
export async function uploadPostImageAction(subAccountId: string, form: FormData): Promise<{ url: string; width: number; height: number } | { error: string }> {
  const contactId = await member(subAccountId);
  const file = form.get("image");
  try {
    if (!(file instanceof File) || file.size === 0) throw new UserFacingError("Choose an image.");
    if (file.size > MAX_COMMUNITY_IMAGE_BYTES) throw new UserFacingError("Images can be up to 5 MB.");
    limit(`img:${subAccountId}:${contactId}`, 60);
    const { data, width, height } = await compressCommunityImage(Buffer.from(await file.arrayBuffer()));
    const url = await communityImageStore().put(communityImagePath(subAccountId, contactId), data);
    return { url, width, height };
  } catch (error) {
    return fail(error, "image upload");
  }
}

/** One-time upload addresses for the documents of the post being written (checked by their bytes on posting). */
export async function startPostFilesAction(subAccountId: string, chosen: { name: string; size: number }[]): Promise<{ uploads: { path: string; url: string; contentType: string }[] } | { error: string }> {
  const contactId = await member(subAccountId);
  try {
    if (!Array.isArray(chosen) || chosen.length === 0) return { uploads: [] };
    if (chosen.length > POST_MAX_FILES) throw new UserFacingError("Attach up to 5 files.");
    limit(`file:${subAccountId}:${contactId}`, 40);
    const store = communityFileStore();
    const uploads = [];
    for (const file of chosen) {
      const name = String(file?.name ?? "");
      const kind = communityUploadKind(name);
      if (!kind) throw new UserFacingError(`"${name}" can't be attached. Attach a PDF, Word, Excel or PowerPoint file.`);
      if (!(Number(file.size) > 0)) throw new UserFacingError(`"${name}" is empty.`);
      if (Number(file.size) > COMMUNITY_FILE_MAX_BYTES) throw new UserFacingError(`"${name}" is over 25 MB.`);
      const path = communityFilePath(subAccountId, contactId, kind.ext);
      uploads.push({ path, url: await store.uploadUrl(path), contentType: kind.contentType });
    }
    return { uploads };
  } catch (error) {
    return fail(error, "file upload start");
  }
}

export type RichPostPayload = {
  channelId: string;
  title: string;
  body: string;
  images: { url: string; width?: number; height?: number }[];
  files: { path: string; name: string }[];
  poll?: { options: string[]; multiple?: boolean; closesAt?: string | null } | null;
  tagIds?: string[];
};

/**
 * Posts (or sends for approval) a rich post. Uploaded files are read back and checked by their bytes; the first
 * ordinary link gets a card (fetched once, SSRF-safe, 3 s). Every upload is removed again if the post isn't made.
 */
export async function richPostAction(subAccountId: string, input: RichPostPayload): Promise<{ ok: true; pending: boolean; message?: string } | { error: string }> {
  const contactId = await member(subAccountId);
  const images = (Array.isArray(input?.images) ? input.images : []).slice(0, POST_MAX_IMAGES + 1).map((i) => ({ url: String(i?.url ?? ""), width: Number(i?.width) || undefined, height: Number(i?.height) || undefined }));
  const uploaded = (Array.isArray(input?.files) ? input.files : []).slice(0, POST_MAX_FILES + 1).map((f) => ({ path: String(f?.path ?? ""), name: String(f?.name ?? "") }));
  const fileStore = communityFileStore();
  const imageStore = communityImageStore();
  const checked: { path: string; name: string; size: number; mime: string }[] = [];
  try {
    if (images.length > POST_MAX_IMAGES) throw new UserFacingError("A post can have up to 10 images.");
    if (uploaded.length > POST_MAX_FILES) throw new UserFacingError("A post can have up to 5 files.");
    for (const u of uploaded) checked.push(await finishCommunityFileUpload(fileStore, subAccountId, contactId, u.path, u.name));
    const body = String(input?.body ?? "");
    // A link card for the first link that isn't a video (videos already play under the post).
    const video = firstVideoLink(body)?.url;
    const link = textLinks(body).find((l) => l !== video);
    const preview = link ? await fetchLinkPreview(link) : null;
    const poll = input?.poll && Array.isArray(input.poll.options) ? { options: input.poll.options.map((o) => String(o).trim()).filter(Boolean), multiple: !!input.poll.multiple, closesAt: input.poll.closesAt ? new Date(input.poll.closesAt).toISOString() : null } : null;
    if (poll && poll.closesAt && Number.isNaN(Date.parse(poll.closesAt))) throw new UserFacingError("Pick a closing time in the future.");
    const posted = await portalService((tx) =>
      submitRichPost(tx, subAccountId, contactId, {
        channelId: String(input?.channelId ?? ""),
        title: String(input?.title ?? ""),
        body,
        images,
        files: checked,
        link: preview,
        poll,
        tagIds: Array.isArray(input?.tagIds) ? input.tagIds.map(String) : [],
      }),
    );
    refresh(subAccountId);
    if (posted.pending) {
      return { ok: true, pending: true, message: posted.held ? "Sent. A moderator checks this post before everyone sees it." : "Sent. The team checks posts here first: it shows up once they approve it." };
    }
    return { ok: true, pending: false };
  } catch (error) {
    await removeCommunityFiles([...new Set([...uploaded.map((u) => u.path), ...checked.map((c) => c.path)])].filter((p) => p.startsWith(`${subAccountId}/${contactId}/`)), subAccountId, fileStore);
    for (const i of images) await removeCommunityImage(i.url.includes(`/community/${contactId}/`) ? i.url : null, subAccountId, imageStore);
    if (error instanceof Error && "issues" in error) return { error: "Check the post and try again." };
    return fail(error, "rich post");
  }
}

/** Removes the uploads of a post the member gave up on before posting (only their own folder). */
export async function discardUploadsAction(subAccountId: string, input: { images: string[]; files: string[] }) {
  const contactId = await member(subAccountId);
  const imageStore = communityImageStore();
  for (const url of (input?.images ?? []).slice(0, POST_MAX_IMAGES)) {
    if (String(url).includes(`/community/${contactId}/`)) await removeCommunityImage(String(url), subAccountId, imageStore);
  }
  const mine = (input?.files ?? []).map(String).filter((p) => p.startsWith(`${subAccountId}/${contactId}/`) && !p.includes(".."));
  await removeCommunityFiles(mine.slice(0, POST_MAX_FILES), subAccountId);
}

/** A reaction on a post or comment; the same emoji again (or null) takes it back. */
export async function reactAction(subAccountId: string, target: { type: "post" | "comment"; id: string }, emoji: string | null): Promise<ReactionSummary | { error: string }> {
  const contactId = await member(subAccountId);
  try {
    if (emoji !== null && !isReaction(emoji)) throw new UserFacingError("Pick one of the reactions.");
    const r = await portalService((tx) => react(tx, subAccountId, contactId, { type: target?.type === "comment" ? "comment" : "post", id: String(target?.id ?? "") }, emoji));
    refresh(subAccountId);
    return r;
  } catch (error) {
    return fail(error, "reaction");
  }
}

export async function reactorsAction(subAccountId: string, target: { type: "post" | "comment"; id: string }): Promise<Reactor[]> {
  const contactId = await reader(subAccountId);
  return portalTx((tx) => reactors(tx, subAccountId, contactId, { type: target?.type === "comment" ? "comment" : "post", id: String(target?.id ?? "") }));
}

export async function savePostAction(subAccountId: string, postId: string, saved: boolean): Promise<{ saved: boolean } | { error: string }> {
  const contactId = await member(subAccountId);
  try {
    const r = await portalService((tx) => savePost(tx, subAccountId, contactId, postId, saved));
    refresh(subAccountId);
    return { saved: r };
  } catch (error) {
    return fail(error, "save");
  }
}

export async function hideForMeAction(subAccountId: string, postId: string, hidden: boolean): Promise<{ error?: string }> {
  const contactId = await member(subAccountId);
  try {
    await portalService((tx) => hidePostForMe(tx, subAccountId, contactId, postId, hidden));
    refresh(subAccountId);
    return {};
  } catch (error) {
    return fail(error, "hide");
  }
}

export async function reportAction(subAccountId: string, target: { type: "post" | "comment" | "member"; id: string }, reason: string, note: string): Promise<{ ok: true; again: boolean } | { error: string }> {
  const contactId = await member(subAccountId);
  try {
    if (!POST_REPORT_REASONS.includes(reason as PostReportReason)) throw new UserFacingError("Pick a reason.");
    const type = target?.type === "comment" ? "comment" : target?.type === "member" ? "member" : "post";
    const r = await portalService((tx) => reportContent(tx, subAccountId, contactId, { type, id: String(target?.id ?? "") }, reason as PostReportReason, String(note ?? "")));
    return { ok: true, again: !r.created };
  } catch (error) {
    return fail(error, "report");
  }
}

/** One more view when a member opens a post (best effort). */
export async function postViewAction(subAccountId: string, postId: string) {
  const contactId = await currentStudent(subAccountId);
  if (!contactId) return;
  await portalService((tx) => countPostView(tx, subAccountId, contactId, postId)).catch(() => {});
}

// ── Moderators in the portal ────────────────────────────────────────────────────────────────────────────────────────

export async function modHideAction(subAccountId: string, target: { type: "post" | "comment"; id: string }, hidden: boolean): Promise<{ error?: string }> {
  const contactId = await member(subAccountId);
  try {
    await portalService((tx) => moderatorHide(tx, subAccountId, contactId, { type: target?.type === "comment" ? "comment" : "post", id: String(target?.id ?? "") }, hidden));
    refresh(subAccountId);
    return {};
  } catch (error) {
    return fail(error, "moderator hide");
  }
}

export async function modResolveReportAction(subAccountId: string, reportId: string, status: "resolved" | "dismissed"): Promise<{ error?: string }> {
  const contactId = await member(subAccountId);
  try {
    await portalService((tx) => moderatorResolveReport(tx, subAccountId, contactId, reportId, status === "dismissed" ? "dismissed" : "resolved"));
    refresh(subAccountId);
    return {};
  } catch (error) {
    return fail(error, "resolve report");
  }
}

/** A 10-minute link to a post's file, only after the member's own read of the post showed it to them. */
export async function postFileLinkAction(subAccountId: string, mediaId: string): Promise<{ url: string } | { error: string }> {
  const contactId = await reader(subAccountId);
  try {
    const file = await portalTx((tx) => postFile(tx, subAccountId, contactId, mediaId));
    if (!file) throw new UserFacingError("That file is gone, or you can't open it.");
    return { url: await communityFileStore().signedUrl(file.path, 600, file.name) };
  } catch (error) {
    return fail(error, "file link");
  }
}

/** Names for the @mention list while a member types (people on the Members tab, up to 6). */
export async function mentionSearchAction(subAccountId: string, q: string): Promise<{ contact_id: string; name: string }[]> {
  const contactId = await currentStudent(subAccountId);
  const query = String(q ?? "").trim().slice(0, 40);
  if (!contactId || query.length < 1) return [];
  const dir = await portalService((tx) => studentMemberDirectory(tx, subAccountId, contactId, { q: query, sort: "name", limit: 6 })).catch(() => null);
  return (dir?.members ?? []).filter((m) => m.contact_id !== contactId).map((m) => ({ contact_id: m.contact_id, name: m.name }));
}
