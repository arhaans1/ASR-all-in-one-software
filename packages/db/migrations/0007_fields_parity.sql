CREATE TYPE "public"."custom_field_object" AS ENUM('contact', 'opportunity');--> statement-breakpoint
ALTER TYPE "public"."custom_field_type" ADD VALUE 'textarea';--> statement-breakpoint
ALTER TYPE "public"."custom_field_type" ADD VALUE 'phone';--> statement-breakpoint
ALTER TYPE "public"."custom_field_type" ADD VALUE 'email';--> statement-breakpoint
ALTER TYPE "public"."custom_field_type" ADD VALUE 'monetary';--> statement-breakpoint
ALTER TYPE "public"."custom_field_type" ADD VALUE 'multi_select';--> statement-breakpoint
ALTER TYPE "public"."custom_field_type" ADD VALUE 'radio';--> statement-breakpoint
CREATE TABLE "custom_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"value" text DEFAULT '' NOT NULL,
	"folder" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_values_key_unique" UNIQUE("sub_account_id","key")
);
--> statement-breakpoint
ALTER TABLE "custom_field_definitions" DROP CONSTRAINT "custom_field_definitions_key_unique";--> statement-breakpoint
DROP INDEX "custom_field_definitions_sub_account_idx";--> statement-breakpoint
ALTER TABLE "custom_field_definitions" ADD COLUMN "object" "custom_field_object" DEFAULT 'contact' NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_field_definitions" ADD COLUMN "folder" text;--> statement-breakpoint
ALTER TABLE "custom_field_definitions" ADD COLUMN "placeholder" text;--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "custom_fields" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_values" ADD CONSTRAINT "custom_values_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "custom_field_definitions_sub_account_idx" ON "custom_field_definitions" USING btree ("sub_account_id","object","position");--> statement-breakpoint
ALTER TABLE "custom_field_definitions" ADD CONSTRAINT "custom_field_definitions_key_unique" UNIQUE("sub_account_id","object","key");