CREATE TABLE "team_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"link" text,
	"email" boolean DEFAULT true NOT NULL,
	"emailed_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_notifications_kind_check" CHECK ("team_notifications"."kind" in ('whatsapp_qr_unlinked')),
	CONSTRAINT "team_notifications_link_check" CHECK ("team_notifications"."link" is null or "team_notifications"."link" like '/%')
);
--> statement-breakpoint
ALTER TABLE "messaging_channels" DROP CONSTRAINT "messaging_channels_kind_key";--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "whatsapp_qr_channel_id" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "messaging_channel_id" uuid;--> statement-breakpoint
ALTER TABLE "messaging_channels" ADD COLUMN "owner_user_id" uuid;--> statement-breakpoint
ALTER TABLE "messaging_channels" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_notifications_user_idx" ON "team_notifications" USING btree ("user_id","sub_account_id","created_at" DESC NULLS LAST) WHERE "team_notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX "team_notifications_email_idx" ON "team_notifications" USING btree ("created_at") WHERE "team_notifications"."email" and "team_notifications"."emailed_at" is null;--> statement-breakpoint
ALTER TABLE "messaging_channels" ADD CONSTRAINT "messaging_channels_owner_user_id_profiles_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversations_qr_channel_idx" ON "conversations" USING btree ("whatsapp_qr_channel_id") WHERE "conversations"."whatsapp_qr_channel_id" is not null;--> statement-breakpoint
CREATE INDEX "messages_channel_idx" ON "messages" USING btree ("messaging_channel_id") WHERE "messages"."messaging_channel_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "messaging_channels_one_per_kind" ON "messaging_channels" USING btree ("sub_account_id","kind") WHERE "messaging_channels"."kind" <> 'whatsapp_qr';--> statement-breakpoint
CREATE UNIQUE INDEX "messaging_channels_qr_owner_key" ON "messaging_channels" USING btree ("sub_account_id","owner_user_id") WHERE "messaging_channels"."kind" = 'whatsapp_qr' and "messaging_channels"."owner_user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "messaging_channels_qr_default_key" ON "messaging_channels" USING btree ("sub_account_id") WHERE "messaging_channels"."kind" = 'whatsapp_qr' and "messaging_channels"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "messaging_channels_qr_phone_key" ON "messaging_channels" USING btree ("sub_account_id","address") WHERE "messaging_channels"."kind" = 'whatsapp_qr' and "messaging_channels"."settings" ->> 'status' = 'connected';--> statement-breakpoint
ALTER TABLE "messaging_channels" ADD CONSTRAINT "messaging_channels_id_sub_account_key" UNIQUE("id","sub_account_id");--> statement-breakpoint
ALTER TABLE "messaging_channels" ADD CONSTRAINT "messaging_channels_default_check" CHECK (not "messaging_channels"."is_default" or "messaging_channels"."kind" = 'whatsapp_qr');--> statement-breakpoint
ALTER TABLE "messaging_channels" ADD CONSTRAINT "messaging_channels_owner_check" CHECK ("messaging_channels"."owner_user_id" is null or "messaging_channels"."kind" = 'whatsapp_qr');