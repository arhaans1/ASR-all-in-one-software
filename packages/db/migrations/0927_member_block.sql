-- "Remove member" and "Block from rejoining" (docs/COURSES.md "Remove a member"). A blocked contact gets no course or
-- community access from a purchase, automation, bundle or join request until someone unblocks them. Set only by
-- app.remove_member / app.unblock_member (0928). Nullable, so every existing contact stays as it is.
ALTER TABLE "contacts" ADD COLUMN "portal_blocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "portal_blocked_by" uuid;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_portal_blocked_by_fk" FOREIGN KEY ("portal_blocked_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contacts_portal_blocked_idx" ON "contacts" USING btree ("sub_account_id") WHERE "contacts"."portal_blocked_at" is not null;
