-- Archived client accounts (deleted_at set, purged after 30 days) no longer count toward the agency plan's
-- client-account limit when onboarding, matching app.agency_usage (0273). Before, archiving your only account
-- on the Free plan still blocked creating a new one (by hand or after a checkout) until the purge.
CREATE OR REPLACE FUNCTION app.onboard_client_internal(p_agency_id uuid, p_name text, p_timezone text, p_kind text, p_plan_id uuid, p_snapshot_id uuid,
  p_owner_email text, p_owner_name text, p_source text, p_source_ref text, p_token_hash text, p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE prev record; v_email text := nullif(lower(trim(coalesce(p_owner_email, ''))), ''); v_snap uuid; v_sub uuid; v_pipeline uuid; v_inv uuid; v_onb uuid; v_limit int;
  v_checkout boolean := p_source = 'checkout';
BEGIN
  SELECT * INTO prev FROM public.client_onboardings WHERE agency_id = p_agency_id AND source = p_source AND source_ref = p_source_ref;
  IF FOUND THEN RETURN jsonb_build_object('status', prev.status, 'onboarding_id', prev.id, 'sub_account_id', prev.sub_account_id, 'invitation_id', prev.invitation_id, 'existing', true); END IF;
  IF p_kind NOT IN ('client', 'internal') OR length(trim(coalesce(p_name, ''))) < 2 OR length(p_name) > 100 THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF p_plan_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE id = p_plan_id AND agency_id = p_agency_id AND level = 'sub_account') THEN
    RAISE EXCEPTION 'pick one of your client plans' USING ERRCODE = '22023';
  END IF;
  v_snap := coalesce(p_snapshot_id, (SELECT snapshot_id FROM public.plans WHERE id = p_plan_id));
  IF v_snap IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.snapshots WHERE id = v_snap AND agency_id = p_agency_id AND deleted_at IS NULL) THEN RAISE EXCEPTION 'pick one of your snapshots' USING ERRCODE = '22023'; END IF;
  IF v_email IS NOT NULL AND v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RAISE EXCEPTION 'enter a valid owner email' USING ERRCODE = '22023'; END IF;

  -- After checkout, someone already in the agency (or already onboarded) never gets a second account.
  IF v_checkout AND v_email IS NOT NULL AND (
       EXISTS (SELECT 1 FROM auth.users u JOIN public.memberships m ON m.user_id = u.id WHERE lower(u.email) = v_email AND m.agency_id = p_agency_id)
    OR EXISTS (SELECT 1 FROM public.client_onboardings o WHERE o.agency_id = p_agency_id AND lower(o.owner_email) = v_email AND o.status = 'created')) THEN
    INSERT INTO public.client_onboardings (agency_id, source, source_ref, owner_email, owner_name, plan_id, snapshot_id, status, note, created_by)
    VALUES (p_agency_id, p_source, p_source_ref, v_email, p_owner_name, p_plan_id, v_snap, 'duplicate', 'This email already has an account in your agency, so no new account was created.', p_actor)
    RETURNING id INTO v_onb;
    RETURN jsonb_build_object('status', 'duplicate', 'onboarding_id', v_onb);
  END IF;

  v_limit := app.agency_sub_account_limit(p_agency_id);
  IF v_limit IS NOT NULL AND (SELECT count(*) FROM public.sub_accounts WHERE agency_id = p_agency_id AND deleted_at IS NULL) >= v_limit THEN
    IF NOT v_checkout THEN RAISE EXCEPTION 'your agency plan allows % client accounts', v_limit USING ERRCODE = '22023'; END IF;
    INSERT INTO public.client_onboardings (agency_id, source, source_ref, owner_email, owner_name, plan_id, snapshot_id, status, note, created_by)
    VALUES (p_agency_id, p_source, p_source_ref, v_email, p_owner_name, p_plan_id, v_snap, 'failed', format('Your agency plan allows %s client accounts. Upgrade, then create this account by hand.', v_limit), p_actor)
    RETURNING id INTO v_onb;
    RETURN jsonb_build_object('status', 'failed', 'onboarding_id', v_onb);
  END IF;

  INSERT INTO public.sub_accounts (agency_id, name, timezone, kind, plan_id)
  VALUES (p_agency_id, trim(p_name), coalesce(nullif(trim(coalesce(p_timezone, '')), ''), 'Asia/Kolkata'), p_kind, p_plan_id)
  RETURNING id INTO v_sub;
  IF v_snap IS NOT NULL THEN PERFORM app.apply_snapshot_internal(v_snap, v_sub, p_actor); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pipelines WHERE sub_account_id = v_sub) THEN
    INSERT INTO public.pipelines (agency_id, sub_account_id, name) VALUES (p_agency_id, v_sub, 'Sales pipeline') RETURNING id INTO v_pipeline;
    INSERT INTO public.pipeline_stages (agency_id, sub_account_id, pipeline_id, name, position)
    SELECT p_agency_id, v_sub, v_pipeline, s.name, s.pos - 1
    FROM unnest(ARRAY['New lead', 'Contacted', 'Qualified', 'Proposal sent', 'Negotiation']) WITH ORDINALITY s(name, pos);
  END IF;
  IF v_email IS NOT NULL AND p_token_hash IS NOT NULL THEN
    INSERT INTO public.invitations (agency_id, sub_account_id, email, sub_account_role, membership_role, token_hash, invited_by, expires_at)
    VALUES (p_agency_id, v_sub, v_email, 'admin', 'sub_owner', p_token_hash, p_actor, now() + interval '7 days')
    RETURNING id INTO v_inv;
  END IF;
  INSERT INTO public.client_onboardings (agency_id, sub_account_id, source, source_ref, owner_email, owner_name, plan_id, snapshot_id, status, invitation_id, created_by)
  VALUES (p_agency_id, v_sub, p_source, p_source_ref, v_email, nullif(trim(coalesce(p_owner_name, '')), ''), p_plan_id, v_snap, 'created', v_inv, p_actor)
  RETURNING id INTO v_onb;
  RETURN jsonb_build_object('status', 'created', 'onboarding_id', v_onb, 'sub_account_id', v_sub, 'invitation_id', v_inv);
END; $$;
