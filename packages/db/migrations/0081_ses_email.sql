CREATE TABLE "email_settings" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"provider" text DEFAULT 'builtin_ses' NOT NULL,
	"domain_id" uuid,
	"from_local" text,
	"from_name" text,
	"reply_to" text,
	"physical_address" text,
	"fallback_local" text NOT NULL,
	"paused_at" timestamp with time zone,
	"pause_reason" text,
	"resumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_settings_pkey" PRIMARY KEY("sub_account_id"),
	CONSTRAINT "email_settings_fallback_local_key" UNIQUE("fallback_local"),
	CONSTRAINT "email_settings_provider_check" CHECK ("email_settings"."provider" in ('builtin_ses', 'custom_smtp')),
	CONSTRAINT "email_settings_from_local_check" CHECK ("email_settings"."from_local" ~ '^[a-z0-9][a-z0-9._+-]{0,63}$'),
	CONSTRAINT "email_settings_fallback_local_check" CHECK ("email_settings"."fallback_local" ~ '^[a-z0-9][a-z0-9-]{0,62}$')
);
--> statement-breakpoint
CREATE TABLE "email_usage" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"day" date NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	"delivered" integer DEFAULT 0 NOT NULL,
	"bounced" integer DEFAULT 0 NOT NULL,
	"complained" integer DEFAULT 0 NOT NULL,
	"opened" integer DEFAULT 0 NOT NULL,
	"clicked" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "email_usage_pkey" PRIMARY KEY("sub_account_id","day")
);
--> statement-breakpoint
CREATE TABLE "sending_domains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"dkim_tokens" text[] DEFAULT '{}'::text[] NOT NULL,
	"mail_from_domain" text,
	"mail_from_status" text,
	"last_error" text,
	"last_checked_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sending_domains_domain_key" UNIQUE("domain"),
	CONSTRAINT "sending_domains_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "sending_domains_status_check" CHECK ("sending_domains"."status" in ('pending', 'verified', 'failed')),
	CONSTRAINT "sending_domains_domain_check" CHECK ("sending_domains"."domain" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "email_status" text DEFAULT 'ok' NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "email_status_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_settings" ADD CONSTRAINT "email_settings_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_usage" ADD CONSTRAINT "email_usage_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_email_status_check" CHECK ("contacts"."email_status" in ('ok', 'bounced', 'complained'));