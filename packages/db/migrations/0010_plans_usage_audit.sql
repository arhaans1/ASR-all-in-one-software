-- Plans and usage.
--
-- 1. Owners may rename and rebrand their agency, but only a super admin may change its plan:
--    Supabase's Data API would otherwise let an owner UPDATE agencies.plan directly.
REVOKE UPDATE ON public.agencies FROM authenticated;
--> statement-breakpoint
GRANT UPDATE (name, branding, updated_at) ON public.agencies TO authenticated;
--> statement-breakpoint

CREATE FUNCTION app.set_agency_plan(p_agency_id uuid, p_plan text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'only platform admins can change plans' USING ERRCODE = '42501';
  END IF;
  IF p_plan NOT IN ('free', 'starter', 'pro', 'unlimited') THEN
    RAISE EXCEPTION 'unknown plan' USING ERRCODE = '22023';
  END IF;
  UPDATE public.agencies SET plan = p_plan WHERE id = p_agency_id;
END;
$$;
--> statement-breakpoint

-- 2. Usage events: readable by the agency team (and a client admin for their account),
--    written only through app.record_usage().
ALTER TABLE public.usage_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.usage_events FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY usage_events_select ON public.usage_events FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) OR (sub_account_id IS NOT NULL AND app.is_sub_account_admin(sub_account_id)));
--> statement-breakpoint

CREATE FUNCTION app.record_usage(p_agency_id uuid, p_sub_account_id uuid, p_meter text, p_quantity integer, p_metadata jsonb DEFAULT '{}')
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (app.is_agency_member(p_agency_id) OR (p_sub_account_id IS NOT NULL AND app.can_access_sub_account(p_sub_account_id))) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
  VALUES (p_agency_id, p_sub_account_id, p_meter, p_quantity, coalesce(p_metadata, '{}'));
END;
$$;
--> statement-breakpoint

-- 3. Live counts for plan limits, agency-wide (RLS would hide other client accounts from a
--    client admin, so this runs as definer after an access check).
CREATE FUNCTION app.agency_usage(p_agency_id uuid, p_since timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE result jsonb;
BEGIN
  IF NOT (app.is_agency_member(p_agency_id) OR app.has_sub_account_in_agency(p_agency_id)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'plan', (SELECT plan FROM public.agencies WHERE id = p_agency_id),
    'sub_accounts', (SELECT count(*) FROM public.sub_accounts WHERE agency_id = p_agency_id),
    'contacts', (SELECT count(*) FROM public.contacts WHERE agency_id = p_agency_id),
    'seats', (SELECT count(*) FROM (
                SELECT user_id FROM public.agency_members WHERE agency_id = p_agency_id
                UNION SELECT user_id FROM public.sub_account_members WHERE agency_id = p_agency_id) u),
    'pending_invites', (SELECT count(*) FROM public.invitations
                        WHERE agency_id = p_agency_id AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()),
    'metered', coalesce((SELECT jsonb_object_agg(meter, total) FROM (
                SELECT meter, sum(quantity) AS total FROM public.usage_events
                WHERE agency_id = p_agency_id AND occurred_at >= p_since GROUP BY meter) m), '{}'::jsonb)
  ) INTO result;
  RETURN result;
END;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.set_agency_plan(uuid, text), app.record_usage(uuid, uuid, text, integer, jsonb),
  app.agency_usage(uuid, timestamptz) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_agency_plan(uuid, text), app.record_usage(uuid, uuid, text, integer, jsonb),
  app.agency_usage(uuid, timestamptz) TO authenticated;
--> statement-breakpoint

-- 4. Faster activity feeds for one record.
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON public.audit_log (entity_id, created_at DESC);
