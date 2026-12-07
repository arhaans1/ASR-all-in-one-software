ALTER TABLE "products" ADD COLUMN "stock_limit" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "show_stock_left" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_stock_limit_check" CHECK ("products"."stock_limit" is null or "products"."stock_limit" between 1 and 1000000);