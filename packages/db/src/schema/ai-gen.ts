import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * AI generators (docs/AI-GENERATORS.md). Provider keys live per agency (client accounts use their
 * agency's keys unless they add their own in Settings → AI, docs/AI-CONNECTION.md), encrypted by the app like ai_credentials; the encrypted column is never readable
 * through the API roles. Usage is logged per call with its real cost from a versioned price book,
 * and each client account can have a monthly cap (warn at 80%, stop at 100%).
 */
export const agencyAiKeys = pgTable(
  "agency_ai_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    encryptedKey: text("encrypted_key").notNull(),
    keyHint: text("key_hint").notNull(),
    /** The model client accounts use with this key for single-call features (page writing, AI replies...); null = the provider's default. */
    model: text("model"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("agency_ai_keys_provider_key").on(t.agencyId, t.provider), check("agency_ai_keys_provider_check", sql`${t.provider} in ('anthropic', 'openai', 'xai', 'openrouter')`)],
);

/** Which provider and model each job type uses (no row: the default in @asr/core ai-gen). */
export const agencyAiRouting = pgTable(
  "agency_ai_routing",
  {
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    jobType: text("job_type").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.agencyId, t.jobType] }),
    check("agency_ai_routing_job_check", sql`${t.jobType} in ('copy', 'page_build', 'image', 'vision_qa')`),
    check("agency_ai_routing_provider_check", sql`${t.provider} in ('anthropic', 'openai', 'xai', 'openrouter')`),
  ],
);

/**
 * Prices per model, versioned (a change adds a version; old usage keeps the price it was charged
 * at). agency_id null: the platform's rates; an agency row overrides them for that agency.
 */
export const aiPriceBook = pgTable(
  "ai_price_book",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").references(() => agencies.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    version: integer("version").notNull().default(1),
    /** USD per million tokens. */
    inputPerMtok: numeric("input_per_mtok", { precision: 12, scale: 6 }).notNull().default("0"),
    outputPerMtok: numeric("output_per_mtok", { precision: 12, scale: 6 }).notNull().default("0"),
    cacheReadPerMtok: numeric("cache_read_per_mtok", { precision: 12, scale: 6 }).notNull().default("0"),
    cacheWritePerMtok: numeric("cache_write_per_mtok", { precision: 12, scale: 6 }).notNull().default("0"),
    /** USD per image by quality, e.g. { "low": 0.02, "medium": 0.04, "high": 0.08 }. */
    perImage: jsonb("per_image").$type<Record<string, number>>().notNull().default({}),
    /** Batch API discount (0.5 = half price). */
    batchMultiplier: numeric("batch_multiplier", { precision: 6, scale: 4 }).notNull().default("1"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("ai_price_book_version_key").on(t.agencyId, t.provider, t.model, t.version).nullsNotDistinct(), index("ai_price_book_model_idx").on(t.provider, t.model)],
);

/** One AI call: tokens, images and what it cost (computed in the database from the price book). */
export const aiUsageEvents = pgTable(
  "ai_usage_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    jobId: uuid("job_id"),
    projectId: uuid("project_id"),
    userId: uuid("user_id").references(() => profiles.id, { onDelete: "set null" }),
    jobType: text("job_type").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    imageCount: integer("image_count").notNull().default(0),
    quality: text("quality"),
    batch: integer("batch").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull(),
    priceId: uuid("price_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_usage_events_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("ai_usage_events_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("ai_usage_events_agency_idx").on(t.agencyId, t.createdAt.desc()),
  ],
);

