-- Dark-mode email logos (docs/ARCHITECTURE.md "Email logos in dark mode"): an optional second logo for dark backgrounds,
-- for a client account (tax_profiles.logo_url_dark, 0878) and an agency (branding.logoUrlDark). Mail apps that follow
-- the reader's dark mode show it instead of the normal logo; everywhere else the normal logo sits on a white panel.

-- The client account's email logos (https only): the normal one and the dark-mode one. Only app_service.
CREATE FUNCTION app.sub_account_email_logos(p_sub_account_id uuid)
RETURNS TABLE (logo text, logo_dark text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN btrim(t.logo_url) ~* '^https://' THEN btrim(t.logo_url) END,
         CASE WHEN btrim(t.logo_url_dark) ~* '^https://' THEN btrim(t.logo_url_dark) END
  FROM public.tax_profiles t
  WHERE t.sub_account_id = p_sub_account_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sub_account_email_logos(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.sub_account_email_logos(uuid) TO app_service;
--> statement-breakpoint

-- Sign-in emails (0877): the same, plus the agency's dark-mode logo. Recreated because the result gains a column.
DROP FUNCTION app.auth_email_agency(uuid, text, uuid);
--> statement-breakpoint
CREATE FUNCTION app.auth_email_agency(p_user_id uuid, p_email text, p_agency_id uuid DEFAULT NULL)
RETURNS TABLE (agency_id uuid, name text, logo_url text, primary_color text, sending_domain text, logo_url_dark text)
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
    (SELECT d.domain FROM public.agency_sending_domains d WHERE d.agency_id = a.id AND d.is_default AND d.status = 'verified' LIMIT 1),
    a.branding ->> 'logoUrlDark'
  FROM live a
  WHERE (SELECT count(*) FROM live) = 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.auth_email_agency(uuid, text, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.auth_email_agency(uuid, text, uuid) TO app_service;
