-- "Block messages from this contact" (docs/CONVERSATIONS.md "Blocking a contact"): when and by whom.
ALTER TABLE "contacts" ADD COLUMN "messages_blocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "messages_blocked_by" uuid;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_messages_blocked_by_profiles_id_fk" FOREIGN KEY ("messages_blocked_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contacts_messages_blocked_idx" ON "contacts" USING btree ("sub_account_id") WHERE "contacts"."messages_blocked_at" is not null;