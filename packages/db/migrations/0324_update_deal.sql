-- Automation step "Update deal" (GHL's "Update opportunity"): changes the contact's latest deal in a pipeline (any
-- pipeline when null; only open deals when p_open_only): its name, its value (set, or add to it; never below 0) and its
-- owner ('keep', 'contact' = the contact's owner, 'user' = p_user if they're an active member of the account).
-- Returns 'none' (no such deal), 'bad_user' (the owner isn't on the team), 'unchanged' or 'updated'.
CREATE FUNCTION app.workflow_update_opportunity(p_id uuid, p_pipeline_id uuid, p_open_only boolean, p_title text,
  p_value numeric, p_add boolean, p_owner text, p_user uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_opp record;
  v_title text;
  v_value numeric;
  v_owner uuid;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  SELECT o.id, o.title, o.value, o.owner_user_id INTO v_opp FROM public.opportunities o
  WHERE o.contact_id = e.contact_id AND o.sub_account_id = e.sub_account_id
    AND (p_pipeline_id IS NULL OR o.pipeline_id = p_pipeline_id)
    AND (NOT coalesce(p_open_only, true) OR o.status = 'open')
  ORDER BY o.created_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN 'none'; END IF;

  v_title := coalesce(nullif(left(btrim(coalesce(p_title, '')), 200), ''), v_opp.title);
  v_value := CASE WHEN p_value IS NULL THEN v_opp.value WHEN p_add THEN v_opp.value + p_value ELSE p_value END;
  v_value := least(greatest(round(v_value, 2), 0), 999999999999.99);
  v_owner := v_opp.owner_user_id;
  IF p_owner = 'contact' THEN
    SELECT c.owner_user_id INTO v_owner FROM public.contacts c WHERE c.id = e.contact_id AND c.sub_account_id = e.sub_account_id;
  ELSIF p_owner = 'user' THEN
    IF NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p_user AND m.agency_id = e.agency_id AND m.status = 'active'
                   AND (m.sub_account_id = e.sub_account_id OR m.sub_account_id IS NULL)) THEN
      RETURN 'bad_user';
    END IF;
    v_owner := p_user;
  END IF;

  IF v_title = v_opp.title AND v_value = v_opp.value AND v_owner IS NOT DISTINCT FROM v_opp.owner_user_id THEN RETURN 'unchanged'; END IF;
  UPDATE public.opportunities SET title = v_title, value = v_value, owner_user_id = v_owner WHERE id = v_opp.id;
  RETURN 'updated';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_update_opportunity(uuid, uuid, boolean, text, numeric, boolean, text, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_update_opportunity(uuid, uuid, boolean, text, numeric, boolean, text, uuid) TO app_service;
