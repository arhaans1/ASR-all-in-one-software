-- Each client account is its own company. Emails sent for that account use its business-profile
-- logo (https only). There is no agency-logo fallback. app_service cannot read tax_profiles, so
-- the sender calls this function.
ALTER TABLE public.tax_profiles ADD COLUMN logo_url text;
--> statement-breakpoint
ALTER TABLE public.tax_profiles ADD CONSTRAINT tax_profiles_logo_url_check CHECK (logo_url IS NULL OR logo_url ~* '^https://');
--> statement-breakpoint

CREATE FUNCTION app.sub_account_email_logo(p_sub_account_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN btrim(t.logo_url) ~* '^https://' THEN btrim(t.logo_url)
    ELSE NULL
  END
  FROM public.tax_profiles t
  WHERE t.sub_account_id = p_sub_account_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sub_account_email_logo(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.sub_account_email_logo(uuid) TO app_service;
--> statement-breakpoint

-- People who can edit the account's settings may upload its logo under "<agency_id>/<sub_account_id>/…".
-- Agency logos stay under "<agency_id>/…" and remain owner-only. Skipped where Storage isn't installed.
CREATE FUNCTION app.branding_path_account(p_name text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN split_part(p_name, '/', 2) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN split_part(p_name, '/', 2)::uuid END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.branding_path_account(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.branding_path_account(text) TO authenticated;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'objects') THEN
    RAISE NOTICE 'storage schema not present; skipping account logo policies';
    RETURN;
  END IF;
  CREATE POLICY branding_account_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (
      bucket_id = 'branding'
      AND app.can(app.branding_path_account(name), 'settings.edit')
      AND EXISTS (
        SELECT 1 FROM public.sub_accounts s
        WHERE s.id = app.branding_path_account(name) AND s.agency_id = app.branding_path_agency(name)
      )
    );
  CREATE POLICY branding_account_update ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'branding' AND app.can(app.branding_path_account(name), 'settings.edit'))
    WITH CHECK (bucket_id = 'branding' AND app.can(app.branding_path_account(name), 'settings.edit'));
  CREATE POLICY branding_account_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'branding' AND app.can(app.branding_path_account(name), 'settings.edit'));
END;
$$;
