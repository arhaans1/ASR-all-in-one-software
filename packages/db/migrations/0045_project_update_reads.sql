CREATE TABLE "project_update_reads" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_update_reads_project_id_user_id_pk" PRIMARY KEY("project_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "project_update_reads" ADD CONSTRAINT "project_update_reads_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_update_reads" ADD CONSTRAINT "project_update_reads_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_update_reads" ADD CONSTRAINT "project_update_reads_project_fk" FOREIGN KEY ("project_id","sub_account_id") REFERENCES "public"."projects"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;