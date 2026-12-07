-- Community rows must belong to their community's (or post's) own account: before this, someone with the Community
-- module in one account could hang a post, comment, like or vote on another account's community (row-level security
-- checks the account written on the row, not the community's). The unique key comes first so the keys can use it.
ALTER TABLE "community_posts" ADD CONSTRAINT "community_posts_id_sub_account_key" UNIQUE("id","sub_account_id");--> statement-breakpoint
ALTER TABLE "community_posts" ADD CONSTRAINT "community_posts_community_fk" FOREIGN KEY ("community_id","sub_account_id") REFERENCES "public"."communities"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_comments" ADD CONSTRAINT "community_comments_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_likes" ADD CONSTRAINT "community_likes_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_poll_votes" ADD CONSTRAINT "community_poll_votes_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_scheduled_posts" ADD CONSTRAINT "community_scheduled_posts_community_fk" FOREIGN KEY ("community_id","sub_account_id") REFERENCES "public"."communities"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- The same for funnel steps: a step's page must be one of the account's own pages (as domains already check).
ALTER POLICY funnel_steps_write ON public.funnel_steps WITH CHECK (app.can_manage_sub_account(sub_account_id)
  AND (page_id IS NULL OR EXISTS (SELECT 1 FROM public.pages p WHERE p.id = funnel_steps.page_id AND p.sub_account_id = funnel_steps.sub_account_id)));
