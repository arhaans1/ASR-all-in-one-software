/** Browser-safe media library and image generator constants (no database or image libraries). */
export const MEDIA_FOLDERS = ["brand", "product_boxes", "lms_banners", "image_ads", "testimonials", "emails", "social", "other"] as const;
export type MediaFolder = (typeof MEDIA_FOLDERS)[number];
export const MEDIA_FOLDER_LABELS: Record<MediaFolder, string> = {
  brand: "Brand",
  product_boxes: "Product Boxes",
  lms_banners: "LMS Banners",
  image_ads: "Image Ads",
  testimonials: "Testimonials",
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
