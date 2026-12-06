CREATE TABLE "goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"metric" text NOT NULL,
	"target" bigint NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"period" text DEFAULT 'month' NOT NULL,
	"starts_on" date,
	"ends_on" date,
	"filter" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goals_name_key" UNIQUE("sub_account_id","name"),
	CONSTRAINT "goals_name_check" CHECK (length(btrim("goals"."name")) between 1 and 120),
	CONSTRAINT "goals_metric_check" CHECK ("goals"."metric" in ('new_contacts', 'form_submissions', 'appointments_booked', 'appointments_completed', 'orders_paid', 'revenue', 'deals_won', 'deal_value_won', 'webinar_registrations')),
	CONSTRAINT "goals_target_check" CHECK ("goals"."target" > 0 and "goals"."target" <= 100000000000),
	CONSTRAINT "goals_currency_check" CHECK ("goals"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "goals_period_check" CHECK ("goals"."period" in ('week', 'month', 'quarter', 'year', 'custom')),
	CONSTRAINT "goals_dates_check" CHECK (("goals"."period" = 'custom' and "goals"."starts_on" is not null and "goals"."ends_on" is not null and "goals"."ends_on" >= "goals"."starts_on" and "goals"."ends_on" - "goals"."starts_on" <= 3660) or ("goals"."period" <> 'custom' and "goals"."starts_on" is null and "goals"."ends_on" is null)),
	CONSTRAINT "goals_filter_check" CHECK (jsonb_typeof("goals"."filter") = 'object' and pg_column_size("goals"."filter") <= 2048),
	CONSTRAINT "goals_status_check" CHECK ("goals"."status" in ('active', 'archived'))
);
--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "won_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "goals_sub_account_idx" ON "goals" USING btree ("sub_account_id","status");