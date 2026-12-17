import { randomUUID } from "node:crypto";
import { communityPostMedia, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import type { CommunityFeed, FeedPost, FeedSort } from "./community";
import { FEED_PAGE_SIZE } from "./community";
import type { LinkPreview } from "./community-feed-links";
import { hasPgCode, UserFacingError } from "./errors";
import { checkLibraryDocument, sniffLibraryDocument } from "./library";
import { loadSharp } from "./lazy-modules";

/**
 * Community Phase 2 in the member portal (docs/COMMUNITY.md "Rich posts"): posts with up to 10 images, 5 files, a link
 * card, a poll and up to 3 tags; filters; saved posts; hiding a post for yourself; views and a member's own posts.
 * Every call runs withService after the signed student session; the app.* functions check membership themselves.
 */

export const POST_MAX_IMAGES = 10;
export const POST_MAX_FILES = 5;
export const POST_MAX_TAGS = 3;
export const COMMUNITY_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const COMMUNITY_FILES_BUCKET = "community-files";
export const FEED_TYPES = ["text", "image", "video", "poll", "file"] as const;
export type FeedType = (typeof FEED_TYPES)[number];
export const REACTIONS = ["like", "love", "celebrate", "laugh", "insightful", "support"] as const;
export type Reaction = (typeof REACTIONS)[number];

export type ReactionSummary = { total: number; counts: Partial<Record<Reaction, number>>; top: Reaction[]; mine: Reaction | null };
export type PostMedia = { id: string; kind: "image" | "file" | "audio"; url: string | null; name: string | null; size: number | null; mime: string | null; width: number | null; height: number | null };
export type PostTag = { id: string; name: string; slug: string; color: TagColor };
export type TagColor = "primary" | "secondary" | "success" | "warning" | "danger" | "link" | "muted";
/** What Phase 2 adds to a post (app.community_post_extras). */
export type PostExtras = { media: PostMedia[]; link: LinkPreview | null; tags: PostTag[]; reactions: ReactionSummary; saved: boolean; views: number; hidden: boolean };
export type RichFeedPost = FeedPost & Partial<PostExtras> & { community_id?: string; has_poll?: boolean; community?: string };
export type RichFeed = Omit<CommunityFeed, "posts"> & { posts: RichFeedPost[]; filters?: FeedFilters; is_moderator?: boolean };
export type FeedFilters = { tag?: string; type?: FeedType; saved?: boolean };

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Filters from the address (?tag=&type=&saved=1); anything unknown is dropped. */
export function feedFilters(params: { tag?: unknown; type?: unknown; saved?: unknown }): FeedFilters {
  const out: FeedFilters = {};
  if (typeof params.tag === "string" && params.tag.length <= 40 && SLUG.test(params.tag)) out.tag = params.tag;
  if (FEED_TYPES.includes(params.type as FeedType)) out.type = params.type as FeedType;
  if (params.saved === "1" || params.saved === true) out.saved = true;
  return out;
}

/** One page of a feed with filters (app.community_feed_page_v2). Null: not a member. */
export async function communityFeedV2(
  tx: UserTx,
  sub: string,
  contactId: string,
  communityId: string,
  channelId: string | null,
  view: { sort?: FeedSort; page?: number; filters?: FeedFilters } = {},
) {
  if (!uuid(communityId) || (channelId && !uuid(channelId))) return null;
  const offset = (Math.max(view.page ?? 1, 1) - 1) * FEED_PAGE_SIZE;
  return one<RichFeed>(
    tx,
    sql`app.community_feed_page_v2(${sub}, ${contactId}, ${communityId}, ${channelId}::uuid, ${view.sort ?? "new"}, ${offset}::int, ${FEED_PAGE_SIZE}::int, ${JSON.stringify(view.filters ?? {})}::jsonb)`,
  );
}

export type RichPostInput = {
  channelId: string;
  title: string;
  body: string;
  images?: { url: string; width?: number; height?: number }[];
  files?: { path: string; name: string; size: number; mime: string }[];
  link?: LinkPreview | null;
  poll?: { options: string[]; multiple?: boolean; closesAt?: string | null } | null;
  tagIds?: string[];
};

const message = (error: unknown) => {
  const e = error as { message?: string; cause?: { message?: string } };
  return `${e?.cause?.message ?? ""} ${e?.message ?? ""}`;
};

/** Turns the database's checks into sentences a member can act on. */
function richPostRefused(error: unknown): never {
  if (hasPgCode(error, "54000")) throw new UserFacingError("You have 20 posts waiting for approval. Wait until the team has checked them.");
  if (hasPgCode(error, "22023")) {
    const m = message(error);
    if (/read-only/.test(m)) throw new UserFacingError("This channel is read-only.");
    for (const [re, text] of [
      [/10 images/, "A post can have up to 10 images."],
      [/5 files/, "A post can have up to 5 files."],
      [/3 tags/, "Pick up to 3 tags."],
      [/2 to 6/, "A poll needs 2 to 6 answers."],
      [/closing time/, "Pick a closing time in the future."],
      [/polls are turned off/, "Polls are turned off in this community."],
      [/check the poll answers/, "Each poll answer needs to be different and up to 80 characters."],
      [/empty post/, "Write something or add a picture, file or poll."],
      [/another portal/, "That tag isn't available here."],
    ] as const) {
      if (re.test(m)) throw new UserFacingError(text);
    }
    throw new UserFacingError("You can't post in this channel.");
  }
  throw error;
}

/**
 * A member's rich post. Images and files were already stored by the server (checked by their bytes); the database
 * checks again that they are this member's own uploads. Posts with a blocked word, or in a community that checks
 * posts first, wait for approval.
 */
export async function submitRichPost(tx: UserTx, sub: string, contactId: string, input: RichPostInput): Promise<{ id: string; pending: boolean; held?: boolean }> {
  if (!uuid(input.channelId)) throw new UserFacingError("Pick a channel.");
  const tagIds = [...new Set((input.tagIds ?? []).filter(uuid))];
  if (tagIds.length > POST_MAX_TAGS) throw new UserFacingError("Pick up to 3 tags.");
  const extras = {
    images: (input.images ?? []).slice(0, POST_MAX_IMAGES + 1),
    files: (input.files ?? []).slice(0, POST_MAX_FILES + 1),
    link: input.link ?? undefined,
    poll: input.poll ? { options: input.poll.options, multiple: !!input.poll.multiple, closes_at: input.poll.closesAt || null } : undefined,
    tag_ids: tagIds,
  };
  try {
    const r = await one<{ id: string; pending: boolean; held?: boolean }>(
      tx,
      sql`app.community_submit_rich_post(${sub}, ${contactId}, ${input.channelId}::uuid, ${input.title.trim().slice(0, 200)}, ${input.body.slice(0, 10_000)}, ${JSON.stringify(extras)}::jsonb)`,
    );
    if (!r) throw new UserFacingError("You can't post in this channel.");
    return r;
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    richPostRefused(error);
  }
}

export async function savePost(tx: UserTx, sub: string, contactId: string, postId: string, saved: boolean) {
  try {
    const r = uuid(postId) ? await one<boolean>(tx, sql`app.community_save_post(${sub}, ${contactId}, ${postId}::uuid, ${saved})`) : null;
    if (r === null) throw new UserFacingError("That post is gone.");
    return r;
  } catch (error) {
    if (hasPgCode(error, "54000")) throw new UserFacingError("You can save up to 1,000 posts. Remove some first.");
    throw error;
  }
}

export type SavedPosts = { offset: number; has_more: boolean; posts: RichFeedPost[] };
export async function savedPosts(tx: UserTx, sub: string, contactId: string, page = 1, size = 20) {
  return one<SavedPosts>(tx, sql`app.student_saved_posts(${sub}, ${contactId}, ${(Math.max(page, 1) - 1) * size}::int, ${size}::int)`);
}
export async function memberPosts(tx: UserTx, sub: string, contactId: string, memberId: string, page = 1, size = 20) {
  return uuid(memberId) ? one<SavedPosts>(tx, sql`app.student_member_posts(${sub}, ${contactId}, ${memberId}::uuid, ${(Math.max(page, 1) - 1) * size}::int, ${size}::int)`) : null;
}
export async function hidePostForMe(tx: UserTx, sub: string, contactId: string, postId: string, hidden: boolean) {
  const r = uuid(postId) ? await one<boolean>(tx, sql`app.community_hide_for_me(${sub}, ${contactId}, ${postId}::uuid, ${hidden})`) : null;
  if (r === null) throw new UserFacingError("That post is gone.");
}
/** One more view of a post (when a member opens it). */
export async function countPostView(tx: UserTx, sub: string, contactId: string, postId: string) {
  if (uuid(postId)) await tx.execute(sql`select app.community_post_view(${sub}, ${contactId}, ${postId}::uuid)`);
}
export type FeedOptions = { tags: PostTag[]; member_polls: boolean };
export async function feedOptions(tx: UserTx, sub: string, contactId: string): Promise<FeedOptions> {
  return (await one<FeedOptions>(tx, sql`app.student_feed_options(${sub}, ${contactId})`)) ?? { tags: [], member_polls: false };
}
/** A post's file the member may open: its storage path, name and type. */
export async function postFile(tx: UserTx, sub: string, contactId: string, mediaId: string) {
  return uuid(mediaId) ? one<{ path: string; name: string; mime: string; kind: string }>(tx, sql`app.student_post_file(${sub}, ${contactId}, ${mediaId}::uuid)`) : null;
}
/** The stored images and files of a post the member may delete (author or moderator), to remove them afterwards. */
export async function postStoredFiles(tx: UserTx, sub: string, contactId: string, postId: string) {
  return uuid(postId) ? one<{ images: string[]; files: string[] }>(tx, sql`app.student_post_files(${sub}, ${contactId}, ${postId}::uuid)`) : null;
}
export async function pendingStoredFiles(tx: UserTx, sub: string, contactId: string, pendingId: string) {
  return uuid(pendingId) ? one<{ images: string[]; files: string[] }>(tx, sql`app.student_pending_files(${sub}, ${contactId}, ${pendingId}::uuid)`) : null;
}

/**
 * A post's stored images and files, read by the team (RLS: the Community module) before a team delete, so they can be
 * removed afterwards (the rows go with the post).
 */
export async function teamPostStoredFiles(tx: UserTx, subAccountId: string, postId: string): Promise<{ images: string[]; files: string[] }> {
  if (!uuid(postId)) return { images: [], files: [] };
  const rows = await tx
    .select({ kind: communityPostMedia.kind, url: communityPostMedia.url })
    .from(communityPostMedia)
    .where(and(eq(communityPostMedia.subAccountId, subAccountId), eq(communityPostMedia.postId, postId)));
  return { images: rows.filter((r) => r.kind === "image").map((r) => r.url), files: rows.filter((r) => r.kind !== "image").map((r) => r.url) };
}

// ── Files on posts ────────────────────────────────────────────────────────────────────────────────────────────────

export const COMMUNITY_FILE_ACCEPT = ".pdf,.docx,.xlsx,.pptx,.jpg,.jpeg,.png,.webp,.gif,application/pdf,image/*";
const FILE_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "image/webp": "webp",
};

