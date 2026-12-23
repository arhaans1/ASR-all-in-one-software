/**
 * The Meta Ads launcher's builder (docs/META_ADS.md "Launcher"): what can be chosen, the rules Meta enforces, and the
 * Marketing API payloads built from it. Pure and browser-safe: the builder UI, the server and the MCP tools share it.
 */
import { z } from "zod";

/** A launch record's state: draft → launching → (processing) → paused → active; failed keeps Meta's error. */
export type LaunchStatus = "draft" | "launching" | "processing" | "paused" | "active" | "failed";

// ── Campaign ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const LAUNCH_OBJECTIVES = [
  { id: "OUTCOME_TRAFFIC", label: "Traffic", note: "Send people to your website or landing page." },
  { id: "OUTCOME_LEADS", label: "Leads", note: "Website leads, counted by your Meta pixel's Lead (or another) event." },
  { id: "OUTCOME_SALES", label: "Sales", note: "Purchases (or another conversion) on your website, counted by your pixel." },
  { id: "OUTCOME_ENGAGEMENT", label: "Engagement", note: "Likes, comments, shares and video views on the ad." },
  { id: "OUTCOME_AWARENESS", label: "Awareness", note: "Show the ad to as many people as possible." },
] as const;
export type LaunchObjective = (typeof LAUNCH_OBJECTIVES)[number]["id"];
const OBJECTIVE_IDS = LAUNCH_OBJECTIVES.map((o) => o.id) as [LaunchObjective, ...LaunchObjective[]];

/** Performance goals per objective (website destination); the first is the default. */
export const OBJECTIVE_GOALS: Record<LaunchObjective, { id: string; label: string }[]> = {
  OUTCOME_TRAFFIC: [
    { id: "LANDING_PAGE_VIEWS", label: "Landing page views" },
    { id: "LINK_CLICKS", label: "Link clicks" },
    { id: "REACH", label: "Daily unique reach" },
    { id: "IMPRESSIONS", label: "Impressions" },
  ],
  OUTCOME_LEADS: [{ id: "OFFSITE_CONVERSIONS", label: "Conversions (pixel event)" }],
  OUTCOME_SALES: [
    { id: "OFFSITE_CONVERSIONS", label: "Conversions (pixel event)" },
    { id: "VALUE", label: "Conversion value" },
  ],
  OUTCOME_ENGAGEMENT: [
    { id: "POST_ENGAGEMENT", label: "Post engagement" },
    { id: "THRUPLAY", label: "ThruPlay (video views)" },
  ],
  OUTCOME_AWARENESS: [
    { id: "REACH", label: "Reach" },
    { id: "IMPRESSIONS", label: "Impressions" },
    { id: "AD_RECALL_LIFT", label: "Ad recall lift" },
    { id: "THRUPLAY", label: "ThruPlay (video views)" },
  ],
};
const ALL_GOALS = [...new Set(Object.values(OBJECTIVE_GOALS).flatMap((g) => g.map((x) => x.id)))] as [string, ...string[]];
/** Goals that need a pixel and a conversion event (promoted_object). */
export const PIXEL_GOALS = new Set(["OFFSITE_CONVERSIONS", "VALUE"]);

export const CONVERSION_EVENTS = [
  { id: "PURCHASE", label: "Purchase" },
  { id: "LEAD", label: "Lead" },
  { id: "COMPLETE_REGISTRATION", label: "Complete registration" },
  { id: "SCHEDULE", label: "Schedule" },
  { id: "CONTACT", label: "Contact" },
  { id: "SUBMIT_APPLICATION", label: "Submit application" },
  { id: "INITIATED_CHECKOUT", label: "Initiate checkout" },
  { id: "ADD_TO_CART", label: "Add to cart" },
  { id: "ADD_PAYMENT_INFO", label: "Add payment info" },
  { id: "START_TRIAL", label: "Start trial" },
  { id: "SUBSCRIBE", label: "Subscribe" },
  { id: "CONTENT_VIEW", label: "View content" },
  { id: "SEARCH", label: "Search" },
] as const;
const EVENT_IDS = CONVERSION_EVENTS.map((e) => e.id) as [string, ...string[]];

/** Special ad categories (declared on the campaign). Credit ads are part of FINANCIAL_PRODUCTS_SERVICES. */
export const SPECIAL_AD_CATEGORIES = [
  { id: "FINANCIAL_PRODUCTS_SERVICES", label: "Financial products and services (incl. credit)" },
  { id: "EMPLOYMENT", label: "Employment" },
  { id: "HOUSING", label: "Housing" },
  { id: "ISSUES_ELECTIONS_POLITICS", label: "Social issues, elections or politics" },
  { id: "ONLINE_GAMBLING_AND_GAMING", label: "Online gambling and gaming" },
] as const;
/** Housing, employment and financial ads: fixed ages and genders, interests only, 25 km+ city radius. */
export const RESTRICTED_CATEGORIES = new Set(["FINANCIAL_PRODUCTS_SERVICES", "EMPLOYMENT", "HOUSING"]);
/** EU countries: ads shown there need the "paid for by" and "beneficiary" (Digital Services Act). */
export const EU_COUNTRIES = new Set(["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"]);
const SPECIAL_IDS = SPECIAL_AD_CATEGORIES.map((c) => c.id) as [string, ...string[]];

