CREATE TABLE "doc_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"doc_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"title" text NOT NULL,
	"html" text NOT NULL,
	"label" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doc_versions_size_check" CHECK (octet_length("doc_versions"."html") <= 2000000),
	CONSTRAINT "doc_versions_label_check" CHECK ("doc_versions"."label" is null or length("doc_versions"."label") between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "docs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"folder_id" uuid,
	"library_folder" text,
	"title" text DEFAULT 'Untitled document' NOT NULL,
	"html" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"source" text DEFAULT 'editor' NOT NULL,
	"original_path" text,
	"original_name" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "docs_id_sub_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "docs_title_check" CHECK (length(btrim("docs"."title")) between 1 and 200),
	CONSTRAINT "docs_size_check" CHECK (octet_length("docs"."html") <= 2000000 and octet_length("docs"."text") <= 1000000),
	CONSTRAINT "docs_source_check" CHECK ("docs"."source" in ('editor', 'markdown', 'html', 'docx', 'google_doc')),
	CONSTRAINT "docs_library_folder_check" CHECK ("docs"."library_folder" is null or "docs"."library_folder" ~ '^[a-z_]{1,40}$'),
	CONSTRAINT "docs_original_check" CHECK (("docs"."original_path" is null) = ("docs"."original_name" is null) and ("docs"."original_path" is null or split_part("docs"."original_path", '/', 1) = "docs"."sub_account_id"::text)),
	CONSTRAINT "docs_revision_check" CHECK ("docs"."revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "doc_versions" ADD CONSTRAINT "doc_versions_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_versions" ADD CONSTRAINT "doc_versions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_versions" ADD CONSTRAINT "doc_versions_doc_fk" FOREIGN KEY ("doc_id","sub_account_id") REFERENCES "public"."docs"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docs" ADD CONSTRAINT "docs_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docs" ADD CONSTRAINT "docs_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docs" ADD CONSTRAINT "docs_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "doc_versions_doc_idx" ON "doc_versions" USING btree ("doc_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "docs_sub_account_idx" ON "docs" USING btree ("sub_account_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "docs_folder_idx" ON "docs" USING btree ("folder_id");