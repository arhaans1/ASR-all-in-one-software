-- Community Phase 2 (docs/COMMUNITY.md "Rich posts", "Reactions", "Tags", "Reports and hiding", "Saved posts"):
-- triggers, row-level security, audit, the like ↔ reaction sync and its backfill, and the private files bucket.
-- Members have no Supabase session: they read and write these tables only through the app.* functions in 1445
-- (app_service, after the signed student session). The team reads with Community and changes with the rules below.

-- ── Each portal's tags, reports and feed settings fill portal_id like other portal rows (docs/MULTI-PORTAL.md) ──
CREATE TRIGGER portal_default BEFORE INSERT ON public.community_tags FOR EACH ROW EXECUTE FUNCTION app.portal_default();
--> statement-breakpoint
CREATE TRIGGER portal_default BEFORE INSERT ON public.community_reports FOR EACH ROW EXECUTE FUNCTION app.portal_default();
--> statement-breakpoint
CREATE TRIGGER portal_default BEFORE INSERT ON public.community_feed_settings FOR EACH ROW EXECUTE FUNCTION app.portal_default();
--> statement-breakpoint

-- ── Limits that need other rows ──────────────────────────────────────────────────────────────────────────────────
-- Up to 10 images, 5 files and one voice note on a post.
CREATE OR REPLACE FUNCTION app.community_post_media_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n int;
BEGIN
  SELECT count(*) INTO v_n FROM public.community_post_media WHERE post_id = NEW.post_id AND kind = NEW.kind;
  IF v_n >= (CASE NEW.kind WHEN 'image' THEN 10 WHEN 'file' THEN 5 ELSE 1 END) THEN
    RAISE EXCEPTION '%', CASE NEW.kind WHEN 'image' THEN 'a post can have up to 10 images' WHEN 'file' THEN 'a post can have up to 5 files'
      ELSE 'a post can have one voice note' END USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_post_media_check() FROM public;
--> statement-breakpoint
CREATE TRIGGER community_post_media_check BEFORE INSERT ON public.community_post_media FOR EACH ROW EXECUTE FUNCTION app.community_post_media_check();
--> statement-breakpoint
-- A post's tags come from its own portal, three at most.
CREATE OR REPLACE FUNCTION app.community_post_tag_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.community_tags t JOIN public.community_posts p ON p.id = NEW.post_id
                 JOIN public.communities c ON c.id = p.community_id
                 WHERE t.id = NEW.tag_id AND t.portal_id = c.portal_id) THEN
    RAISE EXCEPTION 'that tag belongs to another portal' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.community_post_tags WHERE post_id = NEW.post_id) >= 3 THEN
    RAISE EXCEPTION 'a post can have up to 3 tags' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_post_tag_check() FROM public;
--> statement-breakpoint
CREATE TRIGGER community_post_tag_check BEFORE INSERT ON public.community_post_tags FOR EACH ROW EXECUTE FUNCTION app.community_post_tag_check();
--> statement-breakpoint
-- A report's portal is the portal of what it's about.
CREATE OR REPLACE FUNCTION app.community_report_portal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.post_id IS NOT NULL THEN
    SELECT c.portal_id INTO NEW.portal_id FROM public.community_posts p JOIN public.communities c ON c.id = p.community_id WHERE p.id = NEW.post_id;
  ELSIF NEW.comment_id IS NOT NULL THEN
    SELECT c.portal_id INTO NEW.portal_id FROM public.community_comments cc JOIN public.community_posts p ON p.id = cc.post_id
      JOIN public.communities c ON c.id = p.community_id WHERE cc.id = NEW.comment_id;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_report_portal() FROM public;
--> statement-breakpoint
CREATE TRIGGER community_report_portal BEFORE INSERT ON public.community_reports FOR EACH ROW EXECUTE FUNCTION app.community_report_portal();
--> statement-breakpoint