/** Why a picked file can't be attached (in the browser, before upload), or null. */
export function communityFileProblem(file: { name: string; size: number }): string | null {
  if (!file.size) return `“${file.name}” is empty.`;
  if (file.size > COMMUNITY_FILE_MAX_BYTES) return `“${file.name}” is bigger than 25 MB.`;
  if (!/\.(pdf|docx|xlsx|pptx|jpe?g|png|webp|gif)$/i.test(file.name)) return `“${file.name}” can't be attached. Use PDF, Word, Excel, PowerPoint or an image.`;
  return null;
}

/**
 * Checks an attached file by its bytes (the name and declared type aren't trusted): PDF, DOCX, XLSX or PPTX without
 * macros, or an image, which is re-encoded as WebP (metadata removed). Returns what to store.
 */
export async function checkCommunityFile(data: Buffer, name: string): Promise<{ data: Buffer; mime: string; ext: string; name: string }> {
  if (!data.length) throw new UserFacingError("That file is empty.");
  if (data.length > COMMUNITY_FILE_MAX_BYTES) throw new UserFacingError("Files can be up to 25 MB.");
  const clean = name.replace(/[\u0000-\u001f\u007f/\\]/g, "").trim().slice(0, 200) || "file";
  const doc = sniffLibraryDocument(data, clean);
  if (doc && FILE_EXT[doc]) {
    const problem = checkLibraryDocument(data, doc, COMMUNITY_FILE_MAX_BYTES);
    if (problem) throw new UserFacingError(problem);
    const ext = FILE_EXT[doc]!;
    return { data, mime: doc, ext, name: /\.[a-z0-9]{1,5}$/i.test(clean) && clean.toLowerCase().endsWith(`.${ext}`) ? clean : `${clean.replace(/\.[a-z0-9]{1,5}$/i, "")}.${ext}` };
  }
  const sharp = await loadSharp();
  let format: string | undefined;
  try {
    format = (await sharp(data, { limitInputPixels: 50_000_000 }).metadata()).format;
  } catch {
    format = undefined;
  }
  if (format && ["jpeg", "png", "webp", "gif", "heif", "avif"].includes(format)) {
    try {
      const out = await sharp(data, { limitInputPixels: 50_000_000, failOn: "error" }).rotate().resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
      return { data: out, mime: "image/webp", ext: "webp", name: `${clean.replace(/\.[a-z0-9]{1,5}$/i, "")}.webp` };
    } catch {
      throw new UserFacingError("That image couldn't be processed. Try another one.");
    }
  }
  throw new UserFacingError("Attach a PDF, Word (DOCX), Excel (XLSX) or PowerPoint (PPTX) file, or an image.");
}

