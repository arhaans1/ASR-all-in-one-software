-- Payment options at checkout (docs/PAYMENTS.md "Payment options"): this product's label and up to 3 other products of
-- the account offered as choices on its checkout, e.g. "Pay in full" or "3 monthly payments".
ALTER TABLE "products" ADD COLUMN "payment_options" jsonb;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_payment_options_check" CHECK ("products"."payment_options" is null or (jsonb_typeof("products"."payment_options") = 'object' and pg_column_size("products"."payment_options") <= 4000));