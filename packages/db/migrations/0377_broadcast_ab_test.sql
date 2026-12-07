ALTER TABLE "broadcast_recipients" DROP CONSTRAINT "broadcast_recipients_status_check";--> statement-breakpoint
ALTER TABLE "broadcast_recipients" ADD COLUMN "variant" text;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD COLUMN "ab_test" jsonb;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD COLUMN "ab_winner" text;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD COLUMN "ab_decide_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "broadcast_recipients" ADD CONSTRAINT "broadcast_recipients_variant_check" CHECK ("broadcast_recipients"."variant" in ('a', 'b'));--> statement-breakpoint
ALTER TABLE "broadcast_recipients" ADD CONSTRAINT "broadcast_recipients_status_check" CHECK ("broadcast_recipients"."status" in ('queued', 'held', 'sending', 'sent', 'failed', 'skipped'));--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_ab_winner_check" CHECK ("broadcasts"."ab_winner" in ('a', 'b'));