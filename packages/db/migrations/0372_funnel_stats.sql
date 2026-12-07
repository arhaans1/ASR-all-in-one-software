CREATE TABLE "page_visits" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"visitor_id" uuid NOT NULL,
	"day" date NOT NULL,
	"views" integer DEFAULT 1 NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_visits_pkey" PRIMARY KEY("page_id","day","visitor_id"),
	CONSTRAINT "page_visits_views_check" CHECK ("page_visits"."views" > 0)
);
--> statement-breakpoint
ALTER TABLE "page_visits" ADD CONSTRAINT "page_visits_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_visits" ADD CONSTRAINT "page_visits_page_fk" FOREIGN KEY ("page_id","sub_account_id") REFERENCES "public"."pages"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_visits_day_idx" ON "page_visits" USING btree ("day");