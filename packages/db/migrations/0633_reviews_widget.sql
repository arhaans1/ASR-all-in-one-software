ALTER TABLE "reputation_requests" ADD COLUMN "testimonial" text;--> statement-breakpoint
ALTER TABLE "reputation_requests" ADD COLUMN "public_ok" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reputation_requests" ADD COLUMN "shown_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "reputation_requests_shown_idx" ON "reputation_requests" USING btree ("sub_account_id","shown_at") WHERE "reputation_requests"."shown_at" is not null;--> statement-breakpoint
ALTER TABLE "reputation_requests" ADD CONSTRAINT "reputation_requests_testimonial_check" CHECK ("reputation_requests"."testimonial" is null or char_length("reputation_requests"."testimonial") <= 1000);--> statement-breakpoint
ALTER TABLE "reputation_requests" ADD CONSTRAINT "reputation_requests_shown_check" CHECK ("reputation_requests"."shown_at" is null or ("reputation_requests"."public_ok" and "reputation_requests"."rating" is not null));