CREATE TABLE "agency_role_edits" (
	"agency_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"permissions" text[] NOT NULL,
	"base_permissions" text[] NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_role_edits_agency_id_role_id_pk" PRIMARY KEY("agency_id","role_id")
);
--> statement-breakpoint
ALTER TABLE "agency_role_edits" ADD CONSTRAINT "agency_role_edits_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_role_edits" ADD CONSTRAINT "agency_role_edits_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_role_edits" ADD CONSTRAINT "agency_role_edits_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_role_edits_role_idx" ON "agency_role_edits" USING btree ("role_id");