/** Where a member's file is stored in the private bucket: `<account>/<contact>/<uuid>.<ext>`. */
export const communityFilePath = (subAccountId: string, contactId: string, ext: string) => `${subAccountId}/${contactId}/${randomUUID()}.${ext}`;
/** True for a path this member's post may list (the database checks it again). */
export const isCommunityFilePath = (subAccountId: string, contactId: string, path: string) =>
  path.startsWith(`${subAccountId}/${contactId}/`) && /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.[a-z0-9]{1,5}$/.test(path);

export type CommunityFileStore = {
  put(path: string, data: Buffer, type: string): Promise<void>;
  /** The file's bytes, or null when it's missing or over `maxBytes`. */
  get(path: string, maxBytes: number): Promise<Buffer | null>;
  /** A one-time address the browser PUTs one new file to (requests through the app stop at 4.5 MB). */
  uploadUrl(path: string): Promise<string>;
  signedUrl(path: string, seconds: number, download?: string): Promise<string>;
  remove(paths: string[]): Promise<void>;
};

/**
 * The private `community-files` bucket with the server key (CLAUDE.md exception): portal members have no Supabase
 * session, so files are stored only after the signed student session and the byte checks above, and read through a
 * 10-minute signed link only after app.student_post_file showed the member can open the post.
 */
