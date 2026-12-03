CREATE TABLE "agency_billing_profiles" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"legal_name" text NOT NULL,
	"gstin" text,
	"state_code" text NOT NULL,
	"address" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_billing_profiles_gstin_check" CHECK ("agency_billing_profiles"."gstin" is null or "agency_billing_profiles"."gstin" ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
	CONSTRAINT "agency_billing_profiles_state_check" CHECK ("agency_billing_profiles"."state_code" ~ '^[0-9]{2}$' and ("agency_billing_profiles"."gstin" is null or left("agency_billing_profiles"."gstin", 2) = "agency_billing_profiles"."state_code")),
	CONSTRAINT "agency_billing_profiles_lengths_check" CHECK (length("agency_billing_profiles"."legal_name") between 1 and 200 and length("agency_billing_profiles"."address") <= 500)
);
--> statement-breakpoint
CREATE TABLE "agency_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"number" text NOT NULL,
	"fy" text NOT NULL,
	"seq" integer NOT NULL,
	"provider" text NOT NULL,
	"provider_payment_id" text NOT NULL,
	"plan" text NOT NULL,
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
	CONSTRAINT "agency_invoices_payment_key" UNIQUE("provider","provider_payment_id"),
	CONSTRAINT "agency_invoices_number_key" UNIQUE("fy","seq")
);
--> statement-breakpoint
CREATE TABLE "platform_tax_profile" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"gstin" text,
	"legal_name" text,
	"address" text,
	"hsn_sac" text,
	"gst_rate" integer DEFAULT 18 NOT NULL,
	"invoice_prefix" text DEFAULT 'ASR' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_tax_profile_singleton" CHECK ("platform_tax_profile"."id" = 1),
	CONSTRAINT "platform_tax_profile_gstin_check" CHECK ("platform_tax_profile"."gstin" is null or "platform_tax_profile"."gstin" ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
	CONSTRAINT "platform_tax_profile_hsn_check" CHECK ("platform_tax_profile"."hsn_sac" is null or "platform_tax_profile"."hsn_sac" ~ '^[0-9]{4,8}$'),
	CONSTRAINT "platform_tax_profile_rate_check" CHECK ("platform_tax_profile"."gst_rate" between 1 and 40),
	CONSTRAINT "platform_tax_profile_prefix_check" CHECK ("platform_tax_profile"."invoice_prefix" ~ '^[A-Z0-9]{1,3}$'),
	CONSTRAINT "platform_tax_profile_lengths_check" CHECK (length("platform_tax_profile"."legal_name") <= 200 and length("platform_tax_profile"."address") <= 500)
);
--> statement-breakpoint
ALTER TABLE "agency_billing_profiles" ADD CONSTRAINT "agency_billing_profiles_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_invoices" ADD CONSTRAINT "agency_invoices_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_invoices_agency_idx" ON "agency_invoices" USING btree ("agency_id","issued_at" DESC NULLS LAST);