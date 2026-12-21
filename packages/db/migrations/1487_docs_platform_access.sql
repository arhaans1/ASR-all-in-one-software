-- Docs and Sheets during support access and platform owner visits (docs/HIERARCHY.md "Platform owner visits").
-- Every other module lets a support grant through with `app.can(...) OR app.platform_sub_access(sub)` (teams, Project
-- Studio, contact assignees, workflows) or through app.has_module. Docs and Sheets checked app.can alone, which counts
-- memberships only, so during a visit the app showed Docs (platform admins see every permission) but the database refused
-- every read and write: the Library's "Open in Docs" failed with "The file couldn't be saved" (the docs bucket refused
-- the Word file), new docs and sheets weren't saved, and the Docs list was empty.
-- Each docs.* check below gets the same branch: the tables' policies, the docs and doc-images buckets' policies, and the
-- functions and triggers that check docs.* for the person (archiving, comment marks, mentions, sheet comments, and
-- whether a comment notifies). Nothing else changes; app.platform_sub_access is only a live support grant or owner visit
-- (app.platform_access).

ALTER POLICY doc_comments_delete ON public.doc_comments
  USING (((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)) AND ((created_by = ( SELECT auth.uid() AS uid)) OR (app.can(sub_account_id, 'docs.delete') OR app.platform_sub_access(sub_account_id)))));
--> statement-breakpoint
ALTER POLICY doc_comments_insert ON public.doc_comments
  WITH CHECK (((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)) AND (created_by = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM public.docs d
  WHERE ((d.id = doc_comments.doc_id) AND (d.sub_account_id = doc_comments.sub_account_id) AND d.allow_comments AND (d.archived_at IS NULL))))));
