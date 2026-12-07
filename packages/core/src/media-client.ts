/** Browser-safe media library and image generator constants (no database or image libraries). */
export const MEDIA_FOLDERS = ["brand", "coach_images", "testimonials", "case_studies", "product_boxes", "lms_banners", "image_ads", "emails", "social", "other"] as const;
export type MediaFolder = (typeof MEDIA_FOLDERS)[number];
export const MEDIA_FOLDER_LABELS: Record<MediaFolder, string> = {
  brand: "Logo & brand",
  coach_images: "Coach images",
  testimonials: "Testimonials",
  case_studies: "Case studies",
  product_boxes: "Product boxes",
  lms_banners: "LMS banners",
  image_ads: "Image ads",
  emails: "Emails",
  social: "Social",
  other: "Other",
};

/**
 * The folders Space shows (docs/ONBOARDING-REVAMP.md §4), in its order: the client's own files first, then what the
 * team makes for them. The same list as app.space_folder in the database.
 */
export const SPACE_FOLDERS = ["brand", "coach_images", "testimonials", "case_studies", "image_ads", "lms_banners", "product_boxes"] as const satisfies readonly MediaFolder[];
export type SpaceFolder = (typeof SPACE_FOLDERS)[number];
export const isSpaceFolder = (f: string): f is SpaceFolder => (SPACE_FOLDERS as readonly string[]).includes(f);

/** A folder inside a library folder (Space): "Logo & brand › 2025 shoot". */
export type MediaFolderItem = { id: string; folder: string; parentId: string | null; name: string; createdBy: string | null; files: number; folders: number };

export const IMAGE_KINDS = ["mockups", "lms_banners", "image_ads"] as const;
export type ImageKind = (typeof IMAGE_KINDS)[number];
export const isImageKind = (k: string): k is ImageKind => (IMAGE_KINDS as readonly string[]).includes(k);

export type MediaItem = {
  id: string;
  name: string;
  folder: string;
  /** The folder inside `folder` it sits in (Space), or null. */
  folderId: string | null;
  createdBy: string | null;
  /** Storage path in the media bucket (what posts and pages store). */
  path: string;
  url: string;
  draftUrl: string | null;
  mime: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  tags: string[];
  role: string | null;
  generated: boolean;
  jobId: string | null;
  funnelId: string | null;
  quality: string | null;
  archived: boolean;
  createdAt: string;
};
