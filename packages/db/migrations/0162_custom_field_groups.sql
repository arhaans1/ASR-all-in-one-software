CREATE TABLE "custom_field_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"object" "custom_field_object" DEFAULT 'contact' NOT NULL,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"kind" text DEFAULT 'user' NOT NULL,
	"system_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_field_groups_id_sub_unique" UNIQUE("id","sub_account_id"),
	CONSTRAINT "custom_field_groups_name_check" CHECK (length(trim("custom_field_groups"."name")) between 1 and 40),
	CONSTRAINT "custom_field_groups_kind_check" CHECK ("custom_field_groups"."kind" in ('user', 'system')),
	CONSTRAINT "custom_field_groups_system_check" CHECK (("custom_field_groups"."kind" = 'system') = ("custom_field_groups"."system_key" is not null))
);
--> statement-breakpoint
ALTER TABLE "custom_field_definitions" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "custom_field_definitions" ADD COLUMN "is_system" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_field_definitions" ADD COLUMN "read_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_field_groups" ADD CONSTRAINT "custom_field_groups_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "custom_field_groups_name_unique" ON "custom_field_groups" USING btree ("sub_account_id","object",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "custom_field_groups_system_unique" ON "custom_field_groups" USING btree ("sub_account_id","object","system_key") WHERE "custom_field_groups"."system_key" is not null;--> statement-breakpoint
CREATE INDEX "custom_field_groups_sub_account_idx" ON "custom_field_groups" USING btree ("sub_account_id","object","position");