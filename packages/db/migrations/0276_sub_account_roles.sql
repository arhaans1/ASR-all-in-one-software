ALTER TABLE "invitations" ADD COLUMN "role_id" uuid;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "data_scope" text;--> statement-breakpoint
ALTER TABLE "roles" ADD COLUMN "sub_account_id" uuid;--> statement-breakpoint
ALTER TABLE "roles" ADD COLUMN "data_scope" text;--> statement-breakpoint
ALTER TABLE "roles" ADD COLUMN "pushed_from" uuid;--> statement-breakpoint
ALTER TABLE "roles" ADD COLUMN "push_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_pushed_from_fk" FOREIGN KEY ("pushed_from") REFERENCES "public"."roles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "roles_sub_account_idx" ON "roles" USING btree ("sub_account_id");--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_pushed_copy_key" UNIQUE("pushed_from","sub_account_id");--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_data_scope_check" CHECK ("invitations"."data_scope" is null or "invitations"."data_scope" in ('all', 'team', 'assigned'));--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_sub_account_check" CHECK ("roles"."sub_account_id" is null or ("roles"."level" = 'sub_account' and not "roles"."is_system"));--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_data_scope_check" CHECK ("roles"."data_scope" is null or "roles"."data_scope" in ('all', 'team', 'assigned'));