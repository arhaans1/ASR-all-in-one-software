import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { mediaAssets, mediaFolders } from "./ai-gen";
import { profiles, subAccounts } from "./tenancy";

/**
 * "Import from Google Drive" (docs/DRIVE-IMPORT.md): the team's own Google accounts copy files and folders into a client
 * account's Library. The CRM adds a job; services/drive-worker copies the files from Drive to Cloudflare R2.
 */

/**
 * A person's connected Google account (one per person; not tenant data). The refresh token is sealed with
 * APP_ENCRYPTION_KEY and never readable with the person's rights: only app.drive_token (app_service) returns it.
 */
export const driveConnections = pgTable("drive_connections", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => profiles.id, { onDelete: "cascade" }),
  googleEmail: text("google_email").notNull(),
  refreshTokenEncrypted: text("refresh_token_encrypted").notNull(),
  /** Why Google refused the connection the last time it was used (reconnect to fix). */
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** What was picked in Drive: a file or a folder. `key`: the resource key an older kind of shared link needs. */
export type DriveSource = { id: string; name: string; folder: boolean; key?: string };

export const DRIVE_JOB_STATUSES = ["queued", "scanning", "copying", "done", "failed", "cancelled"] as const;
export const DRIVE_ITEM_STATUSES = ["pending", "copying", "copied", "skipped", "failed"] as const;
const list = (v: readonly string[]) => sql.raw(v.map((s) => `'${s}'`).join(", "));

export const driveImportJobs = pgTable(
  "drive_import_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    /** Whose Google account and rights the import uses; checked again before every file. */
    createdBy: uuid("created_by")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    googleEmail: text("google_email").notNull(),
    /** The Library folder it goes into (null: the top of the Library; files outside a folder are then Unfiled). */
    folderId: uuid("folder_id"),
    sources: jsonb("sources").$type<DriveSource[]>().notNull(),
    status: text("status").$type<(typeof DRIVE_JOB_STATUSES)[number]>().notNull().default("queued"),
    error: text("error"),
    /** The worker holding it, until when: a worker that stops loses it and another carries on. */
    worker: text("worker"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    /** When a worker last took it: accounts take turns, the one served longest ago first. */
    turnAt: timestamp("turn_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("drive_import_jobs_created_by_idx").on(t.createdBy),
    index("drive_import_jobs_folder_idx").on(t.folderId),
    foreignKey({ name: "drive_import_jobs_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "drive_import_jobs_folder_fk", columns: [t.folderId], foreignColumns: [mediaFolders.id] }).onDelete("set null"),
    check("drive_import_jobs_status_check", sql`${t.status} in (${list(DRIVE_JOB_STATUSES)})`),
    check("drive_import_jobs_sources_check", sql`jsonb_typeof(${t.sources}) = 'array' and jsonb_array_length(${t.sources}) between 1 and 200`),
    index("drive_import_jobs_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("drive_import_jobs_live_idx").on(t.createdAt).where(sql`${t.status} in ('queued', 'scanning', 'copying')`),
  ],
);

/** One file of an import, and what became of it. */
export const driveImportItems = pgTable(
  "drive_import_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => driveImportJobs.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    driveFileId: text("drive_file_id").notNull(),
    name: text("name").notNull(),
    /** The Drive folders above it, from the import's folder ("" at its top), for the summary. */
    folderPath: text("folder_path").notNull().default(""),
    folderId: uuid("folder_id"),
    driveMime: text("drive_mime").notNull(),
    /** Google's md5 of the file, or its modified time (Google Docs have no md5): the same means unchanged. */
    version: text("version").notNull(),
    /** Null until known (Google Docs are exported, so their size is only known once copied). */
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    bytesDone: bigint("bytes_done", { mode: "number" }).notNull().default(0),
    status: text("status").$type<(typeof DRIVE_ITEM_STATUSES)[number]>().notNull().default("pending"),
    /** Why it was skipped or failed, in plain words. */
    reason: text("reason"),
    attempts: integer("attempts").notNull().default(0),
    /** Where it's being uploaded (so a restarted worker carries on from the parts that arrived). */
    path: text("path"),
    uploadId: text("upload_id"),
    mediaAssetId: uuid("media_asset_id").references(() => mediaAssets.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("drive_import_items_sub_account_idx").on(t.subAccountId),
    index("drive_import_items_media_asset_idx").on(t.mediaAssetId),
    foreignKey({ name: "drive_import_items_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("drive_import_items_status_check", sql`${t.status} in (${list(DRIVE_ITEM_STATUSES)})`),
    uniqueIndex("drive_import_items_file_key").on(t.jobId, t.driveFileId, t.folderPath),
    index("drive_import_items_job_idx").on(t.jobId, t.status),
    // "Was this file imported before, unchanged?"
    index("drive_import_items_seen_idx").on(t.subAccountId, t.driveFileId).where(sql`${t.status} = 'copied'`),
  ],
);

/**
 * Files in R2 that no row lists (contact files deleted with their contact, a Drive import's second copy of a file the
 * account already has), waiting for the jobs tick to remove them.
 * Written by triggers and read by app_service only.
 */
export const storageTrash = pgTable(
  "storage_trash",
  {
    path: text("path").primaryKey(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("storage_trash_created_idx").on(t.createdAt)],
);
