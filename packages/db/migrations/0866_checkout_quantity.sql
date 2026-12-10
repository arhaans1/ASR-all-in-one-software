-- Quantity at checkout (docs/PAYMENTS.md "Quantity"): a one-time product can let buyers choose how many (up to 100).
ALTER TABLE "orders" ADD COLUMN "quantity" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "quantity_max" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_quantity_check" CHECK ("orders"."quantity" between 1 and 100);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_quantity_max_check" CHECK ("products"."quantity_max" is null or ("products"."quantity_max" between 2 and 100 and "products"."billing" = 'one_time'));