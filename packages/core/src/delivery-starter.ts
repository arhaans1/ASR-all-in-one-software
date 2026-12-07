/**
 * Built-in Client delivery starters (docs/ONBOARDING-REVAMP.md §9). Browser-safe constants: an agency copies one into
 * its own settings ("Copy the starter") and changes it from there. Nothing reads these at run time for an agency
 * that has its own settings.
 */
import type { LibraryTemplateFolder } from "./library-client";

export const DELIVERY_STARTERS = { coaching_funnels: "Coaching funnels agency" } as const;
export type DeliveryStarter = keyof typeof DELIVERY_STARTERS;

/** "Coaching funnels agency": ASR Media Pro's Google Drive "Master Folder" per client. */
export const COACHING_LIBRARY_FOLDERS: LibraryTemplateFolder[] = [
  {
    key: "ads",
    name: "01 Ads",
    children: [
      { key: "image_ads", name: "Image Ads", files: ["image_ads"] },
      { key: "video_ads", name: "Video Ads" },
      { key: "ad_copy", name: "Ad Copy" },
    ],
  },
  {
    key: "client_assets",
    name: "02 Client Assets",
    children: [
      { key: "logos", name: "Logos", files: ["brand"] },
      { key: "coach_images", name: "Coach Images", files: ["coach_images"] },
      { key: "testimonials", name: "Testimonials", files: ["testimonials"] },
      { key: "case_studies", name: "Case Studies", files: ["case_studies"] },
    ],
  },
  { key: "funnel", name: "03 Funnel", funnels: true },
  {
    key: "community_assets",
    name: "04 Community Assets",
    children: [
      { key: "lms_banners", name: "LMS Banners", files: ["lms_banners"] },
      { key: "product_boxes", name: "Product Boxes", files: ["product_boxes"] },
    ],
  },
  { key: "strategy_copy", name: "05 Strategy and Copy" },
  {
    key: "low_ticket_course",
    name: "06 Low Ticket Course",
    children: [
      { key: "modules", name: "Modules" },
      { key: "bonuses", name: "Bonuses" },
    ],
  },
  { key: "high_ticket_training", name: "07 High Ticket Sales Training" },
  { key: "nurture", name: "08 Nurture", files: ["emails"] },
  { key: "onboarding", name: "09 Onboarding", responses: true },
];

export const starterLibraryFolders = (starter: DeliveryStarter): LibraryTemplateFolder[] => (starter === "coaching_funnels" ? COACHING_LIBRARY_FOLDERS : []);
