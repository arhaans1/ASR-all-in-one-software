-- Library files as lesson downloads (docs/COURSES.md "Library files as downloads"). No table changes: a lesson's
-- attachments (course_lessons.attachments) may now hold { name, file_id } for a file in the account's Library, kept by
-- its id so renaming or moving the file keeps the download working.
--
-- app.student_lesson_files: the live Library files a lesson lists, by id, for one member, or null when the member can't
-- open the lesson (an open lesson of a course they have, app.student_lesson, or a free preview of a published course,
-- app.student_course_preview). Only files of the lesson's own account that aren't deleted (archived). The portal's
-- download route calls it (app_service, after the signed session) and only then makes a short-lived signed link.
CREATE FUNCTION app.student_lesson_files(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_lesson jsonb := app.student_lesson(p_sub_account_id, p_contact_id, p_lesson_id);
  v_course uuid;
BEGIN
  IF v_lesson IS NULL THEN
    SELECT l.course_id INTO v_course FROM public.course_lessons l WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id;
    IF v_course IS NULL THEN
      RETURN NULL;
    END IF;
    v_lesson := app.student_course_preview(p_sub_account_id, p_contact_id, v_course, p_lesson_id) -> 'lesson';
  END IF;
  IF v_lesson IS NULL OR jsonb_typeof(v_lesson) <> 'object' OR v_lesson ->> 'id' IS DISTINCT FROM p_lesson_id::text THEN
    RETURN NULL;
  END IF;
  RETURN coalesce((
    SELECT jsonb_object_agg(m.id::text, jsonb_build_object('name', m.name, 'mime', m.mime, 'bucket', m.bucket, 'storage', m.storage, 'path', m.path))
    FROM public.media_assets m
    WHERE m.sub_account_id = p_sub_account_id
      AND m.deleted_at IS NULL
      AND m.id IN (
        SELECT (a ->> 'file_id')::uuid
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_lesson -> 'attachments') = 'array' THEN v_lesson -> 'attachments' ELSE '[]'::jsonb END) a
        WHERE jsonb_typeof(a) = 'object' AND a ->> 'file_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  ), '{}'::jsonb);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_lesson_files(uuid, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_lesson_files(uuid, uuid, uuid) TO app_service;
