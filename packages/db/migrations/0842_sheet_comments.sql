CREATE TABLE "sheet_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"sheet_id" uuid NOT NULL,
	"parent_id" uuid,
	"tab_id" text,
	"cell" text,
	"body" text NOT NULL,
	"mentions" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"created_by" uuid,
	"edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sheet_comments_body_check" CHECK (length(btrim("sheet_comments"."body")) between 1 and 10000),
	CONSTRAINT "sheet_comments_mentions_check" CHECK (cardinality("sheet_comments"."mentions") <= 20),
	CONSTRAINT "sheet_comments_place_check" CHECK (("sheet_comments"."parent_id" is null and "sheet_comments"."tab_id" is not null and "sheet_comments"."cell" is not null and "sheet_comments"."tab_id" ~ '^[A-Za-z0-9_-]{1,64}$' and "sheet_comments"."cell" ~ '^[A-Z]{1,3}[1-9][0-9]{0,5}$') or ("sheet_comments"."parent_id" is not null and "sheet_comments"."tab_id" is null and "sheet_comments"."cell" is null and "sheet_comments"."resolved_at" is null))
);
--> statement-breakpoint
ALTER TABLE "sheet_comments" ADD CONSTRAINT "sheet_comments_parent_id_sheet_comments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."sheet_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sheet_comments" ADD CONSTRAINT "sheet_comments_resolved_by_profiles_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sheet_comments" ADD CONSTRAINT "sheet_comments_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sheet_comments" ADD CONSTRAINT "sheet_comments_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sheet_comments" ADD CONSTRAINT "sheet_comments_sheet_fk" FOREIGN KEY ("sheet_id","sub_account_id") REFERENCES "public"."sheets"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sheet_comments_sheet_idx" ON "sheet_comments" USING btree ("sheet_id","created_at");--> statement-breakpoint
CREATE INDEX "sheet_comments_parent_idx" ON "sheet_comments" USING btree ("parent_id");