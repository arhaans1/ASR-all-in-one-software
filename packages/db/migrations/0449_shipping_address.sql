-- Shipping address at checkout (docs/PAYMENTS.md "Shipping address"): products can ask for one; orders and
-- subscriptions keep what the buyer typed.
ALTER TABLE "orders" ADD COLUMN "shipping_address" jsonb;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "collect_address" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "shipping_address" jsonb;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_shipping_address_check" CHECK ("orders"."shipping_address" is null or (jsonb_typeof("orders"."shipping_address") = 'object' and pg_column_size("orders"."shipping_address") <= 2000));--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_shipping_address_check" CHECK ("subscriptions"."shipping_address" is null or (jsonb_typeof("subscriptions"."shipping_address") = 'object' and pg_column_size("subscriptions"."shipping_address") <= 2000));