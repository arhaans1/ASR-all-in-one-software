-- Agency emails carry the agency's own look (its name, logo, dark-mode logo and colour) whether or not it has its own
-- app domain (docs/ARCHITECTURE.md "Branded sign-in emails"). These read-only helpers give the trusted server steps
-- (app_service) that look where they had none: the checkout's owner invitation, sign-in emails, and notices about a
-- client account. Names and https logos only; nothing about the account itself.

-- The agency behind an invitation, by its link token (the checkout's new-owner invitation is issued in the same
-- service transaction).
CREATE FUNCTION app.invitation_email_brand(p_token text)
RETURNS TABLE (agency_id uuid, name text, logo_url text, primary_color text, logo_url_dark text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.name, a.branding ->> 'logoUrl', a.branding ->> 'primaryColor', a.branding ->> 'logoUrlDark'
  FROM public.invitations i JOIN public.agencies a ON a.id = i.agency_id
  WHERE i.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') AND a.deleted_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.invitation_email_brand(text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.invitation_email_brand(text) TO app_service;
--> statement-breakpoint

-- The agency to give a person's sign-in emails the look of when no white-label agency sends them itself
-- (app.auth_email_agency): the agency whose app domain the sign-in started on, else the single agency the person works
-- in or was invited to (none or several: no row, ASR Media Pro's look). The platform's own agency counts too. The email
-- still goes from the platform's address with links on the platform.
CREATE FUNCTION app.auth_email_brand(p_user_id uuid, p_email text, p_agency_id uuid DEFAULT NULL)
RETURNS TABLE (agency_id uuid, name text, logo_url text, primary_color text, logo_url_dark text)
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
  SELECT l.id, l.name, l.branding ->> 'logoUrl', l.branding ->> 'primaryColor', l.branding ->> 'logoUrlDark'
  FROM live l
  WHERE (SELECT count(*) FROM live) = 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.auth_email_brand(uuid, text, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.auth_email_brand(uuid, text, uuid) TO app_service;
--> statement-breakpoint

-- The agency of each client account, for the notices the jobs tick emails about it (new form responses).
CREATE FUNCTION app.sub_account_email_brands(p_ids uuid[])
RETURNS TABLE (sub_account_id uuid, name text, logo_url text, primary_color text, logo_url_dark text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, a.name, a.branding ->> 'logoUrl', a.branding ->> 'primaryColor', a.branding ->> 'logoUrlDark'
  FROM public.sub_accounts s JOIN public.agencies a ON a.id = s.agency_id
  WHERE s.id = ANY (p_ids) AND a.deleted_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sub_account_email_brands(uuid[]) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.sub_account_email_brands(uuid[]) TO app_service;
