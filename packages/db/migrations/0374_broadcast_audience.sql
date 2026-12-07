-- Broadcast audiences beyond tags (docs/CONVERSATIONS.md "Broadcasts"): a saved smart list, or the people who didn't
-- open / click an earlier email broadcast. The app works out those contacts as the signed-in person (RLS) and passes
-- their ids; the same checks as before still apply (this account's contacts only, an email that isn't unsubscribed,
-- or a phone number), and the tag filters narrow it further.
CREATE OR REPLACE FUNCTION app.start_broadcast(p_broadcast_id uuid, p_origin text, p_scheduled_at timestamptz, p_contact_ids uuid[])
RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  b record;
  v_tags text[];
  v_exclude text[];
  v_count int;
BEGIN
  SELECT * INTO b FROM public.broadcasts WHERE id = p_broadcast_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can_manage_sub_account(b.sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF b.status NOT IN ('draft', 'scheduled') THEN RAISE EXCEPTION 'already sent' USING ERRCODE = '22023'; END IF;
  IF b.channel = 'email' AND (length(trim(b.subject)) = 0 OR length(trim(b.body)) = 0) THEN RAISE EXCEPTION 'subject and body required' USING ERRCODE = '22023'; END IF;
  IF b.channel = 'whatsapp' AND coalesce(b.template ->> 'name', '') = '' THEN RAISE EXCEPTION 'template required' USING ERRCODE = '22023'; END IF;
  IF p_contact_ids IS NOT NULL AND cardinality(p_contact_ids) > 200000 THEN RAISE EXCEPTION 'too many contacts' USING ERRCODE = '22023'; END IF;
  v_tags := ARRAY(SELECT lower(jsonb_array_elements_text(coalesce(b.audience -> 'tags', '[]'::jsonb))));
  v_exclude := ARRAY(SELECT lower(jsonb_array_elements_text(coalesce(b.audience -> 'excludeTags', '[]'::jsonb))));
  DELETE FROM public.broadcast_recipients WHERE broadcast_id = b.id;
  INSERT INTO public.broadcast_recipients (agency_id, sub_account_id, broadcast_id, contact_id, email)
  SELECT b.agency_id, b.sub_account_id, b.id, c.id, CASE WHEN b.channel = 'email' THEN lower(c.email) ELSE c.phone END
  FROM public.contacts c
  WHERE c.sub_account_id = b.sub_account_id
    AND (p_contact_ids IS NULL OR c.id = ANY (p_contact_ids))
    AND CASE WHEN b.channel = 'email' THEN c.email IS NOT NULL AND c.unsubscribed_at IS NULL
             ELSE length(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')) >= 8 END
    AND (cardinality(v_tags) = 0 OR EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = ANY (v_tags)))
    AND NOT EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = ANY (v_exclude))
  ON CONFLICT (broadcast_id, contact_id) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  UPDATE public.broadcasts SET
    status = CASE WHEN p_scheduled_at IS NOT NULL AND p_scheduled_at > now() THEN 'scheduled' ELSE 'sending' END,
    scheduled_at = p_scheduled_at, origin = left(p_origin, 200), recipients = v_count, sent_count = 0, failed_count = 0,
    started_at = CASE WHEN p_scheduled_at IS NOT NULL AND p_scheduled_at > now() THEN NULL ELSE now() END
  WHERE id = b.id;
  RETURN v_count;
END; $$;
--> statement-breakpoint
-- The three-argument version (tags only) keeps working.
CREATE OR REPLACE FUNCTION app.start_broadcast(p_broadcast_id uuid, p_origin text, p_scheduled_at timestamptz)
RETURNS int
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT app.start_broadcast(p_broadcast_id, p_origin, p_scheduled_at, NULL::uuid[]);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.start_broadcast(uuid, text, timestamptz, uuid[]) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.start_broadcast(uuid, text, timestamptz, uuid[]) TO authenticated;
