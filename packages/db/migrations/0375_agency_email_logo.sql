-- Marketing mail is sent as app_service, which has no grant on agencies. The footer needs the
-- agency logo and nothing else: an https URL (email clients will not load http or relative images).
CREATE FUNCTION app.agency_email_logo(p_agency_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN btrim(a.branding ->> 'logoUrl') ~* '^https://' THEN btrim(a.branding ->> 'logoUrl')
    ELSE NULL
  END
  FROM public.agencies a
  WHERE a.id = p_agency_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.agency_email_logo(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.agency_email_logo(uuid) TO app_service;
