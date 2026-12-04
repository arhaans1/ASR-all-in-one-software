ALTER TABLE "email_settings" ADD COLUMN "monthly_cap" integer;--> statement-breakpoint
CREATE INDEX "email_usage_agency_day_idx" ON "email_usage" USING btree ("agency_id","day");--> statement-breakpoint
ALTER TABLE "email_settings" ADD CONSTRAINT "email_settings_monthly_cap_check" CHECK ("email_settings"."monthly_cap" is null or "email_settings"."monthly_cap" > 0);