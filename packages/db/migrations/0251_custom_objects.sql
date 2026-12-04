CREATE TABLE "custom_object_record_contacts" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_object_record_contacts_pkey" PRIMARY KEY("record_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "custom_object_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"object_id" uuid NOT NULL,
	"name" text NOT NULL,
	"values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"owner_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_object_records_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "custom_object_records_name_check" CHECK (length(btrim("custom_object_records"."name")) between 1 and 200),
	CONSTRAINT "custom_object_records_values_check" CHECK (jsonb_typeof("custom_object_records"."values") = 'object')
);
--> statement-breakpoint
CREATE TABLE "custom_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"plural_name" text NOT NULL,
	"description" text,
	"primary_label" text DEFAULT 'Name' NOT NULL,
	"fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_objects_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "custom_objects_key_unique" UNIQUE("sub_account_id","key"),
	CONSTRAINT "custom_objects_key_check" CHECK ("custom_objects"."key" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "custom_objects_name_check" CHECK (length(btrim("custom_objects"."name")) between 1 and 40 and length(btrim("custom_objects"."plural_name")) between 1 and 40),
	CONSTRAINT "custom_objects_primary_label_check" CHECK (length(btrim("custom_objects"."primary_label")) between 1 and 40),
	CONSTRAINT "custom_objects_description_check" CHECK (length("custom_objects"."description") <= 500),
	CONSTRAINT "custom_objects_fields_check" CHECK (jsonb_typeof("custom_objects"."fields") = 'array' and jsonb_array_length("custom_objects"."fields") <= 50)
);
--> statement-breakpoint
ALTER TABLE "custom_object_record_contacts" ADD CONSTRAINT "custom_object_record_contacts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_object_record_contacts" ADD CONSTRAINT "custom_object_record_contacts_record_fk" FOREIGN KEY ("record_id","sub_account_id") REFERENCES "public"."custom_object_records"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_object_record_contacts" ADD CONSTRAINT "custom_object_record_contacts_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_object_records" ADD CONSTRAINT "custom_object_records_owner_user_id_profiles_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_object_records" ADD CONSTRAINT "custom_object_records_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_object_records" ADD CONSTRAINT "custom_object_records_object_fk" FOREIGN KEY ("object_id","sub_account_id") REFERENCES "public"."custom_objects"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_objects" ADD CONSTRAINT "custom_objects_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "custom_object_record_contacts_contact_idx" ON "custom_object_record_contacts" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "custom_object_records_object_idx" ON "custom_object_records" USING btree ("object_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "custom_objects_name_key" ON "custom_objects" USING btree ("sub_account_id",lower(btrim("name")));