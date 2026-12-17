-- Messages' files (docs/COMMUNITY.md "Messages"): a private bucket, 25 MB a file. Portal members have no Supabase
-- session: after the signed student session, the app's server makes one-time upload addresses with the server key in
-- the member's own folder ("<sub_account_id>/<contact_id>/<random>.<ext>"; requests on Vercel stop at 4.5 MB, so the
-- browser sends the file to Storage itself), then reads each file back and checks its bytes before a message lists it;
-- photos are stored again as WebP (GIFs kept), and the original removed (CLAUDE.md,
-- packages/core/src/member-message-files.ts). Members read them only through the portal (a 5-minute signed link after
-- app.student_message_file found them in the thread). No storage policy: nobody signed in, the team included, can read,
-- add or remove files here, as messages are private.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping member-messages bucket';
    RETURN;
  END IF;

  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('member-messages', 'member-messages', false, 26214400, ARRAY[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'image/avif',
    'audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/wav', 'video/webm', 'video/mp4'])
  ON CONFLICT (id) DO NOTHING;
END;
$$;
--> statement-breakpoint

-- The jobs tick's sweep (0465, last 1253) also removes Messages' files no message or group photo lists after a day:
-- uploads that were never sent, and the files of deleted accounts (their rows went with the account).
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
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'contact-files'
        AND o.created_at < now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM public.contact_files f WHERE f.path = o.name::text))
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'member-messages'
        AND o.created_at < now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM public.member_message_attachments a WHERE a.storage_key = o.name::text)
        AND NOT EXISTS (SELECT 1 FROM public.member_threads t WHERE t.photo_key = o.name::text))
  ) q
  ORDER BY q.created_at
  LIMIT least(greatest(coalesce(p_limit, 100), 1), 1000);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.orphan_storage_files(integer) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.orphan_storage_files(integer) TO app_service;
--> statement-breakpoint
-- Thread photos are looked up by key in the sweep.
CREATE INDEX member_threads_photo_idx ON public.member_threads (photo_key) WHERE photo_key IS NOT NULL;