-- ── Polls: members may add one too, unless the portal turned member polls off ───────────────────────────────────
-- Same checks as 0421; "only team posts have polls" now applies only where member polls are off.
CREATE OR REPLACE FUNCTION app.member_polls_on(p_community_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT s.member_polls FROM public.community_feed_settings s JOIN public.communities c ON c.portal_id = s.portal_id
                   WHERE c.id = p_community_id), true);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_polls_on(uuid) FROM public;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.community_poll_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v text[];
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.poll_options IS DISTINCT FROM OLD.poll_options THEN
    RAISE EXCEPTION 'a poll''s answers can''t be changed' USING ERRCODE = '55000';
  END IF;
  IF NEW.poll_options IS NULL THEN RETURN NEW; END IF;
  -- Nested, so team posts never call member_polls_on (only the portal's functions may).
  IF NEW.author_user_id IS NULL AND (TG_OP = 'UPDATE' AND OLD.poll_options IS NOT NULL) IS NOT TRUE THEN
    IF NOT app.member_polls_on(NEW.community_id) THEN
      RAISE EXCEPTION 'only team posts have polls' USING ERRCODE = '22023';
    END IF;
  END IF;
  SELECT array_agg(btrim(o) ORDER BY n) INTO v FROM unnest(NEW.poll_options) WITH ORDINALITY AS x(o, n);
  IF EXISTS (SELECT 1 FROM unnest(v) o WHERE o IS NULL OR char_length(o) NOT BETWEEN 1 AND 80)
     OR (SELECT count(DISTINCT lower(o)) FROM unnest(v) o) <> cardinality(v) THEN
    RAISE EXCEPTION 'check the poll answers' USING ERRCODE = '22023';
  END IF;
  NEW.poll_options := v;
  RETURN NEW;
END; $$;
--> statement-breakpoint

-- ── Reactions ↔ likes ────────────────────────────────────────────────────────────────────────────────────────────
-- A heart reaction writes the like row and the like row writes a heart reaction, so like counts, points and older
-- tools keep working whichever side changes. The depth check stops each side answering the other's change.
CREATE OR REPLACE FUNCTION app.community_reaction_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN RETURN NULL; END IF;
  IF TG_OP <> 'INSERT' AND OLD.emoji = 'like' AND (TG_OP = 'DELETE' OR NEW.emoji <> 'like') THEN
    IF OLD.post_id IS NOT NULL THEN
      DELETE FROM public.community_likes WHERE post_id = OLD.post_id AND contact_id = OLD.contact_id;
    ELSE
      DELETE FROM public.community_comment_likes WHERE comment_id = OLD.comment_id AND contact_id = OLD.contact_id;
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.emoji = 'like' AND (TG_OP = 'INSERT' OR OLD.emoji <> 'like') THEN
    IF NEW.post_id IS NOT NULL THEN
      INSERT INTO public.community_likes (agency_id, sub_account_id, post_id, contact_id)
      VALUES (NEW.agency_id, NEW.sub_account_id, NEW.post_id, NEW.contact_id) ON CONFLICT DO NOTHING;
    ELSE
      INSERT INTO public.community_comment_likes (agency_id, sub_account_id, comment_id, contact_id)
      VALUES (NEW.agency_id, NEW.sub_account_id, NEW.comment_id, NEW.contact_id) ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_reaction_sync() FROM public;
--> statement-breakpoint
CREATE TRIGGER community_reaction_sync AFTER INSERT OR UPDATE OF emoji OR DELETE ON public.community_reactions
  FOR EACH ROW EXECUTE FUNCTION app.community_reaction_sync();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.community_like_reaction_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  IF pg_trigger_depth() > 1 THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  -- Only people who are contacts of the same account can react (likes from elsewhere just stay likes).
  IF NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = r.contact_id AND sub_account_id = r.sub_account_id) THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'community_likes' THEN
    IF TG_OP = 'DELETE' THEN
      DELETE FROM public.community_reactions WHERE post_id = r.post_id AND contact_id = r.contact_id AND emoji = 'like';
    ELSE
      INSERT INTO public.community_reactions (agency_id, sub_account_id, post_id, contact_id, emoji)
      VALUES (r.agency_id, r.sub_account_id, r.post_id, r.contact_id, 'like')
      ON CONFLICT (post_id, contact_id) WHERE post_id IS NOT NULL DO UPDATE SET emoji = 'like', updated_at = now();
    END IF;
  ELSE
    IF TG_OP = 'DELETE' THEN
      DELETE FROM public.community_reactions WHERE comment_id = r.comment_id AND contact_id = r.contact_id AND emoji = 'like';
    ELSE
      INSERT INTO public.community_reactions (agency_id, sub_account_id, comment_id, contact_id, emoji)
      VALUES (r.agency_id, r.sub_account_id, r.comment_id, r.contact_id, 'like')
      ON CONFLICT (comment_id, contact_id) WHERE comment_id IS NOT NULL DO UPDATE SET emoji = 'like', updated_at = now();
    END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_like_reaction_sync() FROM public;
