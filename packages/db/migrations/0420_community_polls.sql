-- Community polls (docs/COMMUNITY.md "Polls"): answers on a team post, and each member's vote.
CREATE TABLE "community_poll_votes" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"choice" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_poll_votes_post_id_contact_id_pk" PRIMARY KEY("post_id","contact_id"),
	CONSTRAINT "community_poll_votes_choice_check" CHECK ("community_poll_votes"."choice" between 0 and 5)
);
--> statement-breakpoint
ALTER TABLE "community_posts" ADD COLUMN "poll_options" text[];--> statement-breakpoint
ALTER TABLE "community_posts" ADD COLUMN "poll_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "community_poll_votes" ADD CONSTRAINT "community_poll_votes_post_id_community_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."community_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_poll_votes" ADD CONSTRAINT "community_poll_votes_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_posts" ADD CONSTRAINT "community_posts_poll_check" CHECK ("community_posts"."poll_options" is null or cardinality("community_posts"."poll_options") between 2 and 6);--> statement-breakpoint
ALTER TABLE "community_posts" ADD CONSTRAINT "community_posts_poll_closed_check" CHECK ("community_posts"."poll_closed_at" is null or "community_posts"."poll_options" is not null);