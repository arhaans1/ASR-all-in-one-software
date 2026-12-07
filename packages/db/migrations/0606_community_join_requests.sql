CREATE TABLE "community_join_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"questions" text[] DEFAULT '{}'::text[] NOT NULL,
	"answers" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_join_requests_contact_key" UNIQUE("community_id","contact_id"),
	CONSTRAINT "community_join_requests_answers_check" CHECK (cardinality("community_join_requests"."answers") <= 3 and cardinality("community_join_requests"."questions") <= 3)
);
--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "join_mode" text DEFAULT 'closed' NOT NULL;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "join_questions" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "community_join_requests" ADD CONSTRAINT "community_join_requests_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_join_requests" ADD CONSTRAINT "community_join_requests_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_join_requests" ADD CONSTRAINT "community_join_requests_community_fk" FOREIGN KEY ("community_id","sub_account_id") REFERENCES "public"."communities"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_join_requests_contact_idx" ON "community_join_requests" USING btree ("contact_id");--> statement-breakpoint
ALTER TABLE "communities" ADD CONSTRAINT "communities_join_mode_check" CHECK ("communities"."join_mode" in ('closed', 'open', 'request'));--> statement-breakpoint
ALTER TABLE "communities" ADD CONSTRAINT "communities_join_group_check" CHECK ("communities"."join_mode" = 'closed' or ("communities"."kind" = 'group' and "communities"."course_id" is null));--> statement-breakpoint
ALTER TABLE "communities" ADD CONSTRAINT "communities_join_questions_check" CHECK (cardinality("communities"."join_questions") <= 3);