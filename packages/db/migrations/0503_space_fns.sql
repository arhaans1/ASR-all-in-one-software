-- Space (docs/ONBOARDING-REVAMP.md §4): the client account's files, Google Drive style, built on the media library.
-- Nested folders (media_folders), two more library folders (Coach images, Case studies), PDFs, and the client's
-- access: people with Client onboarding see and add files in the Space folders and manage what they added. The team
-- keeps the whole library through app.media_can, as before. Replaces the narrow onboarding-only path of 0284.

-- ── Who may open Space ──────────────────────────────────────────────────────────────────────────────────────────
-- The library folders Space shows (everything but the team's Emails, Social and Other).
CREATE FUNCTION app.space_folder(p_folder text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_folder IN ('brand', 'coach_images', 'testimonials', 'case_studies', 'image_ads', 'lms_banners', 'product_boxes');
$$;
--> statement-breakpoint
-- The client's side of Space: Client onboarding. (The team reaches every folder through app.media_can.)
CREATE FUNCTION app.space_can(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_sub_account_id IS NOT NULL AND app.has_module(p_sub_account_id, 'onboarding');
$$;
--> statement-breakpoint
-- May this person add a file at this Storage path ("<account>/<Space folder>/<file>")? Replaces onboarding_upload_can.
CREATE FUNCTION app.space_upload_can(p_name text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT app.media_path_sub(p_name) IS NOT NULL
    AND app.space_folder(split_part(p_name, '/', 2))
    AND split_part(p_name, '/', 3) <> '' AND split_part(p_name, '/', 4) = ''
    AND app.space_can(app.media_path_sub(p_name));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.space_folder(text), app.space_can(uuid), app.space_upload_can(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.space_folder(text), app.space_can(uuid), app.space_upload_can(text) TO authenticated;
--> statement-breakpoint

-- ── Folders ─────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.media_folders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.media_folders FROM anon;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.media_folders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.media_folders FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE POLICY media_folders_select ON public.media_folders FOR SELECT TO authenticated
  USING (app.media_can(sub_account_id) OR (app.space_can(sub_account_id) AND app.space_folder(folder)));
--> statement-breakpoint
CREATE POLICY media_folders_insert ON public.media_folders FOR INSERT TO authenticated
  WITH CHECK (created_by = (SELECT auth.uid()) AND (app.media_can(sub_account_id) OR (app.space_can(sub_account_id) AND app.space_folder(folder))));
--> statement-breakpoint
-- The team changes any folder; the client only the ones they made.
CREATE POLICY media_folders_update ON public.media_folders FOR UPDATE TO authenticated
  USING (app.media_can(sub_account_id) OR (app.space_can(sub_account_id) AND app.space_folder(folder) AND created_by = (SELECT auth.uid())))
  WITH CHECK (app.media_can(sub_account_id) OR (app.space_can(sub_account_id) AND app.space_folder(folder) AND created_by = (SELECT auth.uid())));
--> statement-breakpoint
CREATE POLICY media_folders_delete ON public.media_folders FOR DELETE TO authenticated
  USING (app.media_can(sub_account_id) OR (app.space_can(sub_account_id) AND app.space_folder(folder) AND created_by = (SELECT auth.uid())));
--> statement-breakpoint

-- A folder sits in its parent's library folder, never inside itself; a file sits in a folder of its own library folder.
CREATE FUNCTION app.media_folder_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_folder text;
BEGIN
  IF TG_TABLE_NAME = 'media_folders' THEN
    IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;
    SELECT f.folder INTO v_folder FROM public.media_folders f WHERE f.id = NEW.parent_id AND f.sub_account_id = NEW.sub_account_id;
    IF v_folder IS DISTINCT FROM NEW.folder THEN
      RAISE EXCEPTION 'A folder must sit in its parent''s library folder' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'UPDATE' AND EXISTS (
      WITH RECURSIVE up(id, parent_id) AS (
        SELECT f.id, f.parent_id FROM public.media_folders f WHERE f.id = NEW.parent_id
        UNION ALL
        SELECT f.id, f.parent_id FROM public.media_folders f JOIN up ON f.id = up.parent_id
      )
      SELECT 1 FROM up WHERE up.id = NEW.id
    ) THEN
      RAISE EXCEPTION 'A folder can''t go inside itself' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.folder_id IS NULL THEN RETURN NEW; END IF;
  SELECT f.folder INTO v_folder FROM public.media_folders f WHERE f.id = NEW.folder_id AND f.sub_account_id = NEW.sub_account_id;
  IF v_folder IS DISTINCT FROM NEW.folder THEN
    RAISE EXCEPTION 'A file must sit in a folder of its library folder' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.media_folder_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER media_folder_check BEFORE INSERT OR UPDATE OF parent_id, folder ON public.media_folders FOR EACH ROW EXECUTE FUNCTION app.media_folder_check();
--> statement-breakpoint
CREATE TRIGGER media_folder_check BEFORE INSERT OR UPDATE OF folder_id, folder ON public.media_assets FOR EACH ROW EXECUTE FUNCTION app.media_folder_check();
--> statement-breakpoint

-- People change these columns of a file (0111); now also the folder inside its library folder.
GRANT UPDATE (folder_id) ON public.media_assets TO authenticated;
--> statement-breakpoint

-- ── Files: the client's side ────────────────────────────────────────────────────────────────────────────────────
DROP POLICY media_assets_onboarding_select ON public.media_assets;
--> statement-breakpoint
DROP POLICY media_assets_onboarding_insert ON public.media_assets;
--> statement-breakpoint
DROP POLICY media_assets_onboarding_update ON public.media_assets;
--> statement-breakpoint
-- The client sees every file in the Space folders (the team's deliverables too: ads, banners, product boxes). People
-- with Projects keep seeing them, as the onboarding policy allowed.
CREATE POLICY media_assets_space_select ON public.media_assets FOR SELECT TO authenticated
  USING (app.space_folder(folder) AND (app.space_can(sub_account_id) OR app.has_module(sub_account_id, 'projects')));
--> statement-breakpoint
CREATE POLICY media_assets_space_insert ON public.media_assets FOR INSERT TO authenticated
  WITH CHECK (app.space_folder(folder) AND split_part(path, '/', 2) = folder AND app.space_can(sub_account_id)
    AND created_by = (SELECT auth.uid())
    AND NOT generated AND job_id IS NULL AND role IS NULL AND quality IS NULL AND draft_path IS NULL AND deleted_at IS NULL
    AND funnel_id IS NULL);
--> statement-breakpoint
-- Rename, move between Space folders and archive: only files they added.
CREATE POLICY media_assets_space_update ON public.media_assets FOR UPDATE TO authenticated
  USING (app.space_folder(folder) AND app.space_can(sub_account_id) AND created_by = (SELECT auth.uid()))
  WITH CHECK (app.space_folder(folder) AND app.space_can(sub_account_id) AND created_by = (SELECT auth.uid()) AND funnel_id IS NULL);
--> statement-breakpoint

-- ── Storage ─────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'objects') THEN
    RAISE NOTICE 'storage schema not present; skipping Space storage policies';
    RETURN;
  END IF;
  DROP POLICY IF EXISTS media_onboarding_select ON storage.objects;
  DROP POLICY IF EXISTS media_onboarding_insert ON storage.objects;
  CREATE POLICY media_space_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'media' AND app.space_upload_can(name));
  CREATE POLICY media_space_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'media' AND app.space_upload_can(name));
  -- PDFs (case studies, brand guides) join images and MP4 / MOV videos. Still no SVG or office files: the bucket is
  -- public and those can carry scripts or macros.
  UPDATE storage.buckets
    SET allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime', 'application/pdf']
  WHERE id = 'media';
END;
$$;
--> statement-breakpoint
DROP FUNCTION app.onboarding_upload_can(text);
--> statement-breakpoint

-- ── Existing files ──────────────────────────────────────────────────────────────────────────────────────────────
-- Photos of the coach from the onboarding form go to Coach images (the file stays where it is in Storage).
UPDATE public.media_assets SET folder = 'coach_images'
WHERE folder = 'brand' AND 'onboarding' = ANY (tags) AND 'photo' = ANY (tags);
