CREATE TABLE "form_visits" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"form_id" uuid NOT NULL,
	"visitor_id" uuid NOT NULL,
	"day" date NOT NULL,
	"views" integer DEFAULT 1 NOT NULL,
	"started" boolean DEFAULT false NOT NULL,
	"max_step" integer DEFAULT 1 NOT NULL,
	"submitted" boolean DEFAULT false NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "form_visits_pkey" PRIMARY KEY("form_id","day","visitor_id"),
	CONSTRAINT "form_visits_counts_check" CHECK ("form_visits"."views" >= 0 and "form_visits"."max_step" between 1 and 50)
);
--> statement-breakpoint
ALTER TABLE "form_visits" ADD CONSTRAINT "form_visits_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_visits" ADD CONSTRAINT "form_visits_form_fk" FOREIGN KEY ("form_id","sub_account_id") REFERENCES "public"."forms"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "form_visits_day_idx" ON "form_visits" USING btree ("day");