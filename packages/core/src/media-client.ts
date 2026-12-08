/** Browser-safe media library and image generator constants (no database or image libraries). */
/**
 * A file's category (media_assets.folder): what the generators and image pickers use. Where a file sits in the
 * Library is its `folder_id`; the agency's folder template maps categories to folders (docs/ONBOARDING-REVAMP.md §4).
 */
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

export const IMAGE_KINDS = ["mockups", "lms_banners", "image_ads"] as const;
export type ImageKind = (typeof IMAGE_KINDS)[number];
export const isImageKind = (k: string): k is ImageKind => (IMAGE_KINDS as readonly string[]).includes(k);

export type MediaItem = {
  id: string;
  name: string;
  folder: string;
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
