CREATE TABLE "login_otps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"purpose" text NOT NULL,
	"identifier" text NOT NULL,
	"user_id" uuid,
	"code_hash" text NOT NULL,
	"salt" text NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"ip_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "login_otps_channel_check" CHECK ("login_otps"."channel" IN ('email', 'whatsapp')),
	CONSTRAINT "login_otps_purpose_check" CHECK ("login_otps"."purpose" IN ('login', 'verify_phone'))
);
--> statement-breakpoint
CREATE TABLE "login_phones" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"phone" text NOT NULL,
	"verified_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "login_phones_phone_check" CHECK ("login_phones"."phone" ~ '^\+[1-9][0-9]{7,14}$')
);
--> statement-breakpoint
ALTER TABLE "login_otps" ADD CONSTRAINT "login_otps_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_phones" ADD CONSTRAINT "login_phones_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "login_otps_identifier_idx" ON "login_otps" USING btree ("channel","identifier","created_at");--> statement-breakpoint
CREATE INDEX "login_otps_ip_idx" ON "login_otps" USING btree ("ip_hash","created_at");--> statement-breakpoint
CREATE INDEX "login_otps_created_idx" ON "login_otps" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "login_phones_phone_key" ON "login_phones" USING btree ("phone");