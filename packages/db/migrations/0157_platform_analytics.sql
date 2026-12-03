-- Platform analytics for the platform owner (/admin/revenue): every agency's paid plan with ASR.
-- agency_subscriptions is readable only by each agency's owner (RLS), so the owner's report reads it
-- through this function, which refuses anyone who isn't the platform owner. This is ASR's own billing
-- with each agency, not the agency's tenant data.

CREATE OR REPLACE FUNCTION app.platform_agency_subscriptions()
RETURNS TABLE (
  agency_id uuid,
  agency_name text,
  agency_plan text,
  plan text,
  provider text,
  status text,
  current_period_end timestamptz,
  first_active_at timestamptz,
  trial_ends_at timestamptz,
  pending_plan text,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_owner() THEN
    RAISE EXCEPTION 'only the platform owner can see platform billing' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT s.agency_id, a.name, a.plan, s.plan, s.provider, s.status, s.current_period_end, s.first_active_at,
      s.trial_ends_at, s.pending_plan, s.created_at, s.updated_at
    FROM public.agency_subscriptions s JOIN public.agencies a ON a.id = s.agency_id
    ORDER BY s.created_at;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_agency_subscriptions() FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_agency_subscriptions() TO authenticated;
