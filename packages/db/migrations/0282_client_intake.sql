CREATE TABLE "client_intake" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'not_started' NOT NULL,
	"completion" integer DEFAULT 0 NOT NULL,
	"submitted_at" timestamp with time zone,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_intake_sub_account_key" UNIQUE("sub_account_id"),
	CONSTRAINT "client_intake_status_check" CHECK ("client_intake"."status" in ('not_started', 'in_progress', 'submitted')),
	CONSTRAINT "client_intake_completion_check" CHECK ("client_intake"."completion" between 0 and 100),
	CONSTRAINT "client_intake_answers_check" CHECK (jsonb_typeof("client_intake"."answers") = 'object' and pg_column_size("client_intake"."answers") <= 262144)
);
--> statement-breakpoint
CREATE TABLE "client_intake_secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"encrypted_value" text NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_intake_secrets_kind_key" UNIQUE("sub_account_id","kind"),
	CONSTRAINT "client_intake_secrets_kind_check" CHECK ("client_intake_secrets"."kind" in ('domain_login', 'domain_password', 'gateway_login', 'gateway_password', 'gateway_key_secret')),
	CONSTRAINT "client_intake_secrets_sealed_check" CHECK ("client_intake_secrets"."encrypted_value" ~ '^v1\.' and length("client_intake_secrets"."encrypted_value") <= 4000)
);
--> statement-breakpoint
ALTER TABLE "client_intake" ADD CONSTRAINT "client_intake_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_intake" ADD CONSTRAINT "client_intake_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_intake_secrets" ADD CONSTRAINT "client_intake_secrets_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_intake_secrets" ADD CONSTRAINT "client_intake_secrets_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;