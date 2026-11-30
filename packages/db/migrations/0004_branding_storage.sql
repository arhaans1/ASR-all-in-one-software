-- Agency branding files (logos) in Supabase Storage.
--
-- Bucket "branding": public read (logos appear on login and client pages), PNG/JPEG/WebP only
-- (no SVG, which can carry scripts), max 1 MB. Files live under "<agency_id>/…" and only that
-- agency's owners (or a super admin) can upload, replace or delete them.
--
-- Skipped where Supabase Storage isn't installed (e.g. the plain-Postgres test database).

CREATE FUNCTION app.branding_path_agency(p_name text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN split_part(p_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN split_part(p_name, '/', 1)::uuid END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.branding_path_agency(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.branding_path_agency(text) TO authenticated;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping branding bucket';
    RETURN;
  END IF;

  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('branding', 'branding', true, 1048576, ARRAY['image/png', 'image/jpeg', 'image/webp'])
  ON CONFLICT (id) DO NOTHING;

  CREATE POLICY branding_owner_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'branding' AND app.is_agency_owner(app.branding_path_agency(name)));
  CREATE POLICY branding_owner_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'branding' AND app.is_agency_owner(app.branding_path_agency(name)));
  CREATE POLICY branding_owner_update ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'branding' AND app.is_agency_owner(app.branding_path_agency(name)))
    WITH CHECK (bucket_id = 'branding' AND app.is_agency_owner(app.branding_path_agency(name)));
  CREATE POLICY branding_owner_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'branding' AND app.is_agency_owner(app.branding_path_agency(name)));
END;
$$;
