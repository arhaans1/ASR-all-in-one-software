-- Community polls (docs/COMMUNITY.md "Polls"). The team puts 2 to 6 answers on its own post when posting (they can't be
-- changed afterwards) and can close the poll; members vote, or change their vote while it's open, only through the
-- portal's server functions below. The team reads the votes (community module); nobody writes them directly.
ALTER TABLE public.community_poll_votes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_poll_votes_select ON public.community_poll_votes FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
REVOKE ALL ON public.community_poll_votes FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.community_poll_votes FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.community_poll_votes FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_poll_votes FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
GRANT UPDATE (poll_closed_at) ON public.community_posts TO authenticated;
--> statement-breakpoint

-- Answers are trimmed, 1 to 80 characters, all different; only a team post has a poll, and its answers stay as posted.
CREATE FUNCTION app.community_poll_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v text[];
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.poll_options IS DISTINCT FROM OLD.poll_options THEN
    RAISE EXCEPTION 'a poll''s answers can''t be changed' USING ERRCODE = '55000';
  END IF;
  IF NEW.poll_options IS NULL THEN RETURN NEW; END IF;
  IF NEW.author_user_id IS NULL THEN RAISE EXCEPTION 'only team posts have polls' USING ERRCODE = '22023'; END IF;
  SELECT array_agg(btrim(o) ORDER BY n) INTO v FROM unnest(NEW.poll_options) WITH ORDINALITY AS x(o, n);
  IF EXISTS (SELECT 1 FROM unnest(v) o WHERE o IS NULL OR char_length(o) NOT BETWEEN 1 AND 80)
     OR (SELECT count(DISTINCT lower(o)) FROM unnest(v) o) <> cardinality(v) THEN
    RAISE EXCEPTION 'check the poll answers' USING ERRCODE = '22023';
  END IF;
  NEW.poll_options := v;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_poll_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER poll_check BEFORE INSERT OR UPDATE OF poll_options ON public.community_posts FOR EACH ROW EXECUTE FUNCTION app.community_poll_check();
--> statement-breakpoint

-- A member's vote (p_choice: 0 = the first answer; null takes the vote back). Null when they can't see the post or it
-- has no poll; 55000 once it's closed.
CREATE FUNCTION app.community_poll_vote(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid, p_choice int) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM public.community_posts WHERE id = p_post_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR p.poll_options IS NULL OR NOT app.community_is_member(p_sub_account_id, p_contact_id, p.community_id) THEN RETURN NULL; END IF;
  IF p.poll_closed_at IS NOT NULL THEN RAISE EXCEPTION 'this poll is closed' USING ERRCODE = '55000'; END IF;
  IF p_choice IS NULL THEN
    DELETE FROM public.community_poll_votes WHERE post_id = p.id AND contact_id = p_contact_id;
    RETURN true;
  END IF;
  IF p_choice < 0 OR p_choice >= cardinality(p.poll_options) THEN RAISE EXCEPTION 'pick one of the answers' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.community_poll_votes (agency_id, sub_account_id, post_id, contact_id, choice)
  VALUES (p.agency_id, p.sub_account_id, p.id, p_contact_id, p_choice)
  ON CONFLICT (post_id, contact_id) DO UPDATE SET choice = EXCLUDED.choice;
  RETURN true;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_poll_vote(uuid, uuid, uuid, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_poll_vote(uuid, uuid, uuid, int) TO app_service;
--> statement-breakpoint

-- The polls on the given posts that the member can see: answers, votes per answer, their own vote and whether it's closed.
CREATE FUNCTION app.community_polls(p_sub_account_id uuid, p_contact_id uuid, p_post_ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'post_id', p.id,
    'options', to_jsonb(p.poll_options),
    'counts', (SELECT jsonb_agg((SELECT count(*) FROM public.community_poll_votes v WHERE v.post_id = p.id AND v.choice = i - 1) ORDER BY i)
               FROM generate_series(1, cardinality(p.poll_options)) i),
    'total', (SELECT count(*) FROM public.community_poll_votes v WHERE v.post_id = p.id),
    'mine', (SELECT v.choice FROM public.community_poll_votes v WHERE v.post_id = p.id AND v.contact_id = p_contact_id),
    'closed', p.poll_closed_at IS NOT NULL
  )), '[]'::jsonb)
  FROM public.community_posts p
  WHERE p.sub_account_id = p_sub_account_id AND p.id = ANY (p_post_ids[1:100]) AND p.poll_options IS NOT NULL
    AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_polls(uuid, uuid, uuid[]) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_polls(uuid, uuid, uuid[]) TO app_service;
