-- Member portals (docs/MULTI-PORTAL.md): a client account can have several, each with its own address, domain, look,
-- groups, courses and members. Each account's first portal has the account's own id, so every /learn/<account id>
-- address, sign-in link and session stays that portal's. portal_id on courses, communities, portal_settings and portal
-- domains is backfilled to it, and the portal_default trigger fills it the same way for inserts that leave it out, so
-- code written before portals keeps working. No behaviour changes here; the portal functions follow in later migrations.

CREATE TABLE "portals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portals_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "portals_name_check" CHECK (length(btrim("portals"."name")) between 1 and 80),
	CONSTRAINT "portals_status_check" CHECK ("portals"."status" in ('active', 'archived'))
);
--> statement-breakpoint
ALTER TABLE "portals" ADD CONSTRAINT "portals_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portals" ADD CONSTRAINT "portals_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "portals_sub_account_idx" ON "portals" USING btree ("sub_account_id");--> statement-breakpoint
-- Every client account's first portal, with the account's own id.
INSERT INTO "portals" ("id", "agency_id", "sub_account_id", "name") SELECT "id", "agency_id", "id", 'Main community' FROM "sub_accounts";--> statement-breakpoint
-- New client accounts get theirs as they are added.
CREATE FUNCTION app.add_first_portal() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.portals (id, agency_id, sub_account_id, name) VALUES (new.id, new.agency_id, new.id, 'Main community')
  ON CONFLICT (id) DO NOTHING;
  RETURN new;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.add_first_portal() FROM public;--> statement-breakpoint
CREATE TRIGGER add_first_portal AFTER INSERT ON public.sub_accounts FOR EACH ROW EXECUTE FUNCTION app.add_first_portal();--> statement-breakpoint
-- A row without a portal is the account's first portal's; a course's group is in its course's portal.
CREATE FUNCTION app.portal_default() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'communities' THEN
    IF new.course_id IS NOT NULL THEN
      new.portal_id := coalesce((SELECT c.portal_id FROM public.courses c WHERE c.id = new.course_id), new.portal_id);
    END IF;
  ELSIF TG_TABLE_NAME = 'domains' THEN
    IF new.purpose <> 'portal' THEN
      new.portal_id := NULL;
      RETURN new;
    END IF;
  END IF;
  IF new.portal_id IS NULL THEN
    new.portal_id := new.sub_account_id;
  END IF;
  RETURN new;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_default() FROM public;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "portal_id" uuid;--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "portal_id" uuid;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "portal_id" uuid;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "portal_id" uuid;--> statement-breakpoint
UPDATE "domains" SET "portal_id" = "sub_account_id" WHERE "purpose" = 'portal';--> statement-breakpoint
UPDATE "courses" SET "portal_id" = "sub_account_id";--> statement-breakpoint
UPDATE "portal_settings" SET "portal_id" = "sub_account_id";--> statement-breakpoint
UPDATE "communities" SET "portal_id" = "sub_account_id";--> statement-breakpoint
ALTER TABLE "courses" ALTER COLUMN "portal_id" SET DEFAULT null;--> statement-breakpoint
ALTER TABLE "courses" ALTER COLUMN "portal_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_settings" ALTER COLUMN "portal_id" SET DEFAULT null;--> statement-breakpoint
ALTER TABLE "portal_settings" ALTER COLUMN "portal_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "communities" ALTER COLUMN "portal_id" SET DEFAULT null;--> statement-breakpoint
ALTER TABLE "communities" ALTER COLUMN "portal_id" SET NOT NULL;--> statement-breakpoint
CREATE TRIGGER portal_default BEFORE INSERT OR UPDATE OF portal_id, course_id ON public.communities FOR EACH ROW EXECUTE FUNCTION app.portal_default();--> statement-breakpoint
CREATE TRIGGER portal_default BEFORE INSERT ON public.courses FOR EACH ROW EXECUTE FUNCTION app.portal_default();--> statement-breakpoint
CREATE TRIGGER portal_default BEFORE INSERT ON public.portal_settings FOR EACH ROW EXECUTE FUNCTION app.portal_default();--> statement-breakpoint
CREATE TRIGGER portal_default BEFORE INSERT OR UPDATE OF purpose, portal_id ON public.domains FOR EACH ROW EXECUTE FUNCTION app.portal_default();--> statement-breakpoint
ALTER TABLE "courses" ADD CONSTRAINT "courses_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD CONSTRAINT "portal_settings_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communities" ADD CONSTRAINT "communities_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "domains_portal_idx" ON "domains" USING btree ("portal_id") WHERE "domains"."purpose" = 'portal';--> statement-breakpoint
CREATE INDEX "courses_portal_idx" ON "courses" USING btree ("portal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "communities_portal_general_key" ON "communities" USING btree ("portal_id") WHERE kind = 'general';--> statement-breakpoint
CREATE INDEX "communities_portal_idx" ON "communities" USING btree ("portal_id");--> statement-breakpoint
ALTER TABLE "portal_settings" ADD CONSTRAINT "portal_settings_portal_key" UNIQUE("portal_id");--> statement-breakpoint
ALTER TABLE "domains" ADD CONSTRAINT "domains_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domains" ADD CONSTRAINT "domains_portal_check" CHECK (("domains"."purpose" = 'portal') = ("domains"."portal_id" is not null));