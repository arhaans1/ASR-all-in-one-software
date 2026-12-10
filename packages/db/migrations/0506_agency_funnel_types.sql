CREATE TABLE "agency_funnel_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"project_name" text NOT NULL,
	"builder_type" text,
	"template" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_funnel_types_agency_key" UNIQUE("agency_id","key"),
	CONSTRAINT "agency_funnel_types_key_check" CHECK ("agency_funnel_types"."key" ~ '^[a-z][a-z0-9_]{1,63}$'),
	CONSTRAINT "agency_funnel_types_template_check" CHECK (jsonb_typeof("agency_funnel_types"."template") = 'array')
);
--> statement-breakpoint
ALTER TABLE "sub_accounts" DROP CONSTRAINT "sub_accounts_funnel_type_check";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_funnel_type_check";--> statement-breakpoint
ALTER TABLE "agency_funnel_types" ADD CONSTRAINT "agency_funnel_types_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_funnel_types" ADD CONSTRAINT "agency_funnel_types_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sub_accounts" ADD CONSTRAINT "sub_accounts_funnel_type_check" CHECK ("sub_accounts"."funnel_type" ~ '^[a-z][a-z0-9_]{1,63}$');--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_funnel_type_check" CHECK ("projects"."funnel_type" ~ '^[a-z][a-z0-9_]{1,63}$');