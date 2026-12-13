-- Sign-in emails follow the agency's white label (docs/ARCHITECTURE.md "Branded sign-in emails").
-- White label = the agency's own app domain is active (branding.appDomain with appDomainStatus 'active'). The platform's
-- own agency (agencies.is_platform, 0940) is never white label. An agency's look and noreply@<its domain> are used only
-- when it is white label AND has a verified default sending domain; otherwise the email is fully ASR Media Pro's.

-- Mark (or unmark) the platform's own agency. Platform admins only (not support staff); at most one agency.
CREATE FUNCTION app.set_platform_agency(p_agency_id uuid, p_on boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid() AND a.role <> 'support') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.agencies WHERE id = p_agency_id) THEN
    RAISE EXCEPTION 'agency not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_on THEN
    UPDATE public.agencies SET is_platform = false, updated_at = now() WHERE is_platform AND id <> p_agency_id;
  END IF;
  UPDATE public.agencies SET is_platform = p_on, updated_at = now() WHERE id = p_agency_id AND is_platform IS DISTINCT FROM p_on;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_platform_agency(uuid, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_platform_agency(uuid, boolean) TO authenticated;
--> statement-breakpoint

-- Which agency is marked as the platform's own (platform admins and support staff; null for anyone else).
CREATE FUNCTION app.platform_agency_id()
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id FROM public.agencies a
  WHERE a.is_platform AND EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = auth.uid());
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_agency_id() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_agency_id() TO authenticated;
--> statement-breakpoint

-- Is this agency white label for emails? Its app domain is active, it isn't the platform's agency, and it isn't archived.
CREATE FUNCTION app.agency_white_label(a public.agencies)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT a.deleted_at IS NULL AND NOT a.is_platform
    AND nullif(btrim(a.branding ->> 'appDomain'), '') IS NOT NULL
    AND a.branding ->> 'appDomainStatus' = 'active';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.agency_white_label(public.agencies) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.agency_white_label(public.agencies) TO authenticated, app_service;
--> statement-breakpoint

-- The agency to brand a sign-in email with, now only a white-label one with a verified default sending domain.
-- p_agency_id: the agency whose app domain the sign-in started on; it wins. Otherwise the single white-label agency
-- among those the person works in or was invited to (none or several: no row, ASR's email). Returns its app domain
-- too: the email's links open there. Recreated because the result gains a column.
DROP FUNCTION app.auth_email_agency(uuid, text, uuid);
--> statement-breakpoint
CREATE FUNCTION app.auth_email_agency(p_user_id uuid, p_email text, p_agency_id uuid DEFAULT NULL)
RETURNS TABLE (agency_id uuid, name text, logo_url text, primary_color text, sending_domain text, logo_url_dark text, app_domain text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH candidates AS (
    SELECT p_agency_id AS id WHERE p_agency_id IS NOT NULL
    UNION
    SELECT m.agency_id FROM public.memberships m
    LEFT JOIN public.sub_accounts s ON s.id = m.sub_account_id
    WHERE p_agency_id IS NULL AND m.user_id = p_user_id AND m.status = 'active'
      AND (m.sub_account_id IS NULL OR s.deleted_at IS NULL)
    UNION
    SELECT i.agency_id FROM public.invitations i
    WHERE p_agency_id IS NULL AND nullif(trim(p_email), '') IS NOT NULL AND lower(i.email) = lower(trim(p_email))
      AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
  ),
  white_label AS (
    SELECT a.id, a.name, a.branding FROM public.agencies a JOIN candidates c ON c.id = a.id WHERE app.agency_white_label(a)
  ),
  picked AS (
    SELECT w.*,
      (SELECT d.domain FROM public.agency_sending_domains d WHERE d.agency_id = w.id AND d.is_default AND d.status = 'verified' LIMIT 1) AS sending_domain
    FROM white_label w
    WHERE (SELECT count(*) FROM white_label) = 1
  )
  SELECT p.id, p.name, p.branding ->> 'logoUrl', p.branding ->> 'primaryColor', p.sending_domain, p.branding ->> 'logoUrlDark',
    lower(btrim(p.branding ->> 'appDomain'))
  FROM picked p
  WHERE p.sending_domain IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.auth_email_agency(uuid, text, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.auth_email_agency(uuid, text, uuid) TO app_service;
--> statement-breakpoint

-- An agency's app domain counts only once it's active, and never for an archived agency.
CREATE OR REPLACE FUNCTION app.resolve_app_domain(p_hostname text)
RETURNS TABLE (agency_id uuid, name text, logo_url text, primary_color text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.name, a.branding ->> 'logoUrl', a.branding ->> 'primaryColor'
  FROM public.agencies a
  WHERE lower(a.branding ->> 'appDomain') = lower(p_hostname) AND a.branding ? 'appDomain'
    AND a.branding ->> 'appDomainStatus' = 'active' AND a.deleted_at IS NULL;
$$;
