-- Forms: "File upload" questions can take several files (docs/FORMS.md "File upload"). Their answers list the stored
-- files as `files` (one-file questions keep `file`), so the jobs tick's sweep keeps a form file that either lists.
CREATE OR REPLACE FUNCTION app.orphan_storage_files(p_limit integer) RETURNS TABLE(bucket_id text, name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  SELECT q.bucket_id, q.name FROM (
    (SELECT o.bucket_id::text AS bucket_id, o.name::text AS name, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id IN ('media', 'library', 'attachments', 'docs', 'doc-images', 'branding')
        AND o.created_at < now() - interval '1 hour'
        AND split_part(o.name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = split_part(o.name, '/', 1)::uuid)
        AND NOT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = split_part(o.name, '/', 1)::uuid))
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'assignment-files'
        AND o.created_at < now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM public.assignment_submissions s WHERE s.files @> jsonb_build_array(jsonb_build_object('path', o.name::text))))
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'form-files'
        AND o.created_at < now() - interval '1 day'
        AND (split_part(o.name, '/', 2) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          OR NOT EXISTS (SELECT 1 FROM public.form_submissions s
                          WHERE s.form_id = split_part(o.name, '/', 2)::uuid
                            AND (s.answers @> jsonb_build_array(jsonb_build_object('file', jsonb_build_object('path', o.name::text)))
                              OR s.answers @> jsonb_build_array(jsonb_build_object('files', jsonb_build_array(jsonb_build_object('path', o.name::text))))))))
  ) q
  ORDER BY q.created_at
  LIMIT least(greatest(coalesce(p_limit, 100), 1), 1000);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.orphan_storage_files(integer) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.orphan_storage_files(integer) TO app_service;
