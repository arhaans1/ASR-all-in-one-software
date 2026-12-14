-- "File upload" questions on forms (docs/FORMS.md "File upload"). Additive: a private bucket the team reads through
-- storage RLS, and the jobs tick's orphan purge also removes form files no response lists (unsent forms, deleted
-- responses) a day after they were stored. Answers keep the stored file as { label, value: <name>, file: { path,
-- name, size, type } } in form_submissions.answers (no new column).

-- Private, 25 MB a file at most (each question's own limit, 10 MB by default, is checked by the app). Visitors have
-- no Supabase session: for a published form whose question takes a file, the app's server makes one-time upload addresses with the server key in the form's own folder ("<sub_account_id>/
-- <form_id>/<random>.<ext>"), then reads each file back and checks its bytes before the response lists it; photos are
-- stored again as WebP (CLAUDE.md, packages/core/src/form-files.ts). The team (funnels module, like the responses)
-- downloads them through short-lived signed links made with their own session; nobody signed in can add or remove files.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping form-files bucket';
    RETURN;
  END IF;

  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('form-files', 'form-files', false, 26214400, ARRAY[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'])
  ON CONFLICT (id) DO NOTHING;

  CREATE POLICY form_files_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'form-files' AND app.has_module(app.attachment_path_sub(name), 'funnels'));
END;
$$;
--> statement-breakpoint

-- 1009's, plus form files that no response of their form lists, a day after they were stored so a form being filled
-- in (uploads stay valid for 2 hours) is never caught. Only app_service.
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
                            AND s.answers @> jsonb_build_array(jsonb_build_object('file', jsonb_build_object('path', o.name::text))))))
  ) q
  ORDER BY q.created_at
  LIMIT least(greatest(coalesce(p_limit, 100), 1), 1000);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.orphan_storage_files(integer) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.orphan_storage_files(integer) TO app_service;
