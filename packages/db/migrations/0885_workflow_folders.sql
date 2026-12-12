CREATE TABLE "workflow_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_folders_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "workflow_folders_name_check" CHECK (char_length("workflow_folders"."name") between 1 and 40 and "workflow_folders"."name" = btrim("workflow_folders"."name")),
	CONSTRAINT "workflow_folders_parent_check" CHECK ("workflow_folders"."parent_id" is null or "workflow_folders"."parent_id" <> "workflow_folders"."id")
);
--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "folder_id" uuid;--> statement-breakpoint
ALTER TABLE "workflow_folders" ADD CONSTRAINT "workflow_folders_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_folders" ADD CONSTRAINT "workflow_folders_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_folders" ADD CONSTRAINT "workflow_folders_parent_fk" FOREIGN KEY ("parent_id","sub_account_id") REFERENCES "public"."workflow_folders"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_folders_name_key" ON "workflow_folders" USING btree ("sub_account_id",coalesce("parent_id", '00000000-0000-0000-0000-000000000000'::uuid),lower("name"));--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_folder_fk" FOREIGN KEY ("folder_id","sub_account_id") REFERENCES "public"."workflow_folders"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflows_folder_idx" ON "workflows" USING btree ("sub_account_id","folder_id");