export const CALL_TO_ACTIONS = [
  { id: "LEARN_MORE", label: "Learn more" },
  { id: "SIGN_UP", label: "Sign up" },
  { id: "BOOK_TRAVEL", label: "Book now" },
  { id: "SHOP_NOW", label: "Shop now" },
  { id: "ORDER_NOW", label: "Order now" },
  { id: "APPLY_NOW", label: "Apply now" },
  { id: "CONTACT_US", label: "Contact us" },
  { id: "GET_QUOTE", label: "Get quote" },
  { id: "GET_OFFER", label: "Get offer" },
  { id: "SUBSCRIBE", label: "Subscribe" },
  { id: "DOWNLOAD", label: "Download" },
  { id: "WATCH_MORE", label: "Watch more" },
  { id: "NO_BUTTON", label: "No button" },
] as const;
const CTA_IDS = CALL_TO_ACTIONS.map((c) => c.id) as [string, ...string[]];

// ── Placements ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Every position the Marketing API accepts, by publisher platform (targeting.<platform>_positions), as of v27.
 * Facebook video_feeds (v24) and Messenger Stories (v26) are gone. `unsupported` positions are listed so people see
 * them, but need a setup the launcher doesn't make (a Click-to-WhatsApp ad, WhatsApp marketing messages onboarding).
 */
export const PLACEMENT_PLATFORMS = [
  {
    id: "facebook",
    label: "Facebook",
    field: "facebook_positions",
    positions: [
      { id: "feed", label: "Feed" },
      { id: "profile_feed", label: "Profile feed" },
      { id: "marketplace", label: "Marketplace" },
      { id: "right_hand_column", label: "Right column (desktop)" },
      { id: "story", label: "Stories" },
      { id: "facebook_reels", label: "Reels" },
      { id: "facebook_reels_overlay", label: "Ads on Reels" },
      { id: "instream_video", label: "In-stream videos" },
      { id: "search", label: "Search results" },
      { id: "notification", label: "Notifications" },
    ],
  },
  {
    id: "instagram",
    label: "Instagram",
    field: "instagram_positions",
    positions: [
      { id: "stream", label: "Feed" },
      { id: "profile_feed", label: "Profile feed" },
      { id: "explore", label: "Explore" },
      { id: "explore_home", label: "Explore home" },
      { id: "story", label: "Stories" },
      { id: "reels", label: "Reels" },
      { id: "profile_reels", label: "Profile reels" },
      { id: "ig_search", label: "Search results" },
    ],
  },
  {
    id: "threads",
    label: "Threads",
    field: "threads_positions",
    positions: [{ id: "threads_stream", label: "Feed" }],
  },
  {
    id: "audience_network",
    label: "Audience Network",
    field: "audience_network_positions",
    positions: [
      { id: "classic", label: "Native, banner and interstitial" },
      { id: "rewarded_video", label: "Rewarded videos" },
    ],
  },
  {
    id: "messenger",
    label: "Messenger",
    field: "messenger_positions",
    positions: [{ id: "sponsored_messages", label: "Sponsored messages" }],
  },
  {
    id: "whatsapp",
    label: "WhatsApp",
    field: "whatsapp_positions",
    positions: [
      { id: "status", label: "Status", unsupported: "WhatsApp Status needs a Click-to-WhatsApp ad, which the launcher doesn't make yet." },
      { id: "marketing_messages", label: "Marketing messages", unsupported: "WhatsApp marketing messages need the ad account to be onboarded for them in Meta." },
    ],
  },
] as const satisfies readonly { id: string; label: string; field: string; positions: readonly { id: string; label: string; unsupported?: string }[] }[];
export type PlacementPlatform = (typeof PLACEMENT_PLATFORMS)[number]["id"];
const PLATFORM_IDS = PLACEMENT_PLATFORMS.map((p) => p.id) as [PlacementPlatform, ...PlacementPlatform[]];
export const positionsOf = (platform: PlacementPlatform): readonly string[] => PLACEMENT_PLATFORMS.find((p) => p.id === platform)!.positions.map((x) => x.id);
const unsupportedReason = (platform: PlacementPlatform, position: string): string | null => {
  const pos = PLACEMENT_PLATFORMS.find((p) => p.id === platform)?.positions.find((x) => x.id === position) as { unsupported?: string } | undefined;
  return pos?.unsupported ?? null;
};

/**
 * Meta's placement pairing rules (Marketing API placement targeting): some positions only run alongside another one.
 * `needs` lists alternatives; at least one must be selected too.
 */
