CREATE TABLE "webinar_live_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"webinar_id" uuid NOT NULL,
	"session_at" timestamp with time zone NOT NULL,
	"registration_id" uuid,
	"author_user_id" uuid,
	"author_name" text NOT NULL,
	"kind" text DEFAULT 'chat' NOT NULL,
	"body" text NOT NULL,
	"reply_to" uuid,
	"private" boolean DEFAULT false NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"highlighted" boolean DEFAULT false NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webinar_live_messages_kind_check" CHECK ("webinar_live_messages"."kind" in ('chat', 'question', 'answer'))
);
--> statement-breakpoint
ALTER TABLE "webinars" ADD COLUMN "live_state" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "webinars" ADD COLUMN "live_topic" text DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL;--> statement-breakpoint
ALTER TABLE "webinar_live_messages" ADD CONSTRAINT "webinar_live_messages_registration_id_webinar_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."webinar_registrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_live_messages" ADD CONSTRAINT "webinar_live_messages_author_user_id_profiles_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_live_messages" ADD CONSTRAINT "webinar_live_messages_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_live_messages" ADD CONSTRAINT "webinar_live_messages_webinar_fk" FOREIGN KEY ("webinar_id","sub_account_id") REFERENCES "public"."webinars"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webinar_live_messages_session_idx" ON "webinar_live_messages" USING btree ("webinar_id","session_at","created_at");