-- Branded sign-in emails (docs/ARCHITECTURE.md "Branded sign-in emails"): which agency a Supabase Auth email (magic
-- link, code, invite, password reset, email change) is sent for, so it carries that agency's name and logo and goes out
-- from its verified sending domain, like GoHighLevel's white-label. With p_agency_id (the sign-in started on the
-- agency's own app domain) that agency; else the one agency the person works in (its team or any of its client
-- accounts) or has a pending invitation from. Nothing when there is none, or more than one (ASR's look then). The
-- sending domain is the agency's default sending domain, only while verified. Only app_service (the Send Email Hook,
-- after its signature was checked).
CREATE FUNCTION app.auth_email_agency(p_user_id uuid, p_email text, p_agency_id uuid DEFAULT NULL)
RETURNS TABLE (agency_id uuid, name text, logo_url text, primary_color text, sending_domain text)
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
  live AS (
    SELECT a.id, a.name, a.branding FROM public.agencies a JOIN candidates c ON c.id = a.id WHERE a.deleted_at IS NULL
  )
  SELECT a.id, a.name, a.branding ->> 'logoUrl', a.branding ->> 'primaryColor',
    (SELECT d.domain FROM public.agency_sending_domains d WHERE d.agency_id = a.id AND d.is_default AND d.status = 'verified' LIMIT 1)
  FROM live a
  WHERE (SELECT count(*) FROM live) = 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.auth_email_agency(uuid, text, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.auth_email_agency(uuid, text, uuid) TO app_service;