--> statement-breakpoint
ALTER POLICY doc_comments_select ON public.doc_comments
  USING ((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY doc_comments_update ON public.doc_comments
  USING ((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)))
  WITH CHECK ((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY doc_versions_delete ON public.doc_versions
  USING ((app.can(sub_account_id, 'docs.delete') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY doc_versions_insert ON public.doc_versions
  WITH CHECK (((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)) AND (created_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY doc_versions_select ON public.doc_versions
  USING ((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY doc_versions_update ON public.doc_versions
  USING (((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)) AND (created_by = ( SELECT auth.uid() AS uid))))
  WITH CHECK (((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)) AND (created_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY docs_delete ON public.docs
  USING ((app.can(sub_account_id, 'docs.delete') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY docs_insert ON public.docs
  WITH CHECK (((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)) AND (created_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY docs_select ON public.docs
  USING ((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY docs_update ON public.docs
  USING ((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)))
  WITH CHECK ((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY sheet_comments_delete ON public.sheet_comments
  USING (((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)) AND ((created_by = ( SELECT auth.uid() AS uid)) OR (app.can(sub_account_id, 'docs.delete') OR app.platform_sub_access(sub_account_id)))));
--> statement-breakpoint
ALTER POLICY sheet_comments_insert ON public.sheet_comments
  WITH CHECK (((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)) AND (created_by = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM public.sheets s
  WHERE ((s.id = sheet_comments.sheet_id) AND (s.sub_account_id = sheet_comments.sub_account_id) AND (s.archived_at IS NULL))))));
--> statement-breakpoint
ALTER POLICY sheet_comments_select ON public.sheet_comments
  USING ((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY sheet_comments_update ON public.sheet_comments
  USING ((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)))
  WITH CHECK ((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY sheet_versions_delete ON public.sheet_versions
  USING ((app.can(sub_account_id, 'docs.delete') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY sheet_versions_insert ON public.sheet_versions
  WITH CHECK (((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)) AND (created_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY sheet_versions_select ON public.sheet_versions
  USING ((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY sheet_versions_update ON public.sheet_versions
  USING (((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)) AND (created_by = ( SELECT auth.uid() AS uid))))
  WITH CHECK (((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)) AND (created_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY sheets_delete ON public.sheets
  USING ((app.can(sub_account_id, 'docs.delete') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY sheets_insert ON public.sheets
  WITH CHECK (((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)) AND (created_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY sheets_select ON public.sheets
  USING ((app.can(sub_account_id, 'docs.view') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY sheets_update ON public.sheets
  USING ((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)))
  WITH CHECK ((app.can(sub_account_id, 'docs.edit') OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
-- The buckets (migrations 0804 and 0805; storage.objects isn't in every database).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'objects') THEN
    RAISE NOTICE 'storage schema not present; skipping docs buckets';
    RETURN;
  END IF;
  DROP POLICY IF EXISTS docs_files_select ON storage.objects;
  DROP POLICY IF EXISTS docs_files_insert ON storage.objects;
  DROP POLICY IF EXISTS docs_files_delete ON storage.objects;
  CREATE POLICY docs_files_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'docs' AND (app.can(app.attachment_path_sub(name), 'docs.view') OR app.platform_sub_access(app.attachment_path_sub(name))));
  CREATE POLICY docs_files_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'docs' AND (app.can(app.attachment_path_sub(name), 'docs.edit') OR app.platform_sub_access(app.attachment_path_sub(name))));
  CREATE POLICY docs_files_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'docs' AND (app.can(app.attachment_path_sub(name), 'docs.delete') OR app.platform_sub_access(app.attachment_path_sub(name))));
  DROP POLICY IF EXISTS doc_images_select ON storage.objects;
  DROP POLICY IF EXISTS doc_images_insert ON storage.objects;
  DROP POLICY IF EXISTS doc_images_delete ON storage.objects;
  CREATE POLICY doc_images_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'doc-images' AND (app.can(app.attachment_path_sub(name), 'docs.view') OR app.platform_sub_access(app.attachment_path_sub(name))));
  CREATE POLICY doc_images_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'doc-images' AND (app.can(app.attachment_path_sub(name), 'docs.edit') OR app.platform_sub_access(app.attachment_path_sub(name))));
  CREATE POLICY doc_images_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'doc-images' AND (app.can(app.attachment_path_sub(name), 'docs.delete') OR app.platform_sub_access(app.attachment_path_sub(name))));
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.doc_mention_candidates(p_sub_account_id uuid)
 RETURNS TABLE(user_id uuid, name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT (app.can(p_sub_account_id, 'docs.view') OR app.platform_sub_access(p_sub_account_id)) THEN RETURN; END IF;
  RETURN QUERY
  SELECT DISTINCT ON (p.id) p.id, coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1), 'Team member')
  FROM public.memberships mm
  JOIN public.sub_accounts s ON s.id = p_sub_account_id AND s.agency_id = mm.agency_id
  JOIN public.profiles p ON p.id = mm.user_id
  WHERE mm.status = 'active' AND (mm.sub_account_id IS NULL OR mm.sub_account_id = p_sub_account_id)
    AND app.membership_grants(mm.id, 'docs.view')
  ORDER BY p.id;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.doc_save_comment_marks(p_doc_id uuid, p_html text, p_base_revision integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  d public.docs;
  v_revision int;
BEGIN
  SELECT * INTO d FROM public.docs WHERE id = p_doc_id FOR UPDATE;
  IF NOT FOUND OR NOT (app.can(d.sub_account_id, 'docs.view') OR app.platform_sub_access(d.sub_account_id)) THEN
    RAISE EXCEPTION 'No doc with that id' USING ERRCODE = '42501';
  END IF;
  IF d.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This doc is in the bin' USING ERRCODE = '42501';
  END IF;
  IF NOT d.allow_comments AND NOT (app.can(d.sub_account_id, 'docs.edit') OR app.platform_sub_access(d.sub_account_id)) THEN
    RAISE EXCEPTION 'Comments are off for this doc' USING ERRCODE = '42501';
  END IF;
  IF d.revision <> p_base_revision THEN
    RETURN -d.revision;
  END IF;
  IF p_html IS NULL OR app.doc_strip_comment_marks(p_html) IS DISTINCT FROM app.doc_strip_comment_marks(d.html) THEN
    RAISE EXCEPTION 'Only comment highlights can change here' USING ERRCODE = '22023';
  END IF;
  IF p_html = d.html THEN
    RETURN d.revision;
  END IF;
  UPDATE public.docs SET html = p_html, revision = revision + 1 WHERE id = p_doc_id RETURNING revision INTO v_revision;
  RETURN v_revision;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.docs_before_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.updated_by := coalesce(auth.uid(), NEW.created_by);
    NEW.edited_at := now();
    IF NEW.archived_at IS NOT NULL AND auth.uid() IS NOT NULL AND NOT (app.can(NEW.sub_account_id, 'docs.delete') OR app.platform_sub_access(NEW.sub_account_id)) THEN
      RAISE EXCEPTION 'Only people who can delete docs can bin them' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.sub_account_id <> OLD.sub_account_id OR NEW.agency_id <> OLD.agency_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'A doc keeps its account and creator' USING ERRCODE = '42501';
  END IF;
  IF NEW.archived_at IS DISTINCT FROM OLD.archived_at AND auth.uid() IS NOT NULL AND NOT (app.can(NEW.sub_account_id, 'docs.delete') OR app.platform_sub_access(NEW.sub_account_id)) THEN
    RAISE EXCEPTION 'Only people who can delete docs can bin or restore them' USING ERRCODE = '42501';
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title
     OR (NEW.html IS DISTINCT FROM OLD.html AND app.doc_strip_comment_marks(NEW.html) IS DISTINCT FROM app.doc_strip_comment_marks(OLD.html)) THEN
    NEW.edited_at := now();
    NEW.updated_by := coalesce(auth.uid(), OLD.updated_by);
  ELSE
    NEW.edited_at := OLD.edited_at;
    NEW.updated_by := OLD.updated_by;
  END IF;
  RETURN NEW;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.sheets_before_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.updated_by := coalesce(auth.uid(), NEW.created_by);
    NEW.edited_at := now();
    IF NEW.archived_at IS NOT NULL AND auth.uid() IS NOT NULL AND NOT (app.can(NEW.sub_account_id, 'docs.delete') OR app.platform_sub_access(NEW.sub_account_id)) THEN
      RAISE EXCEPTION 'Only people who can delete sheets can bin them' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.sub_account_id <> OLD.sub_account_id OR NEW.agency_id <> OLD.agency_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'A sheet keeps its account and creator' USING ERRCODE = '42501';
  END IF;
  IF NEW.archived_at IS DISTINCT FROM OLD.archived_at AND auth.uid() IS NOT NULL AND NOT (app.can(NEW.sub_account_id, 'docs.delete') OR app.platform_sub_access(NEW.sub_account_id)) THEN
    RAISE EXCEPTION 'Only people who can delete sheets can bin or restore them' USING ERRCODE = '42501';
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title OR NEW.data IS DISTINCT FROM OLD.data THEN
    NEW.edited_at := now();
    IF auth.uid() IS NOT NULL THEN NEW.updated_by := auth.uid(); END IF;
  ELSE
    NEW.edited_at := OLD.edited_at;
    NEW.updated_by := OLD.updated_by;
  END IF;
  RETURN NEW;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.sheet_comments_before_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  p public.sheet_comments;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.parent_id IS NOT NULL THEN
      SELECT * INTO p FROM public.sheet_comments WHERE id = NEW.parent_id;
      IF NOT FOUND OR p.sheet_id <> NEW.sheet_id OR p.sub_account_id <> NEW.sub_account_id OR p.parent_id IS NOT NULL THEN
        RAISE EXCEPTION 'A reply goes under a comment on the same sheet' USING ERRCODE = '22023';
      END IF;
    END IF;
    NEW.resolved_at := NULL;
    NEW.resolved_by := NULL;
    NEW.edited_at := NULL;
    RETURN NEW;
  END IF;
  IF NEW.sheet_id <> OLD.sheet_id OR NEW.sub_account_id <> OLD.sub_account_id OR NEW.agency_id <> OLD.agency_id
     OR NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'A comment stays where it was made' USING ERRCODE = '42501';
  END IF;
  IF (NEW.tab_id IS DISTINCT FROM OLD.tab_id OR NEW.cell IS DISTINCT FROM OLD.cell)
     AND auth.uid() IS NOT NULL AND NOT (app.can(NEW.sub_account_id, 'docs.edit') OR app.platform_sub_access(NEW.sub_account_id)) THEN
    RAISE EXCEPTION 'Only people who can edit the sheet move comments' USING ERRCODE = '42501';
  END IF;
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.mentions IS DISTINCT FROM OLD.mentions THEN
    IF auth.uid() IS NOT NULL AND OLD.created_by IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Only the writer can edit a comment' USING ERRCODE = '42501';
    END IF;
    IF NEW.body IS DISTINCT FROM OLD.body THEN NEW.edited_at := now(); ELSE NEW.edited_at := OLD.edited_at; END IF;
  ELSE
    NEW.edited_at := OLD.edited_at;
  END IF;
  IF NEW.resolved_at IS DISTINCT FROM OLD.resolved_at THEN
    NEW.resolved_at := CASE WHEN NEW.resolved_at IS NULL THEN NULL ELSE now() END;
    NEW.resolved_by := CASE WHEN NEW.resolved_at IS NULL THEN NULL ELSE auth.uid() END;
  ELSE
    NEW.resolved_by := OLD.resolved_by;
  END IF;
  RETURN NEW;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.notify_doc_comment(p_comment_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c public.doc_comments;
  r public.doc_comments;
  d public.docs;
  v_by text;
  v_link text;
  v_text text;
  v_n int := 0;
  v_m int;
BEGIN
  SELECT * INTO c FROM public.doc_comments WHERE id = p_comment_id;
  IF NOT FOUND OR c.created_by IS NULL OR c.created_by IS DISTINCT FROM auth.uid()
     OR c.updated_at < now() - interval '10 minutes' OR NOT (app.can(c.sub_account_id, 'docs.view') OR app.platform_sub_access(c.sub_account_id)) THEN
    RETURN 0;
  END IF;
  SELECT * INTO d FROM public.docs WHERE id = c.doc_id;
  IF c.parent_id IS NULL THEN r := c; ELSE SELECT * INTO r FROM public.doc_comments WHERE id = c.parent_id; END IF;
  v_link := '/s/' || c.sub_account_id || '/docs/' || c.doc_id || '?comment=' || r.id || '#comment-' || c.id;
  SELECT coalesce(nullif(p.full_name, ''), p.email, 'A teammate') INTO v_by FROM public.profiles p WHERE p.id = auth.uid();
  v_by := coalesce(v_by, 'A teammate');
  v_text := left('On "' || left(d.title, 120) || '": "' || left(c.body, 300) || CASE WHEN char_length(c.body) > 300 THEN '…' ELSE '' END || '"', 2000);

  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT c.agency_id, c.sub_account_id, x.u, 'doc_mention', left(v_by || ' mentioned you in a comment', 200), v_text, v_link
  FROM (SELECT DISTINCT u FROM unnest(c.mentions) WITH ORDINALITY t(u, i) WHERE i <= 20 AND u IS NOT NULL) x
  WHERE x.u IS DISTINCT FROM auth.uid()
    AND NOT EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.user_id = x.u AND n.sub_account_id = c.sub_account_id AND n.kind = 'doc_mention' AND n.link = v_link)
    AND EXISTS (
      SELECT 1 FROM public.memberships mm
      WHERE mm.user_id = x.u AND mm.agency_id = c.agency_id AND mm.status = 'active'
        AND (mm.sub_account_id IS NULL OR mm.sub_account_id = c.sub_account_id)
        AND app.membership_grants(mm.id, 'docs.view'));
  GET DIAGNOSTICS v_m = ROW_COUNT;
  v_n := v_m;

  IF c.edited_at IS NULL THEN
    INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
    SELECT c.agency_id, c.sub_account_id, x.u, 'doc_comment',
      left(v_by || CASE WHEN c.parent_id IS NULL THEN ' commented on "' ELSE ' replied to a comment on "' END || left(d.title, 120) || '"', 200), v_text, v_link
    FROM (
      SELECT d.created_by AS u WHERE c.parent_id IS NULL
      UNION SELECT r.created_by WHERE c.parent_id IS NOT NULL
      UNION SELECT o.created_by FROM public.doc_comments o WHERE c.parent_id IS NOT NULL AND o.parent_id = r.id
    ) x
    WHERE x.u IS NOT NULL AND x.u IS DISTINCT FROM auth.uid() AND NOT (x.u = ANY (c.mentions))
      AND NOT EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.user_id = x.u AND n.sub_account_id = c.sub_account_id AND n.kind = 'doc_comment' AND n.link = v_link)
      AND EXISTS (
        SELECT 1 FROM public.memberships mm
        WHERE mm.user_id = x.u AND mm.agency_id = c.agency_id AND mm.status = 'active'
          AND (mm.sub_account_id IS NULL OR mm.sub_account_id = c.sub_account_id)
          AND app.membership_grants(mm.id, 'docs.view'));
    GET DIAGNOSTICS v_m = ROW_COUNT;
    v_n := v_n + v_m;
  END IF;
  RETURN v_n;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.notify_sheet_comment(p_comment_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c public.sheet_comments;
  r public.sheet_comments;
  s public.sheets;
  v_by text;
  v_link text;
  v_text text;
  v_n int := 0;
  v_m int;
BEGIN
  SELECT * INTO c FROM public.sheet_comments WHERE id = p_comment_id;
  IF NOT FOUND OR c.created_by IS NULL OR c.created_by IS DISTINCT FROM auth.uid()
     OR c.updated_at < now() - interval '10 minutes' OR NOT (app.can(c.sub_account_id, 'docs.view') OR app.platform_sub_access(c.sub_account_id)) THEN
    RETURN 0;
  END IF;
  SELECT * INTO s FROM public.sheets WHERE id = c.sheet_id;
  IF c.parent_id IS NULL THEN r := c; ELSE SELECT * INTO r FROM public.sheet_comments WHERE id = c.parent_id; END IF;
  v_link := '/s/' || c.sub_account_id || '/sheets/' || c.sheet_id || '?comment=' || r.id || '#comment-' || c.id;
  SELECT coalesce(nullif(p.full_name, ''), p.email, 'A teammate') INTO v_by FROM public.profiles p WHERE p.id = auth.uid();
  v_by := coalesce(v_by, 'A teammate');
  v_text := left('On "' || left(s.title, 120) || '" (' || coalesce(r.cell, '') || '): "' || left(c.body, 300) || CASE WHEN char_length(c.body) > 300 THEN '…' ELSE '' END || '"', 2000);

  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT c.agency_id, c.sub_account_id, x.u, 'doc_mention', left(v_by || ' mentioned you in a comment', 200), v_text, v_link
  FROM (SELECT DISTINCT u FROM unnest(c.mentions) WITH ORDINALITY t(u, i) WHERE i <= 20 AND u IS NOT NULL) x
  WHERE x.u IS DISTINCT FROM auth.uid()
    AND NOT EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.user_id = x.u AND n.sub_account_id = c.sub_account_id AND n.kind = 'doc_mention' AND n.link = v_link)
    AND EXISTS (
      SELECT 1 FROM public.memberships mm
      WHERE mm.user_id = x.u AND mm.agency_id = c.agency_id AND mm.status = 'active'
        AND (mm.sub_account_id IS NULL OR mm.sub_account_id = c.sub_account_id)
        AND app.membership_grants(mm.id, 'docs.view'));
  GET DIAGNOSTICS v_m = ROW_COUNT;
  v_n := v_m;

  IF c.edited_at IS NULL THEN
    INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
    SELECT c.agency_id, c.sub_account_id, x.u, 'doc_comment',
      left(v_by || CASE WHEN c.parent_id IS NULL THEN ' commented on "' ELSE ' replied to a comment on "' END || left(s.title, 120) || '"', 200), v_text, v_link
    FROM (
      SELECT s.created_by AS u WHERE c.parent_id IS NULL
      UNION SELECT r.created_by WHERE c.parent_id IS NOT NULL
      UNION SELECT o.created_by FROM public.sheet_comments o WHERE c.parent_id IS NOT NULL AND o.parent_id = r.id
    ) x
    WHERE x.u IS NOT NULL AND x.u IS DISTINCT FROM auth.uid() AND NOT (x.u = ANY (c.mentions))
      AND NOT EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.user_id = x.u AND n.sub_account_id = c.sub_account_id AND n.kind = 'doc_comment' AND n.link = v_link)
      AND EXISTS (
        SELECT 1 FROM public.memberships mm
        WHERE mm.user_id = x.u AND mm.agency_id = c.agency_id AND mm.status = 'active'
          AND (mm.sub_account_id IS NULL OR mm.sub_account_id = c.sub_account_id)
          AND app.membership_grants(mm.id, 'docs.view'));
    GET DIAGNOSTICS v_m = ROW_COUNT;
    v_n := v_n + v_m;
  END IF;
  RETURN v_n;
END $function$;