export const PLACEMENT_PAIRING: { platform: PlacementPlatform; position: string; needs: { platform: PlacementPlatform; position: string }[]; why: string }[] = [
  { platform: "audience_network", position: "classic", needs: [{ platform: "facebook", position: "feed" }], why: "Audience Network can't run on its own: add Facebook Feed." },
  { platform: "audience_network", position: "rewarded_video", needs: [{ platform: "facebook", position: "feed" }], why: "Audience Network can't run on its own: add Facebook Feed." },
  { platform: "facebook", position: "story", needs: [{ platform: "facebook", position: "feed" }, { platform: "instagram", position: "story" }], why: "Facebook Stories needs Facebook Feed or Instagram Stories." },
  { platform: "facebook", position: "marketplace", needs: [{ platform: "facebook", position: "feed" }], why: "Facebook Marketplace needs Facebook Feed." },
  { platform: "facebook", position: "search", needs: [{ platform: "facebook", position: "feed" }], why: "Facebook search results need Facebook Feed." },
  { platform: "facebook", position: "profile_feed", needs: [{ platform: "facebook", position: "feed" }], why: "Facebook profile feed needs Facebook Feed." },
  { platform: "facebook", position: "notification", needs: [{ platform: "facebook", position: "feed" }], why: "Facebook notifications need Facebook Feed." },
  { platform: "threads", position: "threads_stream", needs: [{ platform: "instagram", position: "stream" }], why: "Threads needs Instagram Feed." },
  { platform: "whatsapp", position: "status", needs: [{ platform: "instagram", position: "story" }], why: "WhatsApp Status needs Instagram Stories." },
];

/** Positions that only show video ads (left out automatically for image ads). */
export const VIDEO_ONLY_POSITIONS = new Set(["facebook:instream_video", "audience_network:rewarded_video"]);

export type PlacementInput = { mode: "automatic" | "manual"; positions: Partial<Record<PlacementPlatform, string[]>>; devices: ("mobile" | "desktop")[] };

/** The problems with a manual placement choice (empty when it's fine). */
export function placementProblems(p: PlacementInput, format: "image" | "video" = "image"): string[] {
  if (p.mode === "automatic") return [];
  const out: string[] = [];
  const has = (platform: PlacementPlatform, position: string) => (p.positions[platform] ?? []).includes(position);
  const chosen: string[] = [];
  for (const platform of PLATFORM_IDS) {
    const allowed = positionsOf(platform);
    for (const pos of p.positions[platform] ?? []) {
      if (!allowed.includes(pos)) out.push(`“${pos}” isn't a ${platform} position.`);
      else if (unsupportedReason(platform, pos)) out.push(unsupportedReason(platform, pos)!);
      else if (format === "image" && VIDEO_ONLY_POSITIONS.has(`${platform}:${pos}`)) out.push(`${labelOf(platform, pos)} only shows video ads.`);
      else chosen.push(`${platform}:${pos}`);
    }
  }
  if (chosen.length === 0) out.push("Pick at least one placement, or use Advantage+ (automatic) placements.");
  for (const rule of PLACEMENT_PAIRING) if (has(rule.platform, rule.position) && !rule.needs.some((n) => has(n.platform, n.position))) out.push(rule.why);
  if (has("messenger", "sponsored_messages") && chosen.length > 1) out.push("Sponsored messages can't be combined with other placements.");
  if (has("facebook", "story") && !p.devices.includes("mobile")) out.push("Facebook Stories needs mobile devices.");
  if (format === "video" && chosen.length === 1 && chosen[0] === "facebook:right_hand_column") out.push("The right column can't be the only placement for a video ad.");
  if (!p.devices.length) out.push("Pick mobile, desktop or both.");
  if (p.devices.length === 1 && p.devices[0] === "mobile" && chosen.length === 1 && chosen[0] === "facebook:right_hand_column") out.push("The right column only shows on desktop.");
  return [...new Set(out)];
}
export function labelOf(platform: PlacementPlatform, position: string) {
  const pl = PLACEMENT_PLATFORMS.find((x) => x.id === platform);
  const pos = pl?.positions.find((x) => x.id === position);
  return `${pl?.label ?? platform} ${pos?.label ?? position}`;
}

/** The targeting fields for a placement choice: nothing for Advantage+ placements (Meta picks), else every list. */
export function placementTargeting(p: PlacementInput, format: "image" | "video" = "image"): Record<string, string[]> {
  if (p.mode === "automatic") return {};
  const out: Record<string, string[]> = {};
  const platforms: string[] = [];
  for (const pl of PLACEMENT_PLATFORMS) {
    const list = (p.positions[pl.id] ?? []).filter((pos) => (positionsOf(pl.id) as string[]).includes(pos) && !(format === "image" && VIDEO_ONLY_POSITIONS.has(`${pl.id}:${pos}`)));
    if (!list.length) continue;
    platforms.push(pl.id);
    out[pl.field] = [...new Set(list)];
  }
  out.publisher_platforms = platforms;
  out.device_platforms = [...new Set(p.devices)];
  return out;
}

