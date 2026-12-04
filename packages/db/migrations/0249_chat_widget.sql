ALTER TABLE "messages" DROP CONSTRAINT "messages_channel_check";--> statement-breakpoint
ALTER TABLE "messaging_channels" DROP CONSTRAINT "messaging_channels_kind_check";--> statement-breakpoint
CREATE INDEX "messages_chat_inbound_idx" ON "messages" USING btree ("sub_account_id","created_at") WHERE "messages"."channel" = 'chat' and "messages"."direction" = 'inbound';--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_channel_check" CHECK ("messages"."channel" in ('email', 'whatsapp', 'whatsapp_qr', 'note', 'chat')) NOT VALID;--> statement-breakpoint
ALTER TABLE "messages" VALIDATE CONSTRAINT "messages_channel_check";--> statement-breakpoint
ALTER TABLE "messaging_channels" ADD CONSTRAINT "messaging_channels_kind_check" CHECK ("messaging_channels"."kind" in ('email', 'whatsapp', 'whatsapp_qr', 'imap', 'chat'));