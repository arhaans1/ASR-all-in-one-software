ALTER TABLE "contacts" ADD COLUMN "wa_group_jid" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "wa_group_channel_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_wa_group_key" ON "contacts" USING btree ("sub_account_id","wa_group_jid") WHERE "contacts"."wa_group_jid" is not null;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_wa_group_check" CHECK ("contacts"."wa_group_jid" is null or ("contacts"."wa_group_jid" ~ '^[0-9]+(-[0-9]+)?@g\.us$' and "contacts"."phone" is null and "contacts"."email" is null));--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_wa_group_channel_check" CHECK ("contacts"."wa_group_channel_id" is null or "contacts"."wa_group_jid" is not null);--> statement-breakpoint
-- The number in the group belongs to the same client account; removing the number turns the group off (keeps the contact).
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_wa_group_channel_fk" FOREIGN KEY ("wa_group_channel_id","sub_account_id") REFERENCES "messaging_channels"("id","sub_account_id") ON DELETE SET NULL ("wa_group_channel_id");
