-- Community event reminder emails (docs/COMMUNITY.md "Event reminders").
CREATE TABLE "community_event_reminders" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_event_reminders_event_id_contact_id_kind_pk" PRIMARY KEY("event_id","contact_id","kind"),
	CONSTRAINT "community_event_reminders_kind_check" CHECK ("community_event_reminders"."kind" in ('1d', '1h'))
);
--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "reminders" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "origin" text;--> statement-breakpoint
ALTER TABLE "community_event_reminders" ADD CONSTRAINT "community_event_reminders_event_id_community_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."community_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_reminders" ADD CONSTRAINT "community_event_reminders_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_reminders" ADD CONSTRAINT "community_event_reminders_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_reminders_check" CHECK ("community_events"."reminders" <@ array['1d', '1h']::text[]);--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_origin_check" CHECK ("community_events"."origin" is null or "community_events"."origin" ~ '^https?://[^/]+$');