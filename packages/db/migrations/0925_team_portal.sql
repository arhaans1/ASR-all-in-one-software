-- Team members in the member portal (docs/COURSES.md "Team in the portal"). A team member's portal identity is a
-- contact in that client account linked to their user: contacts.team_user_id. One per person per account; set only by
-- app.team_portal_sync (0926). Nullable, so every existing contact stays as it is.
ALTER TABLE "contacts" ADD COLUMN "team_user_id" uuid;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_team_user_fk" FOREIGN KEY ("team_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_team_user_key" ON "contacts" USING btree ("sub_account_id","team_user_id") WHERE "contacts"."team_user_id" is not null;--> statement-breakpoint
CREATE INDEX "contacts_team_user_idx" ON "contacts" USING btree ("team_user_id") WHERE "contacts"."team_user_id" is not null;