// ── Advantage+ creative ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * degrees_of_freedom_spec.creative_features_spec keys documented in Meta's Advantage+ creative guide (v27). Meta turns
 * several on by default (and may switch product_extensions on by itself), so every key that fits the format is sent
 * explicitly as OPT_IN or OPT_OUT. `ai` marks generative features (they change the media): off unless picked.
 */
export const CREATIVE_FEATURES = [
  { key: "adapt_to_placement", label: "Adapt to placement (9:16 for Stories and Reels)", formats: ["image", "video"] },
  { key: "add_text_overlay", label: "Add text overlay", formats: ["image", "video"] },
  { key: "creative_stickers", label: "Creative stickers", formats: ["image", "video"] },
  { key: "description_automation", label: "Add descriptions", formats: ["image", "video"] },
  { key: "enhance_cta", label: "Enhance call to action", formats: ["image", "video"] },
  { key: "inline_comment", label: "Relevant comments", formats: ["image", "video"] },
  { key: "media_type_automation", label: "Dynamic media", formats: ["image", "video"] },
  { key: "pac_relaxation", label: "Relax placement customisation", formats: ["image", "video"] },
  { key: "product_extensions", label: "Product showcase (catalog items)", formats: ["image", "video"] },
  { key: "reveal_details_over_time", label: "Reveal details over time", formats: ["image", "video"] },
  { key: "text_optimizations", label: "Text improvements", formats: ["image", "video"] },
  { key: "text_translation", label: "Translate text", formats: ["image", "video"] },
  { key: "image_touchups", label: "Visual touch-ups", formats: ["image"] },
  { key: "image_brightness_and_contrast", label: "Adjust brightness and contrast", formats: ["image"] },
  { key: "image_text_translation", label: "Translate text in the image", formats: ["image"] },
  { key: "image_templates", label: "Add overlays (generated)", formats: ["image"], ai: true },
  { key: "image_animation", label: "Image animation (generated)", formats: ["image"], ai: true },
  { key: "image_background_gen", label: "Generate backgrounds", formats: ["image"], ai: true },
  { key: "image_uncrop", label: "Expand image (generated)", formats: ["image"], ai: true },
  { key: "video_auto_crop", label: "Crop video to fit", formats: ["video"] },
  { key: "video_filtering", label: "Video filters", formats: ["video"] },
  { key: "video_uncrop", label: "Expand video (generated)", formats: ["video"], ai: true },
  { key: "translate_voiceover", label: "Translate voice-over (generated)", formats: ["video"], ai: true },
] as const satisfies readonly { key: string; label: string; formats: readonly ("image" | "video")[]; ai?: boolean }[];
export type CreativeFeatureKey = (typeof CREATIVE_FEATURES)[number]["key"];

export type AdvantageCreativeInput = { enabled: boolean; features: Partial<Record<string, boolean>>; music: boolean };

/** Whether a feature is on: never when the master switch is off; generative ones only when picked; the rest unless turned off. */
export function creativeFeatureOn(a: AdvantageCreativeInput, key: string): boolean {
  if (!a.enabled) return false;
  const f = CREATIVE_FEATURES.find((x) => x.key === key) as { ai?: boolean } | undefined;
  return f?.ai ? a.features[key] === true : a.features[key] !== false;
}

type Enroll = { enroll_status: "OPT_IN" | "OPT_OUT"; action_metadata?: { type: "MANUAL" } };
/** The creative's Advantage+ settings: every feature for this format sent as OPT_IN or OPT_OUT. */
export function creativeFeaturesSpec(a: AdvantageCreativeInput, format: "image" | "video"): Record<string, Enroll> {
  const out: Record<string, Enroll> = {};
  for (const f of CREATIVE_FEATURES) {
    if (!(f.formats as readonly string[]).includes(format)) continue;
    const on = creativeFeatureOn(a, f.key);
    // v27: product showcase stays off only with a manual opt-out.
    out[f.key] = on ? { enroll_status: "OPT_IN" } : f.key === "product_extensions" ? { enroll_status: "OPT_OUT", action_metadata: { type: "MANUAL" } } : { enroll_status: "OPT_OUT" };
  }
  return out;
}

// ── UTM builder ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Meta's URL parameter macros, filled in when someone clicks (names are as they were when the ad first published). */
export const URL_MACROS = ["{{campaign.name}}", "{{campaign.id}}", "{{adset.name}}", "{{adset.id}}", "{{ad.name}}", "{{ad.id}}", "{{placement}}", "{{site_source_name}}"] as const;

/**
 * The ids and names every ad carries besides the five UTMs (unless `ids` is off), under the keys the tracker stores
 * (docs/FORMS.md "Tracking"), so each lead shows its campaign, ad set and ad with their ids, the placement and the app.
 */
