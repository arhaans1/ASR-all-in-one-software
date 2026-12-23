-- Foreign keys on busy or growing tables that no index started with: deleting or changing the row they point to, and
-- row-level security's filter by client account, read the whole table. Only these tables: every index also costs each
-- write, so the advisor's other suggestions (small tables, or columns an index already leads with) are left out.
CREATE INDEX "pages_created_by_idx" ON "pages" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "conversations_assigned_user_idx" ON "conversations" USING btree ("assigned_user_id");--> statement-breakpoint
CREATE INDEX "course_enrollments_sub_account_idx" ON "course_enrollments" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "course_lessons_sub_account_idx" ON "course_lessons" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "course_modules_sub_account_idx" ON "course_modules" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "lesson_progress_lesson_idx" ON "lesson_progress" USING btree ("lesson_id");--> statement-breakpoint
CREATE INDEX "lesson_progress_sub_account_idx" ON "lesson_progress" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "communities_sub_account_idx" ON "communities" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "community_channels_community_idx" ON "community_channels" USING btree ("community_id");--> statement-breakpoint
CREATE INDEX "community_channels_sub_account_idx" ON "community_channels" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "community_comments_sub_account_idx" ON "community_comments" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "community_members_sub_account_idx" ON "community_members" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "community_posts_sub_account_idx" ON "community_posts" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "community_posts_author_contact_idx" ON "community_posts" USING btree ("author_contact_id");--> statement-breakpoint
CREATE INDEX "funnel_steps_sub_account_idx" ON "funnel_steps" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "meta_event_queue_sub_account_idx" ON "meta_event_queue" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "meta_event_queue_contact_idx" ON "meta_event_queue" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "meta_event_queue_dataset_idx" ON "meta_event_queue" USING btree ("dataset_id");--> statement-breakpoint
CREATE INDEX "community_member_tiers_contact_fk_idx" ON "community_member_tiers" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "community_member_tiers_sub_account_idx" ON "community_member_tiers" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "community_levels_sub_account_idx" ON "community_levels" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "community_member_badges_contact_idx" ON "community_member_badges" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "community_member_badges_sub_account_idx" ON "community_member_badges" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "drive_import_items_sub_account_idx" ON "drive_import_items" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "drive_import_items_media_asset_idx" ON "drive_import_items" USING btree ("media_asset_id");--> statement-breakpoint
CREATE INDEX "drive_import_jobs_created_by_idx" ON "drive_import_jobs" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "drive_import_jobs_folder_idx" ON "drive_import_jobs" USING btree ("folder_id");