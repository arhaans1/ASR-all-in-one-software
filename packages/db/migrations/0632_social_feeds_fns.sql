-- RSS feeds in the social planner (docs/SOCIAL.md "RSS feeds"; GoHighLevel's RSS posting). People with social.create
-- add a feed and pick the accounts and what happens to new items (a draft, sent for approval, or scheduled; scheduling
-- needs social.publish). The jobs tick reads due feeds (app.social_feeds_due) and records what it found
-- (app.social_feed_record), which turns new items into posts. Both are app_service only.

CREATE TRIGGER audit AFTER INSERT OR UPDATE OF name, url, account_ids, action, post_at, template, active OR DELETE ON public.social_feeds FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.social_feeds FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.social_feed_items FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

ALTER TABLE public.social_feeds ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.social_feed_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.social_feeds FROM anon;
--> statement-breakpoint
REVOKE ALL ON public.social_feed_items FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.social_feeds FROM authenticated;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.social_feed_items FROM authenticated;
--> statement-breakpoint
-- Whole-row insert (the guard sets created_by, the check times, the error and the count).
GRANT INSERT ON public.social_feeds TO authenticated;
--> statement-breakpoint
GRANT UPDATE (name, url, account_ids, action, post_at, template, active, next_check_at) ON public.social_feeds TO authenticated;
--> statement-breakpoint
GRANT DELETE ON public.social_feeds TO authenticated;
--> statement-breakpoint
CREATE POLICY social_feeds_select ON public.social_feeds FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'social'));
--> statement-breakpoint
CREATE POLICY social_feeds_insert ON public.social_feeds FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'social.create') AND (action <> 'schedule' OR app.can(sub_account_id, 'social.publish')));
--> statement-breakpoint
CREATE POLICY social_feeds_update ON public.social_feeds FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'social.create'))
  WITH CHECK (app.can(sub_account_id, 'social.create') AND (action <> 'schedule' OR app.can(sub_account_id, 'social.publish')));
--> statement-breakpoint
CREATE POLICY social_feeds_delete ON public.social_feeds FOR DELETE TO authenticated USING (app.can(sub_account_id, 'social.create'));
--> statement-breakpoint
CREATE POLICY social_feed_items_select ON public.social_feed_items FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'social'));
--> statement-breakpoint

-- People's changes: the accounts must be this account's own; posts that go out without a person (sent for approval or
-- scheduled) can't go to Instagram, which needs a picture. A new feed, or a new link, starts by only remembering the
-- items already in it.
CREATE FUNCTION app.social_feed_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  NEW.account_ids := ARRAY(SELECT DISTINCT x FROM unnest(NEW.account_ids) x);
  IF EXISTS (SELECT 1 FROM unnest(NEW.account_ids) x WHERE NOT EXISTS (
       SELECT 1 FROM public.social_accounts a WHERE a.id = x AND a.sub_account_id = NEW.sub_account_id)) THEN
    RAISE EXCEPTION 'That account isn''t connected here.' USING ERRCODE = '23514';
  END IF;
  IF NEW.action <> 'draft' THEN
    IF cardinality(NEW.account_ids) = 0 THEN
      RAISE EXCEPTION 'Pick the accounts to post to.' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.social_accounts a WHERE a.id = ANY (NEW.account_ids) AND a.platform = 'instagram') THEN
      RAISE EXCEPTION 'Instagram posts need a picture, so a feed can only make drafts for Instagram.' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := auth.uid(); NEW.next_check_at := now(); NEW.checked_at := NULL; NEW.last_error := NULL; NEW.posts_made := 0;
  ELSE
    IF NEW.url IS DISTINCT FROM OLD.url THEN
      NEW.checked_at := NULL; NEW.last_error := NULL; NEW.next_check_at := now();
    END IF;
    -- "Check now" (next_check_at) can only bring the check forward, to now at the earliest.
    IF NEW.next_check_at > OLD.next_check_at THEN NEW.next_check_at := OLD.next_check_at; END IF;
    IF NEW.next_check_at < now() THEN NEW.next_check_at := least(OLD.next_check_at, now()); END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_feed_guard() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER social_feed_guard BEFORE INSERT OR UPDATE ON public.social_feeds FOR EACH ROW EXECUTE FUNCTION app.social_feed_guard();
--> statement-breakpoint

