CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"number" text NOT NULL,
	"fy" text NOT NULL,
	"seq" integer NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seller" jsonb NOT NULL,
	"buyer" jsonb NOT NULL,
	"place_of_supply" text NOT NULL,
	"lines" jsonb NOT NULL,
	"currency" text NOT NULL,
	"taxable" integer NOT NULL,
	"cgst" integer NOT NULL,
	"sgst" integer NOT NULL,
	"igst" integer NOT NULL,
	"total" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_order_key" UNIQUE("order_id"),
	CONSTRAINT "invoices_number_key" UNIQUE("sub_account_id","fy","seq")
);
--> statement-breakpoint
CREATE TABLE "tax_profiles" (
	"sub_account_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"gstin" text,
	"legal_name" text,
	"address" text,
	"hsn_sac" text,
	"gst_rate" integer DEFAULT 18 NOT NULL,
	"invoice_prefix" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_profiles_gstin_check" CHECK ("tax_profiles"."gstin" is null or "tax_profiles"."gstin" ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
	CONSTRAINT "tax_profiles_hsn_check" CHECK ("tax_profiles"."hsn_sac" is null or "tax_profiles"."hsn_sac" ~ '^[0-9]{4,8}$'),
	CONSTRAINT "tax_profiles_rate_check" CHECK ("tax_profiles"."gst_rate" between 1 and 40),
	CONSTRAINT "tax_profiles_prefix_check" CHECK ("tax_profiles"."invoice_prefix" ~ '^[A-Z0-9]{1,3}$'),
	CONSTRAINT "tax_profiles_lengths_check" CHECK (length("tax_profiles"."legal_name") <= 200 and length("tax_profiles"."address") <= 500)
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "tax_amount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "tax_lines" jsonb;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "gst_applicable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "gst_inclusive" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "hsn_sac" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_order_fk" FOREIGN KEY ("order_id","sub_account_id") REFERENCES "public"."orders"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_profiles" ADD CONSTRAINT "tax_profiles_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoices_sub_account_idx" ON "invoices" USING btree ("sub_account_id","issued_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_gst_check" CHECK ((not "products"."gst_applicable" or "products"."currency" = 'INR') and ("products"."hsn_sac" is null or "products"."hsn_sac" ~ '^[0-9]{4,8}$'));