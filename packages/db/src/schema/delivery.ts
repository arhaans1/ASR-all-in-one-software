import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles } from "./tenancy";

/** One folder of an agency's Library folder template (docs/ONBOARDING-REVAMP.md §9). */
export type LibraryTemplateFolder = {
  /** Stable key, lower-case letters, digits and _ ("ads", "image_ads"). The account folder's system_key is "<tab>/<inner>". */
  key: string;
  name: string;
  /** Media categories filed here automatically (media_assets.folder values). */
  files?: string[];
  /** Top-level only: the funnels' home (a folder per funnel inside it). */
  funnels?: boolean;
  /** Top-level only: shows the onboarding form's answers (a read-only page, not a stored file). */
  responses?: boolean;
  children?: LibraryTemplateFolder[];
};

/**
 * The agency's client delivery setup (docs/ONBOARDING-REVAMP.md §9): how it delivers to managed client accounts. One
 * row per agency. Agency members read it; `client_delivery.manage` changes it; clients reach only what their screens
 * need through SECURITY DEFINER functions. Later parts (onboarding steps, intake form, Meta access) add columns.
 */
export const agencyDelivery = pgTable(
  "agency_delivery",
  {
    agencyId: uuid("agency_id")
      .primaryKey()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** The built-in template it was started from ("coaching_funnels"), or null when started blank. */
    starter: text("starter"),
    libraryFolders: jsonb("library_folders").$type<LibraryTemplateFolder[]>().notNull().default(sql`'[]'::jsonb`),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("agency_delivery_library_folders_check", sql`jsonb_typeof(${t.libraryFolders}) = 'array'`)],
);