/** A client account's monthly AI budget (USD). Warned once a month at 80%; new jobs stop at 100%. */
export const aiBudgets = pgTable(
  "ai_budgets",
  {
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").primaryKey(),
    /** null: no cap. */
    monthlyCapUsd: numeric("monthly_cap_usd", { precision: 12, scale: 2 }),
    /** "YYYY-MM" of the last 80% warning (so it's sent once a month). */
    warnedMonth: text("warned_month"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_budgets_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("ai_budgets_cap_check", sql`${t.monthlyCapUsd} is null or ${t.monthlyCapUsd} >= 0`),
  ],
);

/**
 * A generator's skill (system prompt + reference files), versioned. agency_id null: the platform's
 * default; an agency's own row overrides it (only its owner edits: ai_skills.manage). Old versions
 * stay so in-flight jobs are reproducible. Binary assets live in Storage at ai-skills/{slug}/v{n}/.
 */
export const aiSkills = pgTable(
  "ai_skills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").references(() => agencies.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    kind: text("kind").notNull(),
    jobType: text("job_type").notNull(),
    systemPrompt: text("system_prompt").notNull(),
    /** Text reference files, in the cached prompt prefix: [{ path, content }]. */
    references: jsonb("references").$type<{ path: string; content: string }[]>().notNull().default([]),
    /** Other skills whose text is included too (e.g. the persuasion playbook). */
    dependsOn: text("depends_on").array().notNull().default(sql`'{}'::text[]`),
    storagePrefix: text("storage_prefix"),
    version: integer("version").notNull().default(1),
    status: text("status").notNull().default("active"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("ai_skills_version_key").on(t.agencyId, t.slug, t.version).nullsNotDistinct(),
    check("ai_skills_kind_check", sql`${t.kind} in ('copy', 'page_build', 'image')`),
    check("ai_skills_status_check", sql`${t.status} in ('active', 'archived')`),
    check("ai_skills_slug_check", sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]{1,79}$'`),
    index("ai_skills_slug_idx").on(t.slug),
  ],
);

/**
 * One generator run in a client account. Steps run in the background (the job runner), one model
 * call at a time, with the progress in `state` so a revision re-runs from the last accepted point.
 */
export const aiJobs = pgTable(
  "ai_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    kind: text("kind").notNull(),
    status: text("status").notNull().default("queued"),
    skillId: uuid("skill_id").references(() => aiSkills.id, { onDelete: "set null" }),
    funnelId: uuid("funnel_id"),
    /** The Project Studio item this job writes (its copy document). */
    itemId: uuid("item_id"),
    input: jsonb("input").$type<Record<string, unknown>>().notNull().default({}),
    state: jsonb("state").$type<Record<string, unknown>>().notNull().default({}),
    output: jsonb("output").$type<Record<string, unknown>>().notNull().default({}),
    feedback: text("feedback"),
    error: text("error"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    attempts: integer("attempts").notNull().default(0),
    /** Not before this time (a Batch job waiting on the provider). */
    runAfter: timestamp("run_after", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_jobs_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("ai_jobs_kind_check", sql`${t.kind} in ('sales_copy', 'ad_copy', 'page_build', 'mockups', 'lms_banners', 'image_ads', 'nurture')`),
    check("ai_jobs_status_check", sql`${t.status} in ('queued', 'running', 'needs_review', 'revising', 'completed', 'failed', 'cancelled')`),
    index("ai_jobs_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("ai_jobs_queue_idx").on(t.status, t.updatedAt),
  ],
);

/**
 * The Library's folders (docs/ONBOARDING-REVAMP.md §4): one tree per client account. Top-level rows are the tabs.
 * `system_key` marks the fixed structure of managed accounts ("ads", "ads/image_ads"): never deleted or moved, renamed
 * or hidden only by agency people. `funnel_id`: the folder made for a funnel inside 03 Funnel. Sibling names are
 * unique (case-insensitive), so a path like "05 Strategy and Copy/Landing page copy" names one folder.
 */
export const mediaFolders = pgTable(
  "media_folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    parentId: uuid("parent_id"),
    name: text("name").notNull(),
    systemKey: text("system_key"),
    funnelId: uuid("funnel_id"),
    position: integer("position").notNull().default(1000),
    hidden: boolean("hidden").notNull().default(false),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "media_folders_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("media_folders_id_sub_key").on(t.id, t.subAccountId),
    foreignKey({ name: "media_folders_parent_fk", columns: [t.parentId, t.subAccountId], foreignColumns: [t.id, t.subAccountId] }).onDelete("cascade"),
    unique("media_folders_system_key").on(t.subAccountId, t.systemKey),
    uniqueIndex("media_folders_name_key").on(t.subAccountId, sql`coalesce(${t.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`lower(${t.name})`),
    check("media_folders_name_check", sql`length(btrim(${t.name})) between 1 and 80 and strpos(${t.name}, '/') = 0 and ${t.name} = btrim(${t.name})`),
    check("media_folders_parent_check", sql`${t.parentId} is distinct from ${t.id}`),
    check("media_folders_system_key_check", sql`${t.systemKey} ~ '^[a-z0-9_]+(/[a-z0-9_]+)?$'`),
    index("media_folders_parent_idx").on(t.subAccountId, t.parentId),
    index("media_folders_funnel_idx").on(t.funnelId),
  ],
);

/**
 * The media library: files per client account, uploaded by people or made by the generators (generated, job_id, role
 * such as module_box:1 or ad:2:4x5). Images and videos live in the public "media" bucket, documents (PDF, DOCX, PPTX,
 * PPT, XLSX) in the private "library" bucket, under "<sub_account_id>/...". `folder` is the file's category (what the
 * generators and pickers use); `folder_id` its Library folder (null = Unfiled). Archived, never deleted (deleted_at).
 */
export const MEDIA_FOLDERS = ["brand", "coach_images", "testimonials", "case_studies", "product_boxes", "lms_banners", "image_ads", "emails", "social", "other"] as const;
export const MEDIA_DOC_MIMES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
] as const;
/** Voice notes recorded in the Client Hub (docs/COMM-HUB.md "Voice notes"), kept in the private "library" bucket like documents. */
export const MEDIA_AUDIO_MIMES = ["audio/webm", "audio/mp4", "audio/ogg", "audio/mpeg"] as const;
export const mediaAssets = pgTable(
  "media_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    funnelId: uuid("funnel_id"),
    folder: text("folder").notNull().default("other"),
    folderId: uuid("folder_id"),
    name: text("name").notNull(),
    /** "media" (public: images, videos) or "library" (private: documents). */
    bucket: text("bucket").notNull().default("media"),
    /**
     * Where the file is kept (docs/R2.md): "supabase" (Supabase Storage, the bucket above) or "r2" (Cloudflare R2's
     * public bucket for media, private bucket for library). The same path either way.
     */
    storage: text("storage").notNull().default("supabase"),
    path: text("path").notNull(),
    mime: text("mime").notNull(),
    /** Up to 20 GiB (docs/R2.md), so a bigint; read as a number (well under 2^53). */
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    width: integer("width"),
    height: integer("height"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    role: text("role"),
    generated: boolean("generated").notNull().default(false),
    jobId: uuid("job_id").references(() => aiJobs.id, { onDelete: "set null" }),
    quality: text("quality"),
    /** The medium-quality draft kept when an approved image is re-rendered at high quality. */
    draftPath: text("draft_path"),
    /**
     * Widths of the stored WebP copies of an image (`<path without extension>.w<width>.webp`, made by the jobs tick;
     * docs/FUNNELS.md "Speed"): null until made, empty when the image has none (not an image sharp reads).
     */
    variants: smallint("variants").array(),
    /**
     * When the WebP picture browsers can show was made for a photo they can't (HEIC / HEIF): it is at
     * `<path>.preview.webp` next to the original, in the same private bucket (docs/R2.md "Previews").
     */
    previewAt: timestamp("preview_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "media_assets_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("media_assets_path_key").on(t.path),
    foreignKey({ name: "media_assets_folder_fk", columns: [t.folderId, t.subAccountId], foreignColumns: [mediaFolders.id, mediaFolders.subAccountId] }),
    check("media_assets_folder_check", sql`${t.folder} in (${sql.raw(MEDIA_FOLDERS.map((f) => `'${f}'`).join(", "))})`),
    check("media_assets_path_check", sql`split_part(${t.path}, '/', 1) = ${t.subAccountId}::text`),
    // Any file type is kept (docs/R2.md "File types"); the app refuses programs and installers (packages/core/src/file-types.ts).
    check("media_assets_mime_check", sql`length(${t.mime}) <= 150 and ${t.mime} ~ '^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$'`),
    check("media_assets_storage_check", sql`${t.storage} in ('supabase', 'r2')`),
// Only pictures and videos browsers show go in the public bucket; HTML, code, SVG, archives and everything else are private.
    check("media_assets_bucket_check", sql`${t.bucket} = 'library' or (${t.bucket} = 'media' and ${t.mime} in ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v'))`),
    index("media_assets_sub_account_idx").on(t.subAccountId, t.folder, t.createdAt.desc()),
    index("media_assets_job_idx").on(t.jobId),
    index("media_assets_folder_idx").on(t.subAccountId, t.folderId),
    // The Library's file lists: a folder's live files, newest first, paged by (created_at, id). NULLS FIRST is what
    // ORDER BY ... DESC means, so the index order serves the sort (with NULLS LAST Postgres would sort every row).
    // Images still waiting for their stored copies (the jobs tick takes the newest first).
    index("media_assets_variants_due_idx").on(t.createdAt.desc()).where(sql`${t.variants} is null and ${t.bucket} = 'media' and ${t.mime} in ('image/png', 'image/jpeg', 'image/webp')`),
    index("media_assets_live_folder_idx").on(t.subAccountId, t.folderId, t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst()).where(sql`${t.deletedAt} is null`),
  ],
);

/**
 * A Library file's link that opens without signing in (docs/ONBOARDING-REVAMP.md §4 "Public links"), one row per file:
 *
 * - `token`: the public link /files/<token> of a private document, 122 random bits, the same one for as long as the file
 *   is in the Library (a newer version keeps it). Works only while `enabled`: a person turns it on and off per file.
 * - `code`: the short link /f/<code> "Copy link" makes for pictures and videos (public anyway), and made for documents
 *   before public links; those keep working while `enabled`. Null for a document's public link made since.
 */
export const mediaShortLinks = pgTable(
  "media_short_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code"),
    token: text("token").notNull().default(sql`replace(gen_random_uuid()::text, '-', '')`),
    enabled: boolean("enabled").notNull().default(true),
    mediaAssetId: uuid("media_asset_id")
      .notNull()
      .references(() => mediaAssets.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "media_short_links_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("media_short_links_code_key").on(t.code),
    unique("media_short_links_token_key").on(t.token),
    unique("media_short_links_asset_key").on(t.mediaAssetId),
    index("media_short_links_sub_account_idx").on(t.subAccountId),
    check("media_short_links_code_check", sql`${t.code} ~ '^[0-9a-z]{8}$'`),
    check("media_short_links_token_check", sql`${t.token} ~ '^[0-9a-f]{32}$'`),
  ],
);
