ALTER TABLE "community_engagement_settings" ADD COLUMN "effort_only_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "community_engagement_settings" ADD COLUMN "wins_channel_id" uuid;--> statement-breakpoint
ALTER TABLE "community_engagement_settings" ADD COLUMN "effort_only_notice" text;--> statement-breakpoint
ALTER TABLE "community_engagement_settings" ADD CONSTRAINT "community_engagement_settings_wins_channel_id_community_channels_id_fk" FOREIGN KEY ("wins_channel_id") REFERENCES "public"."community_channels"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_engagement_settings" ADD CONSTRAINT "community_engagement_settings_effort_notice_check" CHECK ("community_engagement_settings"."effort_only_notice" is null or length("community_engagement_settings"."effort_only_notice") <= 2000);--> statement-breakpoint

-- ── Effort-only privacy mode (docs/COMMUNITY.md) ──────────────────────────────────────────────────────────────────
-- Same checks as before, plus: a portal's wins channel must be a channel of one of that portal's own communities.
CREATE OR REPLACE FUNCTION app.engagement_row_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'community_member_badges' THEN
    SELECT b.portal_id INTO NEW.portal_id FROM public.community_badges b WHERE b.id = NEW.badge_id AND b.sub_account_id = NEW.sub_account_id;
    RETURN NEW;
  END IF;
  IF NEW.replay_channel_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
      WHERE ch.id = NEW.replay_channel_id AND cm.sub_account_id = NEW.sub_account_id) THEN
    RAISE EXCEPTION 'replay channel not in this account' USING ERRCODE = '23503';
  END IF;
  -- Nested: community_events has no wins_channel_id, and PL/pgSQL resolves NEW's fields before AND short-circuits.
  IF TG_TABLE_NAME = 'community_engagement_settings' THEN
    IF NEW.wins_channel_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
        WHERE ch.id = NEW.wins_channel_id AND cm.sub_account_id = NEW.sub_account_id AND cm.portal_id = NEW.portal_id) THEN
      RAISE EXCEPTION 'wins channel not in this portal' USING ERRCODE = '23503';
    END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.engagement_row_check() FROM public, anon, authenticated;
--> statement-breakpoint
DROP TRIGGER engagement_row_check ON public.community_engagement_settings;
--> statement-breakpoint
CREATE TRIGGER engagement_row_check BEFORE INSERT OR UPDATE OF replay_channel_id, wins_channel_id, portal_id ON public.community_engagement_settings FOR EACH ROW EXECUTE FUNCTION app.engagement_row_check();
