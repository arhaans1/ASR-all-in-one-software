CREATE INDEX "audit_log_agency_actor_idx" ON "audit_log" USING btree ("agency_id","actor_user_id") WHERE actor_user_id is not null;--> statement-breakpoint
CREATE INDEX "audit_log_agency_impersonator_idx" ON "audit_log" USING btree ("agency_id","impersonator_user_id") WHERE impersonator_user_id is not null;
