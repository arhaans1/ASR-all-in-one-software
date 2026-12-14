CREATE TABLE "page_popup_visits" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"popup_id" text NOT NULL,
	"visitor_id" uuid NOT NULL,
	"day" date NOT NULL,
	"opens" integer DEFAULT 1 NOT NULL,
	"converted" boolean DEFAULT false NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_popup_visits_pkey" PRIMARY KEY("page_id","popup_id","day","visitor_id"),
	CONSTRAINT "page_popup_visits_popup_check" CHECK ("page_popup_visits"."popup_id" ~ '^(main|pp-[a-z0-9]{4,20})$'),
	CONSTRAINT "page_popup_visits_opens_check" CHECK ("page_popup_visits"."opens" > 0)
);
--> statement-breakpoint
ALTER TABLE "page_popup_visits" ADD CONSTRAINT "page_popup_visits_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_popup_visits" ADD CONSTRAINT "page_popup_visits_page_fk" FOREIGN KEY ("page_id","sub_account_id") REFERENCES "public"."pages"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_popup_visits_day_idx" ON "page_popup_visits" USING btree ("day");