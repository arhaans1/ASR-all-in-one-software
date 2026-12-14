ALTER TABLE "assignment_submissions" DROP CONSTRAINT "assignment_submissions_answer_check";--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD COLUMN "files" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_files_check" CHECK (jsonb_typeof("assignment_submissions"."files") = 'array' and jsonb_array_length("assignment_submissions"."files") <= 3);--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_answer_check" CHECK (char_length("assignment_submissions"."answer") <= 10000);--> statement-breakpoint

-- Files on assignment answers (docs/COURSES.md "Assignments"). Additive: a new column (above, '[]' for every existing
-- answer), the answer may now be empty when files are attached, a private bucket the team reads through storage RLS,
-- a new 5-argument app.student_submit_assignment (the 4-argument one stays as it was), app.student_assignment returns
-- the files, and the jobs tick's orphan purge also removes assignment files no answer uses any more.
CREATE INDEX assignment_submissions_files_idx ON public.assignment_submissions USING gin (files jsonb_path_ops);
--> statement-breakpoint

-- Private, 10 MB a file. Portal students have no Supabase session: after the signed student session, the app's server
-- makes one-time upload addresses with the server key in the student's own folder ("<sub_account_id>/<contact_id>/
-- <random>.<ext>"), then reads each file back and checks its bytes before the answer lists it; photos are stored again
-- as WebP (CLAUDE.md, packages/core/src/assignment-files.ts). The team (courses module) downloads them through
-- short-lived signed links made with their own session; nobody signed in can add or remove files here.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping assignment-files bucket';
    RETURN;
  END IF;

  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('assignment-files', 'assignment-files', false, 10485760, ARRAY[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'image/avif'])
  ON CONFLICT (id) DO NOTHING;

  CREATE POLICY assignment_files_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'assignment-files' AND app.has_module(app.attachment_path_sub(name), 'courses'));
END;
$$;
--> statement-breakpoint

