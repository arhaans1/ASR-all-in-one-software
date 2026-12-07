-- Joining groups from the portal (docs/COMMUNITY.md "Joining groups"). A group without a course can be closed (the
-- default: the team adds people, or they buy it), open (any portal member joins with one click) or by request (they
-- answer up to 3 questions and wait in community_join_requests for an admin or moderator). Requests are written only
-- by the portal's server functions (app_service); the team reads them under RLS (the Community module), approves with
-- app.community_approve_join and declines with a delete under RLS. Members the team removed can't come back this way.

ALTER TABLE public.community_join_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_join_requests_select ON public.community_join_requests FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_join_requests_delete ON public.community_join_requests FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
REVOKE ALL ON public.community_join_requests FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE ON public.community_join_requests FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_join_requests FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- The portal: how a group can be joined, its questions, and where this member stands. Null for groups that can't be
-- joined this way (closed, a course's group, a draft, the main community).
CREATE FUNCTION app.student_join_info(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'mode', cm.join_mode,
    'questions', to_jsonb(cm.join_questions),
    'pending', EXISTS (SELECT 1 FROM public.community_join_requests r WHERE r.community_id = cm.id AND r.contact_id = p_contact_id),
    'removed', EXISTS (SELECT 1 FROM public.community_members m WHERE m.community_id = cm.id AND m.contact_id = p_contact_id AND m.status = 'removed'))
  FROM public.communities cm
  WHERE cm.id = p_community_id AND cm.sub_account_id = p_sub_account_id AND cm.kind = 'group' AND cm.course_id IS NULL
    AND cm.status = 'published' AND cm.join_mode <> 'closed' AND app.student_has_access(p_sub_account_id, p_contact_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_join_info(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_join_info(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint

-- A member joins (open group) or asks to join (answers in the order of the group's questions, each 1 to 1000
-- characters). Returns joined, requested, pending (already asked), member (already in), removed (the team removed
-- them) or null when the group can't be joined this way.
CREATE FUNCTION app.student_join_group(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_answers text[]) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE cm public.communities; v_status text; v_answers text[] := '{}'; i int;
BEGIN
  SELECT * INTO cm FROM public.communities WHERE id = p_community_id AND sub_account_id = p_sub_account_id
    AND kind = 'group' AND course_id IS NULL AND status = 'published' AND join_mode <> 'closed';
  IF NOT FOUND OR NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  SELECT status INTO v_status FROM public.community_members WHERE community_id = cm.id AND contact_id = p_contact_id;
  IF v_status = 'active' THEN RETURN 'member'; END IF;
  IF v_status = 'removed' THEN RETURN 'removed'; END IF;
  IF cm.join_mode = 'open' THEN
    INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
    VALUES (cm.agency_id, cm.sub_account_id, cm.id, p_contact_id, 'join')
    ON CONFLICT (community_id, contact_id) DO NOTHING;
    RETURN 'joined';
  END IF;
  IF EXISTS (SELECT 1 FROM public.community_join_requests WHERE community_id = cm.id AND contact_id = p_contact_id) THEN RETURN 'pending'; END IF;
  FOR i IN 1 .. cardinality(cm.join_questions) LOOP
    IF coalesce(cardinality(p_answers), 0) < i OR length(trim(coalesce(p_answers[i], ''))) = 0 OR length(p_answers[i]) > 1000 THEN
      RAISE EXCEPTION 'answer every question' USING ERRCODE = '22023';
    END IF;
    v_answers := v_answers || trim(p_answers[i]);
  END LOOP;
  INSERT INTO public.community_join_requests (agency_id, sub_account_id, community_id, contact_id, questions, answers)
  VALUES (cm.agency_id, cm.sub_account_id, cm.id, p_contact_id, cm.join_questions, v_answers)
  ON CONFLICT (community_id, contact_id) DO NOTHING;
  RETURN 'requested';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_join_group(uuid, uuid, uuid, text[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_join_group(uuid, uuid, uuid, text[]) TO app_service;
--> statement-breakpoint

-- A member takes back their request. True if there was one.
CREATE FUNCTION app.student_cancel_join(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH d AS (DELETE FROM public.community_join_requests WHERE sub_account_id = p_sub_account_id AND community_id = p_community_id
    AND contact_id = p_contact_id RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM d);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_cancel_join(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_cancel_join(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint

-- The team approves a request: the person becomes a member (source 'join'). Admins and moderators only. Returns the
-- contact id, or null when the request is gone.
CREATE FUNCTION app.community_approve_join(p_sub_account_id uuid, p_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.community_join_requests;
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'community')
    AND (app.can_manage_sub_account(p_sub_account_id) OR app.can(p_sub_account_id, 'community.moderate'))) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.community_join_requests WHERE id = p_id AND sub_account_id = p_sub_account_id RETURNING * INTO r;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
  VALUES (r.agency_id, r.sub_account_id, r.community_id, r.contact_id, 'join')
  ON CONFLICT (community_id, contact_id) DO UPDATE SET status = 'active', updated_at = now();
  RETURN r.contact_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_approve_join(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_approve_join(uuid, uuid) TO authenticated;
