CREATE TABLE "member_blocks" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"blocked_contact_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_blocks_contact_id_blocked_contact_id_pk" PRIMARY KEY("contact_id","blocked_contact_id"),
	CONSTRAINT "member_blocks_self_check" CHECK ("member_blocks"."contact_id" <> "member_blocks"."blocked_contact_id")
);
--> statement-breakpoint
CREATE TABLE "member_chat_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"chat_id" uuid NOT NULL,
	"sender_contact_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_chat_messages_body_check" CHECK (char_length("member_chat_messages"."body") between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "member_chats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"contact_a" uuid NOT NULL,
	"contact_b" uuid NOT NULL,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"a_read_at" timestamp with time zone,
	"b_read_at" timestamp with time zone,
	"a_emailed_at" timestamp with time zone,
	"b_emailed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_chats_pair_key" UNIQUE("contact_a","contact_b"),
	CONSTRAINT "member_chats_pair_check" CHECK ("member_chats"."contact_a" < "member_chats"."contact_b")
);
--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "member_chat" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "member_blocks" ADD CONSTRAINT "member_blocks_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_blocks" ADD CONSTRAINT "member_blocks_blocked_contact_id_contacts_id_fk" FOREIGN KEY ("blocked_contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_blocks" ADD CONSTRAINT "member_blocks_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_chat_messages" ADD CONSTRAINT "member_chat_messages_chat_id_member_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."member_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_chat_messages" ADD CONSTRAINT "member_chat_messages_sender_contact_id_contacts_id_fk" FOREIGN KEY ("sender_contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_chat_messages" ADD CONSTRAINT "member_chat_messages_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_chats" ADD CONSTRAINT "member_chats_contact_a_contacts_id_fk" FOREIGN KEY ("contact_a") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_chats" ADD CONSTRAINT "member_chats_contact_b_contacts_id_fk" FOREIGN KEY ("contact_b") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_chats" ADD CONSTRAINT "member_chats_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_blocks_blocked_idx" ON "member_blocks" USING btree ("blocked_contact_id");--> statement-breakpoint
CREATE INDEX "member_chat_messages_chat_idx" ON "member_chat_messages" USING btree ("chat_id","created_at");--> statement-breakpoint
CREATE INDEX "member_chat_messages_sender_idx" ON "member_chat_messages" USING btree ("sender_contact_id","created_at");--> statement-breakpoint
CREATE INDEX "member_chats_a_idx" ON "member_chats" USING btree ("contact_a","last_message_at");--> statement-breakpoint
CREATE INDEX "member_chats_b_idx" ON "member_chats" USING btree ("contact_b","last_message_at");--> statement-breakpoint
ALTER TABLE "communities" ADD CONSTRAINT "communities_member_chat_check" CHECK (not "communities"."member_chat" or "communities"."kind" = 'general');