-- One attached file as the server hands it in: { path, name, size, type }, the path in this student's own folder.
CREATE FUNCTION app.assignment_file_ok(p_file jsonb, p_sub_account_id uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE v_prefix text := p_sub_account_id::text || '/' || p_contact_id::text || '/';
BEGIN
  IF jsonb_typeof(p_file) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  IF jsonb_typeof(p_file -> 'path') IS DISTINCT FROM 'string' OR jsonb_typeof(p_file -> 'name') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_file -> 'type') IS DISTINCT FROM 'string' OR jsonb_typeof(p_file -> 'size') IS DISTINCT FROM 'number' THEN
    RETURN false;
  END IF;
  IF left(p_file ->> 'path', length(v_prefix)) <> v_prefix
     OR substr(p_file ->> 'path', length(v_prefix) + 1) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|docx|xlsx|pptx|webp)$' THEN
    RETURN false;
  END IF;
  IF char_length(btrim(p_file ->> 'name')) NOT BETWEEN 1 AND 200 THEN RETURN false; END IF;
  IF (p_file ->> 'size')::numeric NOT BETWEEN 1 AND 10485760 OR (p_file ->> 'size')::numeric <> trunc((p_file ->> 'size')::numeric) THEN RETURN false; END IF;
  RETURN (p_file ->> 'type') IN ('application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/webp');
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.assignment_file_ok(jsonb, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- 0944's hand-in, with files: up to 3 when the lesson's assignment allows them (assignment.files), and the answer may
-- then be empty. Returns { status, removed }: the paths of files the earlier answer had and this one doesn't, for the
-- server to delete. Portal only (withService after the signed student session).
CREATE FUNCTION app.student_submit_assignment(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_answer text, p_files jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; s record; v_answer text := btrim(coalesce(p_answer, '')); v_files jsonb := coalesce(p_files, '[]'::jsonb); f jsonb;
BEGIN
  SELECT en.*, l.assignment AS lesson_assignment INTO e FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.course_visible(co.status, en.source) AND app.student_lesson_open(en.id, l.id);
  IF NOT FOUND OR btrim(coalesce(e.lesson_assignment ->> 'prompt', '')) = '' THEN RETURN NULL; END IF;
  IF jsonb_typeof(v_files) IS DISTINCT FROM 'array' OR jsonb_array_length(v_files) > 3 THEN
    RAISE EXCEPTION 'Attach up to 3 files' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(v_files) > 0 AND coalesce(e.lesson_assignment -> 'files' = 'true'::jsonb, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'This assignment takes a written answer only' USING ERRCODE = '22023';
  END IF;
  FOR f IN SELECT * FROM jsonb_array_elements(v_files) LOOP
    IF NOT app.assignment_file_ok(f, p_sub_account_id, p_contact_id) THEN
      RAISE EXCEPTION 'invalid file' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF (SELECT count(DISTINCT x ->> 'path') FROM jsonb_array_elements(v_files) x) <> jsonb_array_length(v_files) THEN
    RAISE EXCEPTION 'invalid file' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('path', x ->> 'path', 'name', btrim(x ->> 'name'), 'size', (x ->> 'size')::bigint, 'type', x ->> 'type') ORDER BY n), '[]'::jsonb)
    INTO v_files FROM jsonb_array_elements(v_files) WITH ORDINALITY AS t(x, n);
  IF char_length(v_answer) > 10000 THEN
    RAISE EXCEPTION 'Keep your answer under 10,000 characters' USING ERRCODE = '22023';
  END IF;
  IF v_answer = '' AND jsonb_array_length(v_files) = 0 THEN
    RAISE EXCEPTION 'Write your answer first' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM public.assignment_submissions WHERE enrollment_id = e.id AND lesson_id = p_lesson_id FOR UPDATE;
  IF FOUND THEN
    IF s.status = 'approved' THEN RAISE EXCEPTION 'already approved' USING ERRCODE = '55000'; END IF;
    IF s.status = 'submitted' THEN RAISE EXCEPTION 'waiting for review' USING ERRCODE = '55006'; END IF;
    UPDATE public.assignment_submissions SET answer = v_answer, files = v_files, status = 'submitted', submitted_at = now() WHERE id = s.id;
    RETURN jsonb_build_object('status', 'submitted', 'removed',
      (SELECT coalesce(jsonb_agg(o ->> 'path'), '[]'::jsonb) FROM jsonb_array_elements(s.files) o
        WHERE NOT v_files @> jsonb_build_array(jsonb_build_object('path', o ->> 'path'))));
  END IF;
  INSERT INTO public.assignment_submissions (agency_id, sub_account_id, enrollment_id, lesson_id, answer, files)
  VALUES (e.agency_id, e.sub_account_id, e.id, p_lesson_id, v_answer, v_files);
  RETURN jsonb_build_object('status', 'submitted', 'removed', '[]'::jsonb);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_submit_assignment(uuid, uuid, uuid, text, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_submit_assignment(uuid, uuid, uuid, text, jsonb) TO app_service;
--> statement-breakpoint

-- 0383's, with whether files can be attached and the files of the student's answer.
CREATE OR REPLACE FUNCTION app.student_assignment(p_assignment jsonb, p_enrollment_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN btrim(coalesce(p_assignment ->> 'prompt', '')) = '' THEN NULL ELSE jsonb_build_object(
    'prompt', p_assignment ->> 'prompt',
    'required', coalesce((p_assignment ->> 'required')::boolean, false),
    'files', coalesce(p_assignment -> 'files' = 'true'::jsonb, false),
    'submission', (SELECT jsonb_build_object('answer', s.answer, 'files', s.files, 'status', s.status, 'feedback', s.feedback,
                     'submitted_at', s.submitted_at, 'reviewed_at', s.reviewed_at)
                   FROM public.assignment_submissions s WHERE s.enrollment_id = p_enrollment_id AND s.lesson_id = p_lesson_id))
  END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_assignment(jsonb, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- 0465's, plus assignment files that no answer lists any more (replaced, or the answer went with its lesson, course,
-- student or account), a day after they were stored so a hand-in in progress is never caught. Only app_service.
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
  ) q
  ORDER BY q.created_at
  LIMIT least(greatest(coalesce(p_limit, 100), 1), 1000);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.orphan_storage_files(integer) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.orphan_storage_files(integer) TO app_service;