--> statement-breakpoint
CREATE TRIGGER community_like_reaction_sync AFTER INSERT OR DELETE ON public.community_likes
  FOR EACH ROW EXECUTE FUNCTION app.community_like_reaction_sync();
--> statement-breakpoint
CREATE TRIGGER community_like_reaction_sync AFTER INSERT OR DELETE ON public.community_comment_likes
  FOR EACH ROW EXECUTE FUNCTION app.community_like_reaction_sync();
--> statement-breakpoint
-- Every like so far becomes a heart reaction (the like rows already exist: the sync only re-inserts them as no-ops).
INSERT INTO public.community_reactions (agency_id, sub_account_id, post_id, contact_id, emoji, created_at, updated_at)
SELECT l.agency_id, l.sub_account_id, l.post_id, l.contact_id, 'like', l.created_at, l.created_at
FROM public.community_likes l JOIN public.contacts c ON c.id = l.contact_id AND c.sub_account_id = l.sub_account_id
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO public.community_reactions (agency_id, sub_account_id, comment_id, contact_id, emoji, created_at, updated_at)
SELECT l.agency_id, l.sub_account_id, l.comment_id, l.contact_id, 'like', l.created_at, l.created_at
FROM public.community_comment_likes l JOIN public.contacts c ON c.id = l.contact_id AND c.sub_account_id = l.sub_account_id
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- ── Row-level security ───────────────────────────────────────────────────────────────────────────────────────────
-- What's on a post (media, link card, tags, poll settings): read with Community; changed by the post's own team
-- author, account admins or anyone with "Moderate the community" — the same people who can change the post.
CREATE OR REPLACE FUNCTION app.community_post_editable(p_post_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.community_posts p WHERE p.id = p_post_id
    AND app.has_module(p.sub_account_id, 'community')
    AND (p.author_user_id = auth.uid() OR app.can_manage_sub_account(p.sub_account_id) OR app.can(p.sub_account_id, 'community.moderate')));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_post_editable(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_post_editable(uuid) TO authenticated;
--> statement-breakpoint
ALTER TABLE public.community_post_media ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_post_media_select ON public.community_post_media FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_post_media_write ON public.community_post_media FOR ALL TO authenticated
  USING (app.community_post_editable(post_id)) WITH CHECK (app.community_post_editable(post_id));
--> statement-breakpoint
ALTER TABLE public.community_post_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_post_links_select ON public.community_post_links FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_post_links_write ON public.community_post_links FOR ALL TO authenticated
  USING (app.community_post_editable(post_id)) WITH CHECK (app.community_post_editable(post_id));
--> statement-breakpoint
ALTER TABLE public.community_post_tags ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_post_tags_select ON public.community_post_tags FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_post_tags_write ON public.community_post_tags FOR ALL TO authenticated
  USING (app.community_post_editable(post_id)) WITH CHECK (app.community_post_editable(post_id));
--> statement-breakpoint
ALTER TABLE public.community_poll_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_poll_settings_select ON public.community_poll_settings FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_poll_settings_write ON public.community_poll_settings FOR ALL TO authenticated
  USING (app.community_post_editable(post_id)) WITH CHECK (app.community_post_editable(post_id));
--> statement-breakpoint
-- Tags and feed settings: read with Community or Courses; changed by account admins or community moderators.
ALTER TABLE public.community_tags ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_tags_select ON public.community_tags FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY community_tags_write ON public.community_tags FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_feed_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_feed_settings_select ON public.community_feed_settings FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY community_feed_settings_write ON public.community_feed_settings FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
-- Reports: members file them through the portal; the team reads them and resolves or dismisses them.
ALTER TABLE public.community_reports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_reports_select ON public.community_reports FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_reports_update ON public.community_reports FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
REVOKE INSERT, DELETE, TRUNCATE ON public.community_reports FROM authenticated;
--> statement-breakpoint
REVOKE UPDATE ON public.community_reports FROM authenticated;
--> statement-breakpoint
GRANT UPDATE (status, resolved_by_user_id, resolved_at) ON public.community_reports TO authenticated;
--> statement-breakpoint
-- Hiding from everyone: read with Community; changed by account admins or community moderators.
ALTER TABLE public.community_moderation_hides ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_moderation_hides_select ON public.community_moderation_hides FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_moderation_hides_write ON public.community_moderation_hides FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'))
    AND hidden_by_user_id = auth.uid() AND hidden_by_contact_id IS NULL);
