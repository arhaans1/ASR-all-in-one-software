CREATE TABLE "social_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"identity_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"post_external_id" text,
	"parent_external_id" text,
	"body" text DEFAULT '' NOT NULL,
	"permalink" text,
	"commented_at" timestamp with time zone DEFAULT now() NOT NULL,
	"message_id" uuid,
	"replied_at" timestamp with time zone,
	"private_reply_message_id" uuid,
	"private_replied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_comments_account_external_key" UNIQUE("account_id","external_id"),
	CONSTRAINT "social_comments_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "social_comments_ids_check" CHECK ("social_comments"."external_id" ~ '^[0-9_]{1,100}$' and ("social_comments"."post_external_id" is null or "social_comments"."post_external_id" ~ '^[0-9_]{1,100}$') and ("social_comments"."parent_external_id" is null or "social_comments"."parent_external_id" ~ '^[0-9_]{1,100}$')),
	CONSTRAINT "social_comments_body_check" CHECK (char_length("social_comments"."body") <= 10000),
	CONSTRAINT "social_comments_permalink_check" CHECK ("social_comments"."permalink" is null or ("social_comments"."permalink" ~ '^https://' and length("social_comments"."permalink") <= 2000))
);
--> statement-breakpoint
CREATE TABLE "social_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"external_user_id" text NOT NULL,
	"contact_id" uuid NOT NULL,
	"name" text,
	"username" text,
	"last_inbound_dm_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_identities_account_user_key" UNIQUE("account_id","external_user_id"),
	CONSTRAINT "social_identities_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "social_identities_user_check" CHECK ("social_identities"."external_user_id" ~ '^[0-9]{1,40}$'),
	CONSTRAINT "social_identities_name_check" CHECK (("social_identities"."name" is null or char_length("social_identities"."name") <= 200) and ("social_identities"."username" is null or char_length("social_identities"."username") <= 100))
);
--> statement-breakpoint
ALTER TABLE "messages" DROP CONSTRAINT "messages_channel_check";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "social" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_enrollments" ADD COLUMN "context" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD COLUMN "followers_count" integer;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD COLUMN "followers_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD COLUMN "webhooks_status" text;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD COLUMN "webhooks_error" text;--> statement-breakpoint
ALTER TABLE "social_post_targets" ADD COLUMN "insights" jsonb;--> statement-breakpoint
ALTER TABLE "social_post_targets" ADD COLUMN "insights_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "social_comments" ADD CONSTRAINT "social_comments_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_comments" ADD CONSTRAINT "social_comments_account_fk" FOREIGN KEY ("account_id","sub_account_id") REFERENCES "public"."social_accounts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_comments" ADD CONSTRAINT "social_comments_identity_fk" FOREIGN KEY ("identity_id","sub_account_id") REFERENCES "public"."social_identities"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_comments" ADD CONSTRAINT "social_comments_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_identities" ADD CONSTRAINT "social_identities_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_identities" ADD CONSTRAINT "social_identities_account_fk" FOREIGN KEY ("account_id","sub_account_id") REFERENCES "public"."social_accounts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_identities" ADD CONSTRAINT "social_identities_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "social_comments_contact_idx" ON "social_comments" USING btree ("contact_id","commented_at");--> statement-breakpoint
CREATE INDEX "social_comments_message_idx" ON "social_comments" USING btree ("message_id") WHERE "social_comments"."message_id" is not null;--> statement-breakpoint
CREATE INDEX "social_identities_contact_idx" ON "social_identities" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "social_post_targets_insights_idx" ON "social_post_targets" USING btree ("insights_at") WHERE "social_post_targets"."status" = 'posted';--> statement-breakpoint
CREATE INDEX "social_post_targets_external_idx" ON "social_post_targets" USING btree ("account_id","external_id") WHERE "social_post_targets"."external_id" is not null;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_social_check" CHECK (("messages"."social" is null or (jsonb_typeof("messages"."social") = 'object' and pg_column_size("messages"."social") <= 2000)) and (("messages"."channel" in ('facebook', 'instagram')) = ("messages"."social" is not null) or "messages"."direction" = 'note'));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_channel_check" CHECK ("messages"."channel" in ('email', 'whatsapp', 'whatsapp_qr', 'note', 'chat', 'facebook', 'instagram'));--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_webhooks_check" CHECK (("social_accounts"."webhooks_status" is null or "social_accounts"."webhooks_status" in ('on', 'error')) and ("social_accounts"."webhooks_error" is null or char_length("social_accounts"."webhooks_error") <= 500));--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_followers_check" CHECK ("social_accounts"."followers_count" is null or "social_accounts"."followers_count" >= 0);--> statement-breakpoint
ALTER TABLE "social_post_targets" ADD CONSTRAINT "social_post_targets_insights_check" CHECK ("social_post_targets"."insights" is null or (jsonb_typeof("social_post_targets"."insights") = 'object' and pg_column_size("social_post_targets"."insights") <= 4000));