export const META_ID_PARAMS: readonly (readonly [string, string])[] = [
  ["utm_id", "{{campaign.id}}"],
  ["utm_campaign_id", "{{campaign.id}}"],
  ["utm_adset", "{{adset.name}}"],
  ["utm_adset_id", "{{adset.id}}"],
  ["utm_ad", "{{ad.name}}"],
  ["utm_ad_id", "{{ad.id}}"],
  ["placement", "{{placement}}"],
  ["site_source_name", "{{site_source_name}}"],
];

export type UtmInput = { source: string; medium: string; campaign: string; content: string; term: string; ids?: boolean; extra: { key: string; value: string }[] };
export const DEFAULT_UTM: UtmInput & { ids: boolean } = { source: "facebook", medium: "paid_social", campaign: "{{campaign.name}}", content: "{{ad.name}}", term: "{{adset.name}}", ids: true, extra: [] };

/** The creative's url_tags ("utm_source=facebook&utm_campaign={{campaign.name}}…"): values encoded, macros kept as they are. */
export function buildUrlTags(u: UtmInput): string {
  const enc = (v: string) => v.split(/(\{\{[a-z_.]+\}\})/).map((part) => (/^\{\{[a-z_.]+\}\}$/.test(part) ? part : encodeURIComponent(part))).join("");
  const pairs: [string, string][] = [
    ["utm_source", u.source],
    ["utm_medium", u.medium],
    ["utm_campaign", u.campaign],
    ["utm_content", u.content],
    ["utm_term", u.term],
    ...u.extra.map((e) => [e.key, e.value] as [string, string]),
  ];
  // The ids and names (on unless turned off), except where an extra parameter already sets that key.
  if (u.ids !== false) for (const [k, v] of META_ID_PARAMS) if (!pairs.some(([x]) => x.trim().toLowerCase() === k)) pairs.push([k, v]);
  return pairs
    .filter(([k, v]) => k.trim() && v.trim())
    .map(([k, v]) => `${encodeURIComponent(k.trim())}=${enc(v.trim())}`)
    .join("&");
}

// ── The builder's input ──────────────────────────────────────────────────────────────────────────────────────────

const metaId = z.string().regex(/^\d{1,30}$/, "Not a Meta id");
const country = z.string().regex(/^[A-Z]{2}$/, "Use two-letter country codes");
const text = (max: number) => z.string().trim().max(max);
const httpsUrl = z
  .string()
  .trim()
  .max(1000)
  .refine((v) => /^https?:\/\/[^\s]+\.[^\s]+/i.test(v), "Enter the full web address, starting with https://");

export const metaLaunchInput = z.object({
  identity: z.object({
    pageId: metaId,
    pageName: text(200).default(""),
    instagramUserId: metaId.nullable().default(null),
    instagramUsername: text(100).nullable().default(null),
  }),
  campaign: z.object({
    name: text(200).min(1, "Name the campaign"),
    objective: z.enum(OBJECTIVE_IDS),
    specialAdCategories: z.array(z.enum(SPECIAL_IDS)).max(4).default([]),
    specialAdCategoryCountries: z.array(country).max(50).default([]),
  }),
  budget: z.object({
    /** campaign: Advantage+ campaign budget (CBO); adset: the ad set's own budget. */
    level: z.enum(["campaign", "adset"]).default("campaign"),
    type: z.enum(["daily", "lifetime"]).default("daily"),
    /** In the ad account's currency (e.g. rupees), not paise. */
    amount: z.number().positive("Enter a budget").max(100_000_000),
  }),
  adset: z.object({
    name: text(200).min(1, "Name the ad set"),
    optimizationGoal: z.enum(ALL_GOALS),
    pixelId: metaId.nullable().default(null),
    conversionEvent: z.enum(EVENT_IDS).nullable().default(null),
    startTime: z.string().datetime({ offset: true }).nullable().default(null),
    endTime: z.string().datetime({ offset: true }).nullable().default(null),
    locations: z.object({
      countries: z.array(country).max(25).default([]),
      regions: z.array(z.object({ key: z.string().regex(/^\d{1,20}$/), name: text(200) })).max(200).default([]),
      cities: z.array(z.object({ key: z.string().regex(/^\d{1,20}$/), name: text(200), radiusKm: z.number().int().min(1).max(80).nullable().default(null) })).max(250).default([]),
    }),
    ageMin: z.number().int().min(13).max(65).default(18),
    ageMax: z.number().int().min(13).max(65).default(65),
    gender: z.enum(["all", "male", "female"]).default("all"),
    /** Detailed targeting from targetingsearch: interests, behaviours, demographics… (`type` is the flexible_spec key). */
    interests: z
      .array(z.object({ id: metaId, name: text(200), type: z.enum(["interests", "behaviors", "life_events", "industries", "income", "family_statuses", "user_device", "user_os", "work_employers", "work_positions", "education_schools", "education_majors"]).default("interests") }))
      .max(100)
      .default([]),
    /** Advantage+ audience: Meta may go beyond the age, gender and interests as suggestions. */
    advantageAudience: z.boolean().default(false),
    /** EU audiences (Digital Services Act): who pays for the ads and who benefits (usually the business name). */
    dsaPayor: text(100).default(""),
    dsaBeneficiary: text(100).default(""),
    placements: z.object({
      mode: z.enum(["automatic", "manual"]).default("automatic"),
      positions: z.partialRecord(z.enum(PLATFORM_IDS), z.array(z.string().max(40)).max(20)).default({}),
      devices: z.array(z.enum(["mobile", "desktop"])).max(2).default(["mobile", "desktop"]),
    }),
  }),
  ad: z.object({
    name: text(200).min(1, "Name the ad"),
    format: z.enum(["image", "video"]),
    /** The media library file (its storage path, "<sub_account_id>/<folder>/<file>"). */
    mediaPath: z.string().min(10, "Pick an image or video from the Library").max(500),
    primaryText: text(2200).min(1, "Write the primary text"),
    headline: text(255).default(""),
    description: text(255).default(""),
    callToAction: z.enum(CTA_IDS).default("LEARN_MORE"),
    url: httpsUrl,
    utm: z
      .object({ source: text(200), medium: text(200), campaign: text(200), content: text(200), term: text(200), ids: z.boolean().default(true), extra: z.array(z.object({ key: z.string().trim().regex(/^[A-Za-z0-9_.-]{0,50}$/), value: text(200) })).max(10).default([]) })
      .default(DEFAULT_UTM),
    advantageCreative: z.object({ enabled: z.boolean().default(false), features: z.record(z.string(), z.boolean()).default({}), music: z.boolean().default(false) }).default({ enabled: false, features: {}, music: false }),
  }),
});
export type MetaLaunchInput = z.input<typeof metaLaunchInput>;
export type MetaLaunch = z.output<typeof metaLaunchInput>;