--> statement-breakpoint
-- Members' own reactions, poll answers and view counts: written only by the portal's functions; the team reads them.
ALTER TABLE public.community_reactions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_reactions_select ON public.community_reactions FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_poll_choices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_poll_choices_select ON public.community_poll_choices FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_post_stats ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_post_stats_select ON public.community_post_stats FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_pending_post_extras ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_pending_post_extras_select ON public.community_pending_post_extras FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
-- Saved and hidden posts are the member's own: no policy, so the team can't read them (only the member's functions).
ALTER TABLE public.community_saved_posts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.community_hidden_posts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.community_reactions, public.community_poll_choices, public.community_post_stats,
  public.community_pending_post_extras, public.community_saved_posts, public.community_hidden_posts FROM authenticated;
--> statement-breakpoint
REVOKE ALL ON public.community_post_media, public.community_post_links, public.community_tags, public.community_post_tags,
  public.community_reactions, public.community_reports, public.community_hidden_posts, public.community_saved_posts,
  public.community_moderation_hides, public.community_post_stats, public.community_poll_settings, public.community_poll_choices,
  public.community_pending_post_extras, public.community_feed_settings FROM anon;
--> statement-breakpoint

-- ── Audit (members' own reactions, saves, hides, votes and views are like likes: not audited) and updated_at ─────
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_tags FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_post_tags FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_post_media FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_reports FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_moderation_hides FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_feed_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_tags FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_reports FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_reactions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_post_stats FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_feed_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- ── Files on posts: a private bucket (CLAUDE.md) ─────────────────────────────────────────────────────────────────
-- The server stores members' files (no Supabase session) after the signed student session, under
-- <account>/<contact>/<id>.<ext>, and hands out 10-minute signed links only after the reader's own check. The team
-- reads a file listed on a post of an account they have Community in, with their own session.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping community-files bucket';
    RETURN;
  END IF;

  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('community-files', 'community-files', false, 26214400, ARRAY[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/webp', 'audio/webm', 'audio/ogg', 'audio/mp4'])
  ON CONFLICT (id) DO NOTHING;

  CREATE POLICY community_files_objects_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'community-files' AND EXISTS (
      SELECT 1 FROM public.community_post_media m WHERE m.url = objects.name AND m.kind <> 'image' AND app.has_module(m.sub_account_id, 'community')));
END;
$$;
