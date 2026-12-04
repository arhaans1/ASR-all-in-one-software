ALTER TABLE "companies" ADD COLUMN "gstin" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "pan" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "state_code" text;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_gstin_check" CHECK ("companies"."gstin" is null or "companies"."gstin" ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$');--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_pan_check" CHECK ("companies"."pan" is null or "companies"."pan" ~ '^[A-Z]{5}[0-9]{4}[A-Z]$');--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_state_check" CHECK ("companies"."state_code" is null or "companies"."state_code" ~ '^[0-9]{2}$');