/** The business rules Meta enforces (beyond the shape): human-readable problems, empty when it can launch. */
export function launchProblems(l: MetaLaunch, now = new Date()): string[] {
  const out: string[] = [];
  const goals = OBJECTIVE_GOALS[l.campaign.objective].map((g) => g.id);
  if (!goals.includes(l.adset.optimizationGoal)) out.push(`${l.adset.optimizationGoal} isn't a goal for ${l.campaign.objective.replace("OUTCOME_", "").toLowerCase()} campaigns.`);
  if (PIXEL_GOALS.has(l.adset.optimizationGoal)) {
    if (!l.adset.pixelId) out.push("Pick the Meta pixel (dataset) that counts the conversions.");
    if (!l.adset.conversionEvent) out.push("Pick the conversion event to optimise for.");
  }
  if (l.adset.optimizationGoal === "THRUPLAY" && l.ad.format !== "video") out.push("ThruPlay needs a video ad.");
  const special = l.campaign.specialAdCategories.length > 0;
  if (special && !l.campaign.specialAdCategoryCountries.length) out.push("Special ad categories need the countries the ads run in.");
  const restricted = l.campaign.specialAdCategories.some((c) => RESTRICTED_CATEGORIES.has(c));
  if (restricted && (l.adset.ageMin !== 18 || l.adset.ageMax !== 65)) out.push("Housing, employment and financial ads must target ages 18 to 65+.");
  if (restricted && l.adset.gender !== "all") out.push("Housing, employment and financial ads must target all genders.");
  if (restricted && l.adset.interests.some((i) => i.type !== "interests")) out.push("Housing, employment and financial ads can use interests only (no behaviours or demographics).");
  if (restricted && l.adset.locations.cities.some((c) => (c.radiusKm ?? 0) < 25)) out.push("Housing, employment and financial ads need a radius of at least 25 km around each city.");
  const eu = l.adset.locations.countries.some((c) => EU_COUNTRIES.has(c));
  if (eu && (!l.adset.dsaPayor || !l.adset.dsaBeneficiary)) out.push("Ads shown in the EU need “Paid for by” and “Beneficiary” names.");
  if (l.adset.ageMin > l.adset.ageMax) out.push("The minimum age is above the maximum.");
  if (l.adset.ageMin < 18) out.push("The minimum age is 18.");
  if (l.adset.advantageAudience && l.adset.ageMin > 25) out.push("With Advantage+ audience, the minimum age can be at most 25 (your age range becomes a suggestion).");
  if (l.adset.advantageAudience && l.adset.ageMax !== 65) out.push("With Advantage+ audience, the maximum age is 65+ (your age range becomes a suggestion).");
  const loc = l.adset.locations;
  if (!loc.countries.length && !loc.regions.length && !loc.cities.length) out.push("Add at least one location.");
  const start = l.adset.startTime ? new Date(l.adset.startTime) : null;
  const end = l.adset.endTime ? new Date(l.adset.endTime) : null;
  if (l.budget.type === "lifetime" && !end) out.push("A lifetime budget needs an end date.");
  if (start && end && end.getTime() - start.getTime() < 24 * 3600_000) out.push("The schedule must be at least a day long.");
  if (end && end.getTime() < now.getTime() + 3600_000) out.push("The end date must be in the future.");
  out.push(...placementProblems(l.adset.placements, l.ad.format));
  if (l.ad.mediaPath.includes("..")) out.push("Pick the image or video again from the Library.");
  return out;
}

