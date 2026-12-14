import { sql } from "drizzle-orm";
import { check, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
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
 * One step of an agency's client onboarding checklist (docs/ONBOARDING-REVAMP.md §9). The built-in kinds are covered by
 * the onboarding form and keep their fixed task keys ("form" is fill_worksheet, "meta" is meta_access, ...); "link" and
 * "custom" steps get "step_<slug>" keys and the client ticks them. Required steps unlock the Project overview.
 */
export type OnboardingStepDef = {
  key: string;
  kind: "form" | "logo" | "photos" | "testimonials" | "meta" | "payment" | "domain" | "link" | "custom";
  name: string;
  required: boolean;
  /** "link" steps: the https page the client opens. */
  url?: string;
  /** A line of help under the step. */
  help?: string;
};

/** One question of an agency's onboarding (intake) form, as stored (packages/core/src/intake-form-builder.ts). */
export type IntakeFormFieldDef = {
  key: string;
  label: string;
  kind: string;
  help?: string;
  placeholder?: string;
  counted: boolean;
  options?: { value: string; label: string }[];
  columns?: { key: string; label: string }[];
  maxRows?: number;
};
/** One section of an agency's onboarding form: a built-in key ("contact", "domain", ...) or the agency's own "sec_<slug>". */
export type IntakeFormSectionDef = { key: string; title: string; description?: string; fields: IntakeFormFieldDef[] };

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
    /** The onboarding checklist; null means the built-in steps (packages/core/src/onboarding-steps.ts). */
    onboardingSteps: jsonb("onboarding_steps").$type<OnboardingStepDef[]>(),
    /** The onboarding form's sections; null means the built-in form (packages/core/src/client-intake-form.ts). */
    intakeForm: jsonb("intake_form").$type<IntakeFormSectionDef[]>(),
    /**
     * The onboarding explainer video (docs/ONBOARDING-REVAMP.md "Onboarding video"): shown over the app, blurred
     * behind, the first time a client of a locked account signs in. A YouTube, Vimeo, Loom or Bunny link, or a video
     * file's public address (the Library's media bucket). Null: no video.
     */
    onboardingVideoUrl: text("onboarding_video_url"),
    /** The still shown before a video file plays (an image's public address, e.g. from the Library). Null: the video's first frame. */
    onboardingVideoPosterUrl: text("onboarding_video_poster_url"),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("agency_delivery_library_folders_check", sql`jsonb_typeof(${t.libraryFolders}) = 'array'`),
    check("agency_delivery_onboarding_steps_check", sql`${t.onboardingSteps} is null or jsonb_typeof(${t.onboardingSteps}) = 'array'`),
    check("agency_delivery_intake_form_check", sql`${t.intakeForm} is null or jsonb_typeof(${t.intakeForm}) = 'array'`),
    check("agency_delivery_onboarding_video_url_check", sql`${t.onboardingVideoUrl} is null or (${t.onboardingVideoUrl} like 'https://%' and length(${t.onboardingVideoUrl}) <= 2000)`),
    check("agency_delivery_onboarding_video_poster_url_check", sql`${t.onboardingVideoPosterUrl} is null or (${t.onboardingVideoPosterUrl} like 'https://%' and length(${t.onboardingVideoPosterUrl}) <= 2000)`),
  ],
);

/** A task in an agency's funnel type template (docs/ONBOARDING-REVAMP.md §9). */
export type FunnelTemplateTask = {
  name: string;
  owner: "team" | "client";
  /** A step the client approves (the approval due dates count from it). */
  isApproval?: boolean;
  /** Kept from the starter so features that look a task up by key keep working ("record_vsl", "approve_copy"). */
  taskKey?: string;
  /** Business days after work starts when it starts, and how many it takes (docs/ONBOARDING-REVAMP.md "Task timing and order"). */
  startDays?: number;
  durationDays?: number;
  /** The name of an earlier task of the template it waits for. */
  dependsOn?: string;
};

/** A phase of an agency's funnel type template. The shared Client Onboarding phase isn't part of it. */
export type FunnelTemplatePhase = {
  name: string;
  /** Due this many days after onboarding is complete or after the client's approval. */
  dueAfter?: "onboarding" | "approval";
  dueDays?: number;
  tasks: FunnelTemplateTask[];
};

/**
 * An agency's own funnel types and their task templates (docs/ONBOARDING-REVAMP.md §9). Until an agency has any rows it
 * uses the built-in list (packages/core/src/project-templates.ts); "Customise" copies that list here. Types copied
 * from it keep the built-in keys (accounts and projects hold them); types the agency adds get "agency_<slug>" keys.
 * Keys never change (renaming changes the name only), and types are archived, not deleted.
 */
export const agencyFunnelTypes = pgTable(
  "agency_funnel_types",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    /** The launched project's name, e.g. "VSL Call Booking Funnel". */
    projectName: text("project_name").notNull(),
    /** The funnel builder's type for "Create funnel" (packages/core/src/funnel-settings.ts FUNNEL_KINDS), if any. */
    builderType: text("builder_type"),
    template: jsonb("template").$type<FunnelTemplatePhase[]>().notNull().default(sql`'[]'::jsonb`),
    position: integer("position").notNull().default(0),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("agency_funnel_types_agency_key").on(t.agencyId, t.key),
    check("agency_funnel_types_key_check", sql`${t.key} ~ '^[a-z][a-z0-9_]{1,63}$'`),
    check("agency_funnel_types_template_check", sql`jsonb_typeof(${t.template}) = 'array'`),
  ],
);
