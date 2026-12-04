-- The platform owner's view of one agency's client accounts (GHL-style support): names, kind and
-- creation date only, plus whether the owner has a visit open that covers each one. Opening an
-- account still goes through app.owner_open (a logged 4-hour owner_visit grant).
CREATE FUNCTION app.platform_agency_sub_accounts(p_agency_id uuid)
RETURNS TABLE (id uuid, name text, kind text, created_at timestamptz, visiting boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT s.id, s.name, s.kind, s.created_at, app.platform_access(s.agency_id, s.id)
  FROM public.sub_accounts s WHERE s.agency_id = p_agency_id ORDER BY s.name;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_agency_sub_accounts(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_agency_sub_accounts(uuid) TO authenticated;
