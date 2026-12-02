CREATE TABLE "agency_feature_overrides" (
	"agency_id" uuid NOT NULL,
	"feature_key" text NOT NULL,
	"state" text NOT NULL,
	"set_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_feature_overrides_agency_id_feature_key_pk" PRIMARY KEY("agency_id","feature_key"),
	CONSTRAINT "agency_feature_overrides_state_check" CHECK ("agency_feature_overrides"."state" in ('enabled', 'locked', 'hidden'))
);
--> statement-breakpoint
CREATE TABLE "features" (
	"key" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"gates" text NOT NULL,
	"default_state" text DEFAULT 'enabled' NOT NULL,
	CONSTRAINT "features_state_check" CHECK ("features"."default_state" in ('enabled', 'locked', 'hidden'))
);
--> statement-breakpoint
CREATE TABLE "plan_features" (
	"plan_id" uuid NOT NULL,
	"feature_key" text NOT NULL,
	"state" text NOT NULL,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "plan_features_plan_id_feature_key_pk" PRIMARY KEY("plan_id","feature_key"),
	CONSTRAINT "plan_features_state_check" CHECK ("plan_features"."state" in ('enabled', 'locked', 'hidden'))
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text,
	"level" text NOT NULL,
	"agency_id" uuid,
	"name" text NOT NULL,
	"price" integer DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"interval" text DEFAULT 'month' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plans_key_unique" UNIQUE("key"),
	CONSTRAINT "plans_level_check" CHECK ("plans"."level" in ('agency', 'sub_account')),
	CONSTRAINT "plans_owner_check" CHECK (("plans"."level" = 'agency' and "plans"."agency_id" is null) or ("plans"."level" = 'sub_account' and "plans"."agency_id" is not null)),
	CONSTRAINT "plans_interval_check" CHECK ("plans"."interval" in ('month', 'year', 'one_time'))
);
--> statement-breakpoint
CREATE TABLE "sub_account_features" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"feature_key" text NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sub_account_features_sub_account_id_feature_key_pk" PRIMARY KEY("sub_account_id","feature_key"),
	CONSTRAINT "sub_account_features_state_check" CHECK ("sub_account_features"."state" in ('enabled', 'locked', 'hidden'))
);
--> statement-breakpoint
ALTER TABLE "sub_accounts" ADD COLUMN "plan_id" uuid;--> statement-breakpoint
ALTER TABLE "agency_feature_overrides" ADD CONSTRAINT "agency_feature_overrides_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_feature_overrides" ADD CONSTRAINT "agency_feature_overrides_feature_key_features_key_fk" FOREIGN KEY ("feature_key") REFERENCES "public"."features"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_feature_overrides" ADD CONSTRAINT "agency_feature_overrides_set_by_profiles_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_features" ADD CONSTRAINT "plan_features_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_features" ADD CONSTRAINT "plan_features_feature_key_features_key_fk" FOREIGN KEY ("feature_key") REFERENCES "public"."features"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sub_account_features" ADD CONSTRAINT "sub_account_features_feature_key_features_key_fk" FOREIGN KEY ("feature_key") REFERENCES "public"."features"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sub_account_features" ADD CONSTRAINT "sub_account_features_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "plans_agency_idx" ON "plans" USING btree ("agency_id");