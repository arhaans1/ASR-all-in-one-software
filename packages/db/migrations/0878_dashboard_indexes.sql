CREATE INDEX "opportunities_sub_account_status_idx" ON "opportunities" USING btree ("sub_account_id","status");--> statement-breakpoint
CREATE INDEX "form_submissions_sub_account_created_idx" ON "form_submissions" USING btree ("sub_account_id","created_at");--> statement-breakpoint
CREATE INDEX "messages_sub_account_created_idx" ON "messages" USING btree ("sub_account_id","created_at");--> statement-breakpoint
CREATE INDEX "workflow_events_sub_account_created_idx" ON "workflow_events" USING btree ("sub_account_id","created_at");--> statement-breakpoint
CREATE INDEX "webinar_registrations_sub_account_registered_idx" ON "webinar_registrations" USING btree ("sub_account_id","registered_at");