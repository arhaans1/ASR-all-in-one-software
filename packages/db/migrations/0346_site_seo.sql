ALTER TABLE "domains" ADD COLUMN "not_found_page_id" uuid;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "favicon_url" text;--> statement-breakpoint
ALTER TABLE "domains" ADD CONSTRAINT "domains_not_found_page_id_pages_id_fk" FOREIGN KEY ("not_found_page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domains" ADD CONSTRAINT "domains_favicon_url_check" CHECK ("domains"."favicon_url" is null or (length("domains"."favicon_url") <= 1000 and "domains"."favicon_url" ~ '^https://[^[:space:]/?#][^[:space:]]*$'));