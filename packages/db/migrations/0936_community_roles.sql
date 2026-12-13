CREATE TABLE "community_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"role" text DEFAULT 'moderator' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_roles_key" UNIQUE("community_id","contact_id"),
	CONSTRAINT "community_roles_role_check" CHECK ("community_roles"."role" in ('owner', 'admin', 'moderator'))
);
--> statement-breakpoint
ALTER TABLE "community_roles" ADD CONSTRAINT "community_roles_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_roles" ADD CONSTRAINT "community_roles_community_fk" FOREIGN KEY ("community_id","sub_account_id") REFERENCES "public"."communities"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_roles" ADD CONSTRAINT "community_roles_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_roles_contact_idx" ON "community_roles" USING btree ("contact_id");