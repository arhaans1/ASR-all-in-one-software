CREATE TABLE "sheet_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"sheet_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"title" text NOT NULL,
	"data" jsonb NOT NULL,
	"label" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sheet_versions_data_check" CHECK (octet_length("sheet_versions"."data"::text) <= 10485760),
	CONSTRAINT "sheet_versions_label_check" CHECK ("sheet_versions"."label" is null or length("sheet_versions"."label") between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"folder_id" uuid,
	"library_folder" text,
	"title" text DEFAULT 'Untitled spreadsheet' NOT NULL,
	"data" jsonb NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"source" text DEFAULT 'editor' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"edited_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sheets_id_sub_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "sheets_title_check" CHECK (length(btrim("sheets"."title")) between 1 and 200),
	CONSTRAINT "sheets_data_check" CHECK (jsonb_typeof("sheets"."data") = 'object' and octet_length("sheets"."data"::text) <= 10485760),
	CONSTRAINT "sheets_text_check" CHECK (octet_length("sheets"."text") <= 200000),
	CONSTRAINT "sheets_source_check" CHECK ("sheets"."source" in ('editor', 'mcp', 'csv', 'xlsx')),
	CONSTRAINT "sheets_library_folder_check" CHECK ("sheets"."library_folder" is null or "sheets"."library_folder" ~ '^[a-z_]{1,40}$'),
	CONSTRAINT "sheets_revision_check" CHECK ("sheets"."revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "sheet_versions" ADD CONSTRAINT "sheet_versions_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sheet_versions" ADD CONSTRAINT "sheet_versions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sheet_versions" ADD CONSTRAINT "sheet_versions_sheet_fk" FOREIGN KEY ("sheet_id","sub_account_id") REFERENCES "public"."sheets"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sheets" ADD CONSTRAINT "sheets_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sheets" ADD CONSTRAINT "sheets_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sheets" ADD CONSTRAINT "sheets_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sheet_versions_sheet_idx" ON "sheet_versions" USING btree ("sheet_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "sheets_sub_account_idx" ON "sheets" USING btree ("sub_account_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "sheets_folder_idx" ON "sheets" USING btree ("folder_id");