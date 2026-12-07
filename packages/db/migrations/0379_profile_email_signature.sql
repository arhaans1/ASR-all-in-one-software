-- A person's email signature (docs/CONVERSATIONS.md "Email signature"), added under their inbox emails when they ask.
-- profiles_update (0001) already lets people change only their own row.
ALTER TABLE "profiles" ADD COLUMN "email_signature" text;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_email_signature_check" CHECK ("profiles"."email_signature" IS NULL OR char_length("profiles"."email_signature") <= 1000);