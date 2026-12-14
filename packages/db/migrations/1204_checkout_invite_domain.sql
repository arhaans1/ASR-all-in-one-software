-- Invites sent after a checkout (a product that sells a client plan) link to the agency's own app domain once it's live
-- (docs/ARCHITECTURE.md "White-label app domain"), like every other invite, instead of the platform's address: both
-- functions also return the agency's live app domain (null otherwise).
DROP FUNCTION app.onboarding_issue_invite(uuid, text);
--> statement-breakpoint
CREATE FUNCTION app.onboarding_issue_invite(p_order_id uuid, p_token_hash text)
RETURNS TABLE (email text, owner_name text, account_name text, agency_name text, app_domain text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; v_inv uuid;
BEGIN
  SELECT * INTO o FROM public.client_onboardings c
  WHERE c.source = 'checkout' AND c.source_ref = p_order_id::text AND c.status = 'created' AND c.invitation_id IS NULL
    AND c.sub_account_id IS NOT NULL AND c.owner_email IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.invitations (agency_id, sub_account_id, email, sub_account_role, membership_role, token_hash, expires_at)
  VALUES (o.agency_id, o.sub_account_id, o.owner_email, 'admin', 'sub_owner', p_token_hash, now() + interval '7 days')
  RETURNING id INTO v_inv;
  UPDATE public.client_onboardings SET invitation_id = v_inv WHERE id = o.id;
  RETURN QUERY SELECT o.owner_email, o.owner_name, s.name, a.name,
    CASE WHEN a.branding ->> 'appDomainStatus' = 'active' THEN nullif(a.branding ->> 'appDomain', '') END FROM public.sub_accounts s JOIN public.agencies a ON a.id = s.agency_id WHERE s.id = o.sub_account_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.onboarding_issue_invite(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.onboarding_issue_invite(uuid, text) TO app_service;
--> statement-breakpoint
DROP FUNCTION app.subscription_onboarding_invite(uuid, text);
--> statement-breakpoint
CREATE FUNCTION app.subscription_onboarding_invite(p_subscription_id uuid, p_token_hash text)
RETURNS TABLE (email text, owner_name text, account_name text, agency_name text, app_domain text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; v_inv uuid;
BEGIN
  SELECT * INTO o FROM public.client_onboardings c
  WHERE c.source = 'checkout' AND c.source_ref = 'subscription:' || p_subscription_id::text AND c.status = 'created' AND c.invitation_id IS NULL
    AND c.sub_account_id IS NOT NULL AND c.owner_email IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.invitations (agency_id, sub_account_id, email, sub_account_role, membership_role, token_hash, expires_at)
  VALUES (o.agency_id, o.sub_account_id, o.owner_email, 'admin', 'sub_owner', p_token_hash, now() + interval '7 days')
  RETURNING id INTO v_inv;
  UPDATE public.client_onboardings SET invitation_id = v_inv WHERE id = o.id;
  RETURN QUERY SELECT o.owner_email, o.owner_name, s.name, a.name,
    CASE WHEN a.branding ->> 'appDomainStatus' = 'active' THEN nullif(a.branding ->> 'appDomain', '') END FROM public.sub_accounts s JOIN public.agencies a ON a.id = s.agency_id WHERE s.id = o.sub_account_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.subscription_onboarding_invite(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.subscription_onboarding_invite(uuid, text) TO app_service;
