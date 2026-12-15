CREATE TABLE "platform_admin_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by" uuid,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_admin_invites_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "platform_admin_invites_email_check" CHECK ("platform_admin_invites"."email" = lower(btrim("platform_admin_invites"."email")) and char_length("platform_admin_invites"."email") between 3 and 320)
);
--> statement-breakpoint
ALTER TABLE "platform_admin_invites" ADD CONSTRAINT "platform_admin_invites_invited_by_profiles_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admin_invites" ADD CONSTRAINT "platform_admin_invites_accepted_by_profiles_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "platform_admin_invites_open_email_key" ON "platform_admin_invites" USING btree ("email") WHERE "platform_admin_invites"."accepted_at" is null and "platform_admin_invites"."revoked_at" is null;