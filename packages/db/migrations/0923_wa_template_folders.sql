CREATE TABLE "whatsapp_template_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_template_folders_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "whatsapp_template_folders_name_check" CHECK (char_length("whatsapp_template_folders"."name") between 1 and 40 and "whatsapp_template_folders"."name" = btrim("whatsapp_template_folders"."name")),
	CONSTRAINT "whatsapp_template_folders_parent_check" CHECK ("whatsapp_template_folders"."parent_id" is null or "whatsapp_template_folders"."parent_id" <> "whatsapp_template_folders"."id")
);
--> statement-breakpoint
ALTER TABLE "whatsapp_templates" ADD COLUMN "folder_id" uuid;--> statement-breakpoint
ALTER TABLE "whatsapp_template_folders" ADD CONSTRAINT "whatsapp_template_folders_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_template_folders" ADD CONSTRAINT "whatsapp_template_folders_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_template_folders" ADD CONSTRAINT "whatsapp_template_folders_parent_fk" FOREIGN KEY ("parent_id","sub_account_id") REFERENCES "public"."whatsapp_template_folders"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_template_folders_name_key" ON "whatsapp_template_folders" USING btree ("sub_account_id",coalesce("parent_id", '00000000-0000-0000-0000-000000000000'::uuid),lower("name"));--> statement-breakpoint
ALTER TABLE "whatsapp_templates" ADD CONSTRAINT "whatsapp_templates_folder_fk" FOREIGN KEY ("folder_id","sub_account_id") REFERENCES "public"."whatsapp_template_folders"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "whatsapp_templates_folder_idx" ON "whatsapp_templates" USING btree ("sub_account_id","folder_id");