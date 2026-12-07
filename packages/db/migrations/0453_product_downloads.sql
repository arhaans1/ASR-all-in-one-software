-- Digital downloads: a file link buyers get after paying (thank-you page, {{order.download_link}}).
ALTER TABLE "products" ADD COLUMN "download_url" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "download_name" text;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_download_check" CHECK (("products"."download_url" is null or ("products"."download_url" ~ '^https://' and length("products"."download_url") <= 2048)) and ("products"."download_name" is null or length("products"."download_name") <= 120));