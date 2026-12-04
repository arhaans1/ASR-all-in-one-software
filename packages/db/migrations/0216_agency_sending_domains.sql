CREATE TABLE "agency_sending_domains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"dkim_tokens" text[] DEFAULT '{}'::text[] NOT NULL,
	"mail_from_domain" text,
	"mail_from_status" text,
	"last_error" text,
	"last_checked_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_sending_domains_domain_key" UNIQUE("domain"),
	CONSTRAINT "agency_sending_domains_status_check" CHECK ("agency_sending_domains"."status" in ('pending', 'verified', 'failed')),
	CONSTRAINT "agency_sending_domains_domain_check" CHECK ("agency_sending_domains"."domain" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
);
--> statement-breakpoint
ALTER TABLE "agency_sending_domains" ADD CONSTRAINT "agency_sending_domains_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_sending_domains" ADD CONSTRAINT "agency_sending_domains_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_sending_domains_agency_idx" ON "agency_sending_domains" USING btree ("agency_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agency_sending_domains_default_key" ON "agency_sending_domains" USING btree ("agency_id") WHERE "agency_sending_domains"."is_default";