-- Feeds to read now (active, the account active and the social planner on); each is next due in an hour.
CREATE FUNCTION app.social_feeds_due(p_limit int) RETURNS TABLE (id uuid, url text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT f.id FROM public.social_feeds f
    JOIN public.sub_accounts s ON s.id = f.sub_account_id AND s.status = 'active'
    WHERE f.active AND f.next_check_at <= now() AND app.feature_state(f.sub_account_id, 'social') = 'enabled'
    ORDER BY f.next_check_at
    LIMIT greatest(1, least(coalesce(p_limit, 10), 50))
    FOR UPDATE OF f SKIP LOCKED)
  UPDATE public.social_feeds f SET next_check_at = now() + interval '1 hour' FROM due WHERE f.id = due.id
  RETURNING f.id, f.url;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_feeds_due(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.social_feeds_due(int) TO app_service;
--> statement-breakpoint

-- What one read found: p_items is [{guid, title, link, summary, published_at}], or p_error says why it couldn't be
-- read. The first read only remembers the items. Later, at most 5 new items (the newest) become posts, oldest first;
-- the rest are skipped. Returns how many posts were made.
CREATE FUNCTION app.social_feed_record(p_feed_id uuid, p_items jsonb, p_error text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  f public.social_feeds;
  v_tz text;
  v_needs boolean;
  v_accounts uuid[];
  v_made int := 0;
  v_post uuid;
  v_body text;
  v_at timestamptz;
  v_last timestamptz;
  v_status text;
  v_note text;
  it record;
BEGIN
  SELECT * INTO f FROM public.social_feeds WHERE social_feeds.id = p_feed_id FOR UPDATE;
  IF NOT FOUND OR NOT f.active THEN RETURN 0; END IF;
  IF p_error IS NOT NULL THEN
    UPDATE public.social_feeds SET last_error = left(p_error, 500) WHERE social_feeds.id = f.id;
    RETURN 0;
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RETURN 0; END IF;

  IF f.checked_at IS NULL THEN
    INSERT INTO public.social_feed_items (agency_id, sub_account_id, feed_id, guid, title, link, published_at, status)
    SELECT f.agency_id, f.sub_account_id, f.id, left(e->>'guid', 500), left(coalesce(e->>'title', ''), 500),
      CASE WHEN e->>'link' ~ '^https?://' AND length(e->>'link') <= 2000 THEN e->>'link' END,
      CASE WHEN e->>'published_at' ~ '^\d{4}-\d{2}-\d{2}T' THEN (e->>'published_at')::timestamptz END, 'seen'
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS x(e, n)
    WHERE coalesce(e->>'guid', '') <> '' AND n <= 100
    ON CONFLICT (feed_id, guid) DO NOTHING;
    UPDATE public.social_feeds SET checked_at = now(), last_error = NULL WHERE social_feeds.id = f.id;
    RETURN 0;
  END IF;

  SELECT s.timezone INTO v_tz FROM public.sub_accounts s WHERE s.id = f.sub_account_id;
  v_tz := coalesce(v_tz, 'Asia/Kolkata');
  SELECT coalesce(bool_or(st.require_approval), false) INTO v_needs FROM public.social_settings st WHERE st.sub_account_id = f.sub_account_id;
  v_accounts := ARRAY(SELECT a.id FROM public.social_accounts a WHERE a.id = ANY (f.account_ids) AND a.sub_account_id = f.sub_account_id
    AND (f.action = 'draft' OR a.platform = 'facebook'));

  FOR it IN
    WITH items AS (
      SELECT left(e->>'guid', 500) AS guid, left(coalesce(e->>'title', ''), 500) AS title,
        CASE WHEN e->>'link' ~ '^https?://' AND length(e->>'link') <= 2000 THEN e->>'link' END AS link,
        left(coalesce(e->>'summary', ''), 1000) AS summary,
        CASE WHEN e->>'published_at' ~ '^\d{4}-\d{2}-\d{2}T' THEN (e->>'published_at')::timestamptz END AS published_at, n
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS x(e, n)
      WHERE coalesce(e->>'guid', '') <> '' AND n <= 100),
    fresh AS (
      SELECT DISTINCT ON (i.guid) i.* FROM items i
      WHERE NOT EXISTS (SELECT 1 FROM public.social_feed_items s WHERE s.feed_id = f.id AND s.guid = i.guid)
      ORDER BY i.guid, i.n),
    ranked AS (
      SELECT fr.*, row_number() OVER (ORDER BY fr.published_at DESC NULLS LAST, fr.n) AS newest FROM fresh fr)
    SELECT * FROM ranked ORDER BY published_at NULLS FIRST, n DESC
  LOOP
    v_post := NULL; v_note := NULL; v_at := NULL;
    IF it.newest > 5 THEN
      v_note := 'More than 5 new items at once: only the newest 5 became posts.';
    ELSIF f.action <> 'draft' AND cardinality(v_accounts) = 0 THEN
      v_note := 'None of the feed''s accounts is connected any more.';
    ELSE
      v_body := f.template;
      v_body := regexp_replace(v_body, '\{\{\s*title\s*\}\}', replace(it.title, '\', '\\'), 'g');
      v_body := regexp_replace(v_body, '\{\{\s*link\s*\}\}', replace(coalesce(it.link, ''), '\', '\\'), 'g');
      v_body := regexp_replace(v_body, '\{\{\s*summary\s*\}\}', replace(it.summary, '\', '\\'), 'g');
      v_body := left(btrim(v_body, E' \n\r\t'), 5000);
      IF v_body = '' THEN
        v_note := 'The item had no title or link to post.';
      ELSE
        IF f.action <> 'draft' AND f.post_at IS NOT NULL THEN
          -- One a day at the feed's time: the next free day after the latest post this feed already has waiting.
          SELECT max(p.scheduled_at) INTO v_last FROM public.social_feed_items s JOIN public.social_posts p ON p.id = s.post_id
            WHERE s.feed_id = f.id AND p.status IN ('pending_approval', 'scheduled');
          v_at := ((now() AT TIME ZONE v_tz)::date + f.post_at::time) AT TIME ZONE v_tz;
          IF v_at <= now() THEN v_at := v_at + interval '1 day'; END IF;
          IF v_last IS NOT NULL AND v_at <= v_last THEN
            v_at := (((v_last AT TIME ZONE v_tz)::date + 1) + f.post_at::time) AT TIME ZONE v_tz;
          END IF;
          IF v_at > now() + interval '14 days' THEN
            v_note := 'Two weeks of this feed''s posts are already waiting.';
          END IF;
        END IF;
        IF v_note IS NULL THEN
          v_status := CASE WHEN f.action = 'draft' THEN 'draft' WHEN f.action = 'approval' OR v_needs THEN 'pending_approval' ELSE 'scheduled' END;
          IF v_status = 'scheduled' AND v_at IS NULL THEN v_at := now(); END IF;
          INSERT INTO public.social_posts (agency_id, sub_account_id, status, body, created_by, scheduled_at)
            VALUES (f.agency_id, f.sub_account_id, 'draft', v_body, f.created_by, v_at) RETURNING social_posts.id INTO v_post;
          INSERT INTO public.social_post_targets (agency_id, sub_account_id, post_id, account_id)
            SELECT f.agency_id, f.sub_account_id, v_post, x FROM unnest(v_accounts) x;
          IF v_status = 'pending_approval' THEN
            UPDATE public.social_posts SET status = 'pending_approval', approval_status = 'pending', approval_requested_at = now() WHERE social_posts.id = v_post;
          ELSIF v_status = 'scheduled' THEN
            UPDATE public.social_posts SET status = 'scheduled' WHERE social_posts.id = v_post;
          END IF;
          v_made := v_made + 1;
        END IF;
      END IF;
    END IF;
    INSERT INTO public.social_feed_items (agency_id, sub_account_id, feed_id, guid, title, link, published_at, status, post_id, note)
      VALUES (f.agency_id, f.sub_account_id, f.id, it.guid, it.title, it.link, it.published_at, CASE WHEN v_post IS NULL THEN 'skipped' ELSE 'posted' END, v_post, v_note)
      ON CONFLICT (feed_id, guid) DO NOTHING;
  END LOOP;

  UPDATE public.social_feeds SET checked_at = now(), last_error = NULL, posts_made = posts_made + v_made WHERE social_feeds.id = f.id;
  RETURN v_made;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_feed_record(uuid, jsonb, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.social_feed_record(uuid, jsonb, text) TO app_service;