/** Parses the builder's input and checks Meta's rules: { ok, value } or the first problems. */
export function checkLaunchInput(input: unknown, now = new Date()): { ok: true; value: MetaLaunch } | { ok: false; problems: string[] } {
  const r = metaLaunchInput.safeParse(input);
  if (!r.success) return { ok: false, problems: r.error.issues.slice(0, 8).map((i) => `${i.path.join(".")}: ${i.message}`) };
  const problems = launchProblems(r.data, now);
  return problems.length ? { ok: false, problems } : { ok: true, value: r.data };
}

// ── Marketing API payloads ───────────────────────────────────────────────────────────────────────────────────────

/** Currencies Meta counts in whole units (no cents); every other is sent in cents / paise. */
const WHOLE_UNIT = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);
export const toMinorUnits = (amount: number, currency: string) => Math.round(WHOLE_UNIT.has(currency.toUpperCase()) ? amount : amount * 100);
/** Meta's minor units (or whole units for currencies without cents) back to an amount in the account's currency. */
export const fromMinorUnits = (minor: number, currency: string) => (WHOLE_UNIT.has(currency.toUpperCase()) ? minor : minor / 100);

const budgetField = (l: MetaLaunch, currency: string) => ({ [l.budget.type === "daily" ? "daily_budget" : "lifetime_budget"]: toMinorUnits(l.budget.amount, currency) });

export function campaignParams(l: MetaLaunch, currency: string): Record<string, unknown> {
  return {
    name: l.campaign.name,
    objective: l.campaign.objective,
    status: "PAUSED",
    buying_type: "AUCTION",
    special_ad_categories: l.campaign.specialAdCategories,
    ...(l.campaign.specialAdCategories.length ? { special_ad_category_country: l.campaign.specialAdCategoryCountries } : {}),
    ...(l.budget.level === "campaign" ? { ...budgetField(l, currency), bid_strategy: "LOWEST_COST_WITHOUT_CAP" } : { is_adset_budget_sharing_enabled: false }),
  };
}

export function targetingSpec(l: MetaLaunch): Record<string, unknown> {
  const a = l.adset;
  const geo: Record<string, unknown> = {};
  if (a.locations.countries.length) geo.countries = a.locations.countries;
  if (a.locations.regions.length) geo.regions = a.locations.regions.map((r) => ({ key: r.key }));
  if (a.locations.cities.length) geo.cities = a.locations.cities.map((c) => ({ key: c.key, ...(c.radiusKm ? { radius: c.radiusKm, distance_unit: "kilometer" } : {}) }));
  geo.location_types = ["home", "recent"];
  const flexible: Record<string, { id: string; name: string }[]> = {};
  for (const i of a.interests) (flexible[i.type] ??= []).push({ id: i.id, name: i.name });
  return {
    geo_locations: geo,
    age_min: a.ageMin,
    age_max: a.ageMax,
    ...(a.gender === "male" ? { genders: [1] } : a.gender === "female" ? { genders: [2] } : {}),
    ...(Object.keys(flexible).length ? { flexible_spec: [flexible] } : {}),
    // v27 widens Sales ad sets beyond the chosen devices unless told not to.
    targeting_automation: { advantage_audience: a.advantageAudience ? 1 : 0, ...(a.placements.mode === "manual" && a.placements.devices.length === 1 ? { individual_setting: { device: 0 } } : {}) },
    ...placementTargeting(a.placements, l.ad.format),
  };
}

const destinationType = (objective: LaunchObjective, goal: string): string | null =>
  objective === "OUTCOME_TRAFFIC" || objective === "OUTCOME_LEADS" || objective === "OUTCOME_SALES" ? "WEBSITE" : objective === "OUTCOME_ENGAGEMENT" ? (goal === "THRUPLAY" ? "ON_VIDEO" : "ON_POST") : null;

function promotedObject(l: MetaLaunch): Record<string, string> | null {
  const a = l.adset;
  if (PIXEL_GOALS.has(a.optimizationGoal) && a.pixelId && a.conversionEvent) return { pixel_id: a.pixelId, custom_event_type: a.conversionEvent };
  if (l.campaign.objective === "OUTCOME_AWARENESS") return { page_id: l.identity.pageId };
  return null;
}

