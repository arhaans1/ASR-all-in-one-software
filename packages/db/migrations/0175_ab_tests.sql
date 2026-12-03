ALTER TABLE "pages" ADD CONSTRAINT "pages_id_sub_account_key" UNIQUE("id","sub_account_id");--> statement-breakpoint
CREATE TABLE "page_ab_tests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"variant_page_id" uuid NOT NULL,
	"split_percent" integer DEFAULT 50 NOT NULL,
	"goal" text DEFAULT 'opt_in' NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"winner" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_ab_tests_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "page_ab_tests_pages_check" CHECK ("page_ab_tests"."page_id" <> "page_ab_tests"."variant_page_id"),
	CONSTRAINT "page_ab_tests_split_check" CHECK ("page_ab_tests"."split_percent" between 1 and 99),
	CONSTRAINT "page_ab_tests_goal_check" CHECK ("page_ab_tests"."goal" in ('opt_in', 'booking', 'purchase')),
	CONSTRAINT "page_ab_tests_status_check" CHECK ("page_ab_tests"."status" in ('running', 'ended')),
	CONSTRAINT "page_ab_tests_winner_check" CHECK ("page_ab_tests"."winner" is null or "page_ab_tests"."winner" in ('a', 'b'))
);
--> statement-breakpoint
CREATE TABLE "page_ab_visits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"test_id" uuid NOT NULL,
	"visitor_id" uuid NOT NULL,
	"variant" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_ab_visits_visitor_key" UNIQUE("test_id","visitor_id"),
	CONSTRAINT "page_ab_visits_variant_check" CHECK ("page_ab_visits"."variant" in ('a', 'b'))
);
--> statement-breakpoint
ALTER TABLE "page_ab_tests" ADD CONSTRAINT "page_ab_tests_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_ab_tests" ADD CONSTRAINT "page_ab_tests_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_ab_tests" ADD CONSTRAINT "page_ab_tests_page_fk" FOREIGN KEY ("page_id","sub_account_id") REFERENCES "public"."pages"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_ab_tests" ADD CONSTRAINT "page_ab_tests_variant_fk" FOREIGN KEY ("variant_page_id","sub_account_id") REFERENCES "public"."pages"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_ab_visits" ADD CONSTRAINT "page_ab_visits_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_ab_visits" ADD CONSTRAINT "page_ab_visits_test_fk" FOREIGN KEY ("test_id","sub_account_id") REFERENCES "public"."page_ab_tests"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "page_ab_tests_running_key" ON "page_ab_tests" USING btree ("page_id") WHERE "page_ab_tests"."status" = 'running';--> statement-breakpoint
CREATE INDEX "page_ab_tests_sub_account_idx" ON "page_ab_tests" USING btree ("sub_account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "page_ab_tests_variant_idx" ON "page_ab_tests" USING btree ("variant_page_id");
