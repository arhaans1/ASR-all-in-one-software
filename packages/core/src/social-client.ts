/** Browser-safe social planner constants and checks (docs/SOCIAL.md). No database or Node imports. */

export const SOCIAL_PLATFORMS = ["facebook", "instagram"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];
export const SOCIAL_PLATFORM_LABELS: Record<SocialPlatform, string> = { facebook: "Facebook", instagram: "Instagram" };

export const SOCIAL_POST_STATUSES = ["draft", "pending_approval", "scheduled", "publishing", "posted", "partial", "failed"] as const;
export type SocialPostStatus = (typeof SOCIAL_POST_STATUSES)[number];
export const SOCIAL_STATUS_LABELS: Record<SocialPostStatus, string> = {
  draft: "Draft",
  pending_approval: "Waiting for approval",
  scheduled: "Scheduled",
  publishing: "Publishing",
  posted: "Posted",
  partial: "Partly posted",
  failed: "Failed",
};
export const SOCIAL_APPROVAL_LABELS: Record<string, string> = {
  none: "",
  pending: "Waiting for approval",
  approved: "Approved",
  rejected: "Changes requested",
  overridden: "Published by the agency without approval",
};

export const SOCIAL_FORMATS = ["post", "reel"] as const;
export type SocialFormat = (typeof SOCIAL_FORMATS)[number];

/** What the composer can attach: images (also in carousels) and MP4 / MOV videos. */
export const SOCIAL_IMAGE_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const SOCIAL_VIDEO_MIME = ["video/mp4", "video/quicktime"] as const;
export const SOCIAL_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const SOCIAL_MAX_MEDIA = 10;
/** Meta's limits that the composer checks before anything is sent. */
export const SOCIAL_LIMITS = { instagramCaption: 2200, instagramHashtags: 30, body: 5000, firstComment: 2200 } as const;
/** Instagram's publishing limit per account per 24 hours (Meta's content_publishing_limit; checked live before each post). */
export const INSTAGRAM_DAILY_LIMIT_FALLBACK = 50;

export type SocialMediaDraft = { path: string; mime: string };
export type SocialDraftCheck = {
  body: string;
  media: SocialMediaDraft[];
  format: SocialFormat;
  firstComment?: string | null;
  /** Each picked account's platform and its own text (empty: the post's text). */
  targets: { platform: SocialPlatform; body?: string | null }[];
};

export const isVideoMime = (mime: string) => (SOCIAL_VIDEO_MIME as readonly string[]).includes(mime);
export const isImageMime = (mime: string) => (SOCIAL_IMAGE_MIME as readonly string[]).includes(mime);

/**
 * Problems that stop a post from being scheduled (empty when it can go). Drafts can be saved with problems; the
 * composer shows them as you type and the server checks again before scheduling or sending for approval.
 */
export function socialPostProblems(d: SocialDraftCheck): string[] {
  const out: string[] = [];
  const images = d.media.filter((m) => isImageMime(m.mime)).length;
  const videos = d.media.filter((m) => isVideoMime(m.mime)).length;
  if (!d.targets.length) out.push("Pick at least one Facebook Page or Instagram account.");
  if (d.media.length > SOCIAL_MAX_MEDIA) out.push(`Attach up to ${SOCIAL_MAX_MEDIA} files.`);
  if (images + videos !== d.media.length) out.push("Use PNG, JPEG, WebP or GIF images and MP4 or MOV videos.");
  if (d.format === "reel" && (videos !== 1 || images)) out.push("A Reel is one video and nothing else.");
  if (d.format === "post" && videos && d.media.length > 1 && d.targets.some((t) => t.platform === "facebook")) {
    out.push("Facebook posts take one video on its own, or up to 10 images. Post videos separately.");
  }
  const hasText = (t: { body?: string | null }) => !!(t.body?.trim() || d.body.trim());
  if (d.targets.some((t) => t.platform === "facebook") && !d.media.length && d.targets.some((t) => t.platform === "facebook" && !hasText(t))) {
    out.push("Write something or attach a photo or video for Facebook.");
  }
  if (d.targets.some((t) => t.platform === "instagram")) {
    if (!d.media.length) out.push("Instagram needs at least one image or video.");
    if (d.media.some((m) => m.mime === "image/gif" || m.mime === "image/webp")) out.push("Instagram takes JPEG or PNG images (no GIF or WebP).");
    for (const t of d.targets.filter((x) => x.platform === "instagram")) {
      const text = (t.body?.trim() || d.body).trim();
      if (text.length > SOCIAL_LIMITS.instagramCaption) out.push(`Instagram captions can be up to ${SOCIAL_LIMITS.instagramCaption} characters.`);
      if ((text.match(/#[\p{L}\p{N}_]+/gu) ?? []).length > SOCIAL_LIMITS.instagramHashtags) out.push(`Instagram allows up to ${SOCIAL_LIMITS.instagramHashtags} hashtags.`);
    }
  }
  if (d.body.length > SOCIAL_LIMITS.body) out.push(`Posts can be up to ${SOCIAL_LIMITS.body} characters.`);
  if ((d.firstComment ?? "").length > SOCIAL_LIMITS.firstComment) out.push(`The first comment can be up to ${SOCIAL_LIMITS.firstComment} characters.`);
  return [...new Set(out)];
}

/** What a post will be on a platform: "text", "photo", "carousel", "video" or "reel". */
export function socialPostKind(media: SocialMediaDraft[], format: SocialFormat): "text" | "photo" | "carousel" | "video" | "reel" {
  if (format === "reel") return "reel";
  if (!media.length) return "text";
  if (media.length > 1) return "carousel";
  return isVideoMime(media[0]!.mime) ? "video" : "photo";
}