export function adsetParams(l: MetaLaunch, campaignId: string, currency: string): Record<string, unknown> {
  const a = l.adset;
  const goal = a.optimizationGoal;
  return {
    name: a.name,
    campaign_id: campaignId,
    status: "PAUSED",
    optimization_goal: goal,
    billing_event: "IMPRESSIONS",
    ...(destinationType(l.campaign.objective, goal) ? { destination_type: destinationType(l.campaign.objective, goal) } : {}),
    ...(promotedObject(l) ? { promoted_object: promotedObject(l) } : {}),
    ...(l.budget.level === "adset" ? { ...budgetField(l, currency), bid_strategy: "LOWEST_COST_WITHOUT_CAP" } : {}),
    ...(a.startTime ? { start_time: a.startTime } : {}),
    ...(a.endTime ? { end_time: a.endTime } : {}),
    ...(l.adset.locations.countries.some((c) => EU_COUNTRIES.has(c)) ? { dsa_payor: a.dsaPayor, dsa_beneficiary: a.dsaBeneficiary } : {}),
    targeting: targetingSpec(l),
  };
}

export type LaunchMedia = { kind: "image"; imageHash: string } | { kind: "video"; videoId: string; thumbnailUrl: string | null; thumbnailHash?: string | null };

export function creativeParams(l: Pick<MetaLaunch, "ad" | "identity">, media: LaunchMedia, name = `${l.ad.name} (creative)`): Record<string, unknown> {
  const ad = l.ad;
  const cta = ad.callToAction === "NO_BUTTON" ? null : { type: ad.callToAction, value: { link: ad.url } };
  const story: Record<string, unknown> = { page_id: l.identity.pageId };
  if (l.identity.instagramUserId) story.instagram_user_id = l.identity.instagramUserId;
  if (media.kind === "image") {
    story.link_data = {
      link: ad.url,
      message: ad.primaryText,
      image_hash: media.imageHash,
      ...(ad.headline ? { name: ad.headline } : {}),
      ...(ad.description ? { description: ad.description } : {}),
      ...(cta ? { call_to_action: cta } : {}),
    };
  } else {
    story.video_data = {
      video_id: media.videoId,
      message: ad.primaryText,
      ...(media.thumbnailHash ? { image_hash: media.thumbnailHash } : media.thumbnailUrl ? { image_url: media.thumbnailUrl } : {}),
      ...(ad.headline ? { title: ad.headline } : {}),
      ...(ad.description ? { link_description: ad.description } : {}),
      call_to_action: cta ?? { type: "LEARN_MORE", value: { link: ad.url } },
    };
  }
  const tags = buildUrlTags(ad.utm);
  return {
    name,
    object_story_spec: story,
    ...(tags ? { url_tags: tags } : {}),
    degrees_of_freedom_spec: { creative_features_spec: creativeFeaturesSpec(ad.advantageCreative, ad.format) },
    // Music isn't a creative feature: random music is asset_feed_spec.audios [{type: random}]; an empty list turns it off.
    asset_feed_spec: { audios: ad.advantageCreative.enabled && ad.advantageCreative.music ? [{ type: "random" }] : [] },
  };
}

export function adParams(l: Pick<MetaLaunch, "ad">, adsetId: string, creativeId: string): Record<string, unknown> {
  return { name: l.ad.name, adset_id: adsetId, creative: { creative_id: creativeId }, status: "PAUSED" };
}

/** A starting point for the builder. */
export function defaultLaunchInput(o: { pageId?: string; pageName?: string; instagramUserId?: string | null; instagramUsername?: string | null; country?: string } = {}): MetaLaunchInput {
  const day = new Date().toISOString().slice(0, 10);
  return {
    identity: { pageId: o.pageId ?? "", pageName: o.pageName ?? "", instagramUserId: o.instagramUserId ?? null, instagramUsername: o.instagramUsername ?? null },
    campaign: { name: `Traffic ${day}`, objective: "OUTCOME_TRAFFIC", specialAdCategories: [], specialAdCategoryCountries: [] },
    budget: { level: "campaign", type: "daily", amount: 500 },
    adset: {
      name: "Ad set 1",
      optimizationGoal: "LANDING_PAGE_VIEWS",
      pixelId: null,
      conversionEvent: null,
      startTime: null,
      endTime: null,
      locations: { countries: [o.country ?? "IN"], regions: [], cities: [] },
      ageMin: 18,
      ageMax: 65,
      gender: "all",
      interests: [],
      advantageAudience: false,
      dsaPayor: o.pageName ?? "",
      dsaBeneficiary: o.pageName ?? "",
      placements: { mode: "automatic", positions: {}, devices: ["mobile", "desktop"] },
    },
    ad: { name: "Ad 1", format: "image", mediaPath: "", primaryText: "", headline: "", description: "", callToAction: "LEARN_MORE", url: "", utm: DEFAULT_UTM, advantageCreative: { enabled: false, features: {}, music: false } },
  };
}
