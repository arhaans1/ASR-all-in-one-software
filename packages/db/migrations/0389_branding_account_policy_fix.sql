-- Fix: client-account logos couldn't be uploaded (Settings > Logo: "Upload failed. Please try again.").
-- In 0376's branding_account_insert, the EXISTS subquery's unqualified `name` bound to sub_accounts.name (the
-- business name), not the object's path, so the check was always false for anyone who isn't the agency owner.
-- The check now lives in a function (no column capture, testable), and people who may edit the account's settings
-- can also read its logo objects so replacing a logo removes the old file.
CREATE FUNCTION app.branding_account_can_write(p_name text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(
    app.can(app.branding_path_account(p_name), 'settings.edit')
    AND EXISTS (
      SELECT 1 FROM public.sub_accounts s
      WHERE s.id = app.branding_path_account(p_name) AND s.agency_id = app.branding_path_agency(p_name)
    ),
    false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.branding_account_can_write(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.branding_account_can_write(text) TO authenticated;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'objects') THEN
    RAISE NOTICE 'storage schema not present; skipping account logo policies';
    RETURN;
  END IF;
  DROP POLICY IF EXISTS branding_account_insert ON storage.objects;
  DROP POLICY IF EXISTS branding_account_update ON storage.objects;
  DROP POLICY IF EXISTS branding_account_delete ON storage.objects;
  DROP POLICY IF EXISTS branding_account_select ON storage.objects;
  CREATE POLICY branding_account_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'branding' AND app.branding_account_can_write(name));
  CREATE POLICY branding_account_update ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'branding' AND app.branding_account_can_write(name))
    WITH CHECK (bucket_id = 'branding' AND app.branding_account_can_write(name));
  CREATE POLICY branding_account_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'branding' AND app.branding_account_can_write(name));
  CREATE POLICY branding_account_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'branding' AND app.branding_account_can_write(name));
END;
$$;
