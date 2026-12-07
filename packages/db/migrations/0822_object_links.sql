ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_id_sub_account_key" UNIQUE("id","sub_account_id");--> statement-breakpoint
CREATE TABLE "custom_object_record_companies" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_object_record_companies_pkey" PRIMARY KEY("record_id","company_id")
);
--> statement-breakpoint
CREATE TABLE "custom_object_record_deals" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"opportunity_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_object_record_deals_pkey" PRIMARY KEY("record_id","opportunity_id")
);
--> statement-breakpoint
ALTER TABLE "custom_object_record_companies" ADD CONSTRAINT "custom_object_record_companies_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_object_record_companies" ADD CONSTRAINT "custom_object_record_companies_record_fk" FOREIGN KEY ("record_id","sub_account_id") REFERENCES "public"."custom_object_records"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_object_record_companies" ADD CONSTRAINT "custom_object_record_companies_company_fk" FOREIGN KEY ("company_id","sub_account_id") REFERENCES "public"."companies"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_object_record_deals" ADD CONSTRAINT "custom_object_record_deals_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_object_record_deals" ADD CONSTRAINT "custom_object_record_deals_record_fk" FOREIGN KEY ("record_id","sub_account_id") REFERENCES "public"."custom_object_records"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_object_record_deals" ADD CONSTRAINT "custom_object_record_deals_deal_fk" FOREIGN KEY ("opportunity_id","sub_account_id") REFERENCES "public"."opportunities"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "custom_object_record_companies_company_idx" ON "custom_object_record_companies" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "custom_object_record_deals_deal_idx" ON "custom_object_record_deals" USING btree ("opportunity_id");