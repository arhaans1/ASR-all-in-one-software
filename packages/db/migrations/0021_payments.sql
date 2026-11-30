CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"product_id" uuid,
	"product_name" text NOT NULL,
	"contact_id" uuid,
	"amount" integer NOT NULL,
	"currency" text NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text NOT NULL,
	"provider_payment_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"customer" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_provider_ref_key" UNIQUE("provider","provider_ref"),
	CONSTRAINT "orders_status_check" CHECK ("orders"."status" in ('pending', 'paid', 'failed', 'refunded'))
);
--> statement-breakpoint
CREATE TABLE "payment_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"public_key" text,
	"encrypted_secret" text NOT NULL,
	"encrypted_webhook_secret" text,
	"key_hint" text NOT NULL,
	"test_mode" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_accounts_provider_key" UNIQUE("sub_account_id","provider"),
	CONSTRAINT "payment_accounts_provider_check" CHECK ("payment_accounts"."provider" in ('razorpay', 'stripe'))
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"amount" integer NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"provider" text DEFAULT 'razorpay' NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"success_message" text,
	"redirect_url" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "products_amount_check" CHECK ("products"."amount" between 100 and 100000000),
	CONSTRAINT "products_currency_check" CHECK ("products"."currency" in ('INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD')),
	CONSTRAINT "products_provider_check" CHECK ("products"."provider" in ('razorpay', 'stripe')),
	CONSTRAINT "products_status_check" CHECK ("products"."status" in ('active', 'archived'))
);
--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_accounts" ADD CONSTRAINT "payment_accounts_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_accounts" ADD CONSTRAINT "payment_accounts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_sub_account_idx" ON "orders" USING btree ("sub_account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "orders_contact_idx" ON "orders" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "products_sub_account_idx" ON "products" USING btree ("sub_account_id");