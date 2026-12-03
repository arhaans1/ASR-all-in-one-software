CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"code" text NOT NULL,
	"kind" text NOT NULL,
	"value" integer NOT NULL,
	"currency" text,
	"product_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"max_redemptions" integer,
	"expires_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_code_check" CHECK ("coupons"."code" ~ '^[A-Za-z0-9_-]{3,30}$'),
	CONSTRAINT "coupons_kind_check" CHECK ("coupons"."kind" in ('percent', 'fixed')),
	CONSTRAINT "coupons_value_check" CHECK (("coupons"."kind" = 'percent' and "coupons"."value" between 1 and 100 and "coupons"."currency" is null) or ("coupons"."kind" = 'fixed' and "coupons"."value" between 100 and 100000000 and "coupons"."currency" is not null)),
	CONSTRAINT "coupons_max_check" CHECK ("coupons"."max_redemptions" is null or "coupons"."max_redemptions" > 0),
	CONSTRAINT "coupons_status_check" CHECK ("coupons"."status" in ('active', 'archived'))
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "subtotal" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "discount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "coupon_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "coupon_code" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "bump_product_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "bump_amount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "bump_product_id" uuid;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "bump_headline" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "bump_description" text;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coupons_code_key" ON "coupons" USING btree ("sub_account_id",lower("code"));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_bump_fk" FOREIGN KEY ("bump_product_id","sub_account_id") REFERENCES "public"."products"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_bump_not_self" CHECK ("products"."bump_product_id" is null or "products"."bump_product_id" <> "products"."id");