export function communityFileStore(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): CommunityFileStore {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = env.SUPABASE_SECRET_KEY ?? "";
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  const headers = () => {
    if (!base || !key) throw new UserFacingError("File uploads aren't set up yet. Post without files for now.");
    return { apikey: key, authorization: `Bearer ${key}` };
  };
  return {
    async put(path, data, type) {
      const res = await f(`${base}/storage/v1/object/${COMMUNITY_FILES_BUCKET}/${enc(path)}`, {
        method: "POST",
        headers: { ...headers(), "content-type": type, "x-upsert": "false" },
        body: new Uint8Array(data),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`Storage upload failed (${res.status})`);
    },
    async get(path, maxBytes) {
      const res = await f(`${base}/storage/v1/object/${COMMUNITY_FILES_BUCKET}/${enc(path)}`, { headers: headers(), signal: AbortSignal.timeout(60_000) });
      if (res.status === 400 || res.status === 404) return null;
      if (!res.ok) throw new Error(`Storage read failed (${res.status})`);
      if (Number(res.headers.get("content-length") ?? 0) > maxBytes) return null;
      const data = Buffer.from(await res.arrayBuffer());
      return data.length > maxBytes ? null : data;
    },
    async uploadUrl(path) {
      const res = await f(`${base}/storage/v1/object/upload/sign/${COMMUNITY_FILES_BUCKET}/${enc(path)}`, {
        method: "POST",
        headers: { ...headers(), "content-type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Storage upload address failed (${res.status})`);
      const { url } = (await res.json()) as { url?: string };
      if (!url) throw new Error("Storage returned no upload address");
      return `${base}/storage/v1${url}`;
    },
    async signedUrl(path, seconds, download) {
      const res = await f(`${base}/storage/v1/object/sign/${COMMUNITY_FILES_BUCKET}/${enc(path)}`, {
        method: "POST",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ expiresIn: seconds }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new UserFacingError("Couldn't open that file. Please try again.");
      const { signedURL } = (await res.json()) as { signedURL?: string };
      if (!signedURL) throw new UserFacingError("Couldn't open that file. Please try again.");
      const url = new URL(`${base}/storage/v1${signedURL}`);
      if (download) url.searchParams.set("download", download);
      return url.toString();
    },
    async remove(paths) {
      if (!paths.length) return;
      const res = await f(`${base}/storage/v1/object/${COMMUNITY_FILES_BUCKET}`, {
        method: "DELETE",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ prefixes: paths }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Storage remove failed (${res.status})`);
    },
  };
}

/** Removes files after their post went (or the post was refused); failures are logged, not shown. */
export async function removeCommunityFiles(paths: string[], subAccountId: string, store: CommunityFileStore = communityFileStore()) {
  const mine = paths.filter((p) => p.startsWith(`${subAccountId}/`) && !p.includes(".."));
  if (!mine.length) return;
  try {
    await store.remove(mine);
  } catch (error) {
    console.error("community file delete failed", error);
  }
}

/** The upload type and extension of a document a member picked (by its name; its bytes are checked after upload). */
export function communityUploadKind(name: string): { ext: string; contentType: string } | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  const entry = Object.entries(FILE_EXT).find(([mime, e]) => e === ext && mime !== "image/webp");
  return entry ? { ext: entry[1], contentType: entry[0] } : null;
}

/**
 * Reads back a document the browser uploaded to one of this member's addresses and checks its bytes. Returns what to
 * list on the post, or throws UserFacingError after removing it.
 */
export async function finishCommunityFileUpload(store: CommunityFileStore, subAccountId: string, contactId: string, path: string, fileName: string) {
  if (!isCommunityFilePath(subAccountId, contactId, path)) throw new UserFacingError("That upload didn't work. Please attach the file again.");
  const data = await store.get(path, COMMUNITY_FILE_MAX_BYTES);
  if (!data) {
    await removeCommunityFiles([path], subAccountId, store);
    throw new UserFacingError("A file didn't arrive, or it's over 25 MB. Please attach it again.");
  }
  try {
    const ready = await checkCommunityFile(data, fileName);
    if (ready.ext !== path.slice(path.lastIndexOf(".") + 1) || ready.mime === "image/webp") throw new UserFacingError(`"${ready.name}" isn't the kind of file its name says. Please attach it again.`);
    return { path, name: ready.name, size: data.length, mime: ready.mime };
  } catch (error) {
    await removeCommunityFiles([path], subAccountId, store);
    throw error;
  }
}
