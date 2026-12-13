ALTER TABLE "domains" ADD COLUMN "purpose" text DEFAULT 'site' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "domains_one_portal_idx" ON "domains" USING btree ("sub_account_id") WHERE "domains"."purpose" = 'portal';--> statement-breakpoint
ALTER TABLE "domains" ADD CONSTRAINT "domains_purpose_check" CHECK ("domains"."purpose" in ('site', 'portal'));