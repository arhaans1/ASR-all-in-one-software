CREATE TABLE "site_redirects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"domain_id" uuid NOT NULL,
	"path" text NOT NULL,
	"target" text NOT NULL,
	"permanent" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_redirects_path_key" UNIQUE("domain_id","path"),
	CONSTRAINT "site_redirects_path_check" CHECK ("site_redirects"."path" ~ '^/[a-z0-9._~!*+,=:@%/()-]+$' and length("site_redirects"."path") <= 501 and "site_redirects"."path" !~ '/$' and "site_redirects"."path" !~ '//'),
	CONSTRAINT "site_redirects_target_check" CHECK (length("site_redirects"."target") <= 2000 and ("site_redirects"."target" ~ '^https?://[^[:space:]/?#][^[:space:]]*$' or "site_redirects"."target" ~ '^/[^[:space:]]*$') and "site_redirects"."target" !~ '^//')
);
--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "robots_txt" text;--> statement-breakpoint
ALTER TABLE "site_redirects" ADD CONSTRAINT "site_redirects_domain_id_domains_id_fk" FOREIGN KEY ("domain_id") REFERENCES "public"."domains"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_redirects" ADD CONSTRAINT "site_redirects_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_redirects" ADD CONSTRAINT "site_redirects_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_redirects_sub_account_idx" ON "site_redirects" USING btree ("sub_account_id");--> statement-breakpoint
ALTER TABLE "domains" ADD CONSTRAINT "domains_robots_txt_check" CHECK ("domains"."robots_txt" is null or length("domains"."robots_txt") <= 10000);