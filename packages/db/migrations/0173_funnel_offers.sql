ALTER TABLE "orders" ADD COLUMN "parent_order_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "offer_step" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "checkout_url" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "upsell_product_id" uuid;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "upsell_headline" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "upsell_description" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "downsell_product_id" uuid;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "downsell_headline" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "downsell_description" text;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_parent_fk" FOREIGN KEY ("parent_order_id","sub_account_id") REFERENCES "public"."orders"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_upsell_fk" FOREIGN KEY ("upsell_product_id","sub_account_id") REFERENCES "public"."products"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_downsell_fk" FOREIGN KEY ("downsell_product_id","sub_account_id") REFERENCES "public"."products"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_offer_key" UNIQUE("parent_order_id","offer_step");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_offer_check" CHECK (("orders"."parent_order_id" is null) = ("orders"."offer_step" is null) and ("orders"."offer_step" is null or "orders"."offer_step" in ('upsell', 'downsell')));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_offers_not_self" CHECK (("products"."upsell_product_id" is null or "products"."upsell_product_id" <> "products"."id") and ("products"."downsell_product_id" is null or "products"."downsell_product_id" <> "products"."id"));