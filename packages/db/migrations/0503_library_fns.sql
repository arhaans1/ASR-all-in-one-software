-- Library (docs/ONBOARDING-REVAMP.md §4, §9): one drive per client account. Folders (media_folders), the agency's
-- Library folder template (agency_delivery, Client delivery settings), fixed folders from it, custom folders, a private
-- bucket for documents, auto-filing, and one access rule for the team and the client (app.library_can). Replaces the
-- narrow onboarding-only policies of 0284.

-- ── Catalog: who sets up client delivery ────────────────────────────────────────────────────────────────────────
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('client_delivery.manage', 'client_delivery', 'agency', 'Client delivery setup (funnel types, onboarding, Library folders)', false, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, g.permission_key FROM (VALUES
  ('agency_owner', 'client_delivery.manage'), ('agency_admin', 'client_delivery.manage')
) AS g(role_key, permission_key) JOIN public.roles r ON r.key = g.role_key AND r.is_system AND r.agency_id IS NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE public.permissions SET label = CASE key WHEN 'media.view' THEN 'Open the Library' WHEN 'media.upload' THEN 'Upload to the Library' ELSE 'Delete from the Library' END
WHERE key IN ('media.view', 'media.upload', 'media.delete');
--> statement-breakpoint

-- ── Who may use the Library ─────────────────────────────────────────────────────────────────────────────────────
-- Everyone the media library opened before, people with Media (media.view), and the client's people with Client
-- onboarding. Inside it everyone views, uploads and manages folders; fixed folders keep their own rules (below).
CREATE FUNCTION app.library_can(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_sub_account_id IS NOT NULL
    AND (app.media_can(p_sub_account_id) OR app.has_module(p_sub_account_id, 'media') OR app.has_module(p_sub_account_id, 'onboarding'));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_can(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.library_can(uuid) TO authenticated;
--> statement-breakpoint

-- ── The agency's template ───────────────────────────────────────────────────────────────────────────────────────
-- Two levels (tabs and their inner folders); keys and names unique per level; categories from the media list; one
-- funnels tab at most.
CREATE FUNCTION app.library_template_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_tab jsonb; v_child jsonb; v_keys text[] := '{}'; v_names text[] := '{}'; v_ckeys text[]; v_cnames text[]; v_funnels int := 0; v_cat text;
BEGIN
  IF jsonb_array_length(NEW.library_folders) > 30 THEN RAISE EXCEPTION 'up to 30 top-level folders' USING ERRCODE = '22023'; END IF;
  FOR v_tab IN SELECT * FROM jsonb_array_elements(NEW.library_folders) LOOP
    IF jsonb_typeof(v_tab) <> 'object' OR coalesce(v_tab->>'key', '') !~ '^[a-z0-9_]{1,40}$'
      OR length(btrim(coalesce(v_tab->>'name', ''))) NOT BETWEEN 1 AND 80 OR strpos(v_tab->>'name', '/') > 0 THEN
      RAISE EXCEPTION 'each folder needs a name (no "/") and a key of lower-case letters, digits and _' USING ERRCODE = '22023';
    END IF;
    IF v_tab->>'key' = ANY (v_keys) OR lower(btrim(v_tab->>'name')) = ANY (v_names) THEN
      RAISE EXCEPTION 'two top-level folders share the name or key "%"', v_tab->>'name' USING ERRCODE = '22023';
    END IF;
    v_keys := v_keys || (v_tab->>'key'); v_names := v_names || lower(btrim(v_tab->>'name'));
    IF (v_tab->>'funnels')::boolean IS TRUE THEN v_funnels := v_funnels + 1; END IF;
    FOR v_cat IN SELECT jsonb_array_elements_text(coalesce(v_tab->'files', '[]')) LOOP
      IF v_cat NOT IN ('brand', 'coach_images', 'testimonials', 'case_studies', 'product_boxes', 'lms_banners', 'image_ads', 'emails', 'social', 'other') THEN
        RAISE EXCEPTION 'unknown file category %', v_cat USING ERRCODE = '22023';
      END IF;
    END LOOP;
    v_ckeys := '{}'; v_cnames := '{}';
    IF jsonb_array_length(coalesce(v_tab->'children', '[]')) > 30 THEN RAISE EXCEPTION 'up to 30 folders inside a folder' USING ERRCODE = '22023'; END IF;
    FOR v_child IN SELECT * FROM jsonb_array_elements(coalesce(v_tab->'children', '[]')) LOOP
      IF jsonb_typeof(v_child) <> 'object' OR coalesce(v_child->>'key', '') !~ '^[a-z0-9_]{1,40}$'
        OR length(btrim(coalesce(v_child->>'name', ''))) NOT BETWEEN 1 AND 80 OR strpos(v_child->>'name', '/') > 0 THEN
        RAISE EXCEPTION 'each folder needs a name (no "/") and a key of lower-case letters, digits and _' USING ERRCODE = '22023';
      END IF;
      IF v_child ? 'children' AND jsonb_array_length(v_child->'children') > 0 THEN
        RAISE EXCEPTION 'the template has two levels: folders and the folders inside them' USING ERRCODE = '22023';
      END IF;
      IF v_child->>'key' = ANY (v_ckeys) OR lower(btrim(v_child->>'name')) = ANY (v_cnames) THEN
        RAISE EXCEPTION 'two folders in "%" share the name or key "%"', v_tab->>'name', v_child->>'name' USING ERRCODE = '22023';
      END IF;
      v_ckeys := v_ckeys || (v_child->>'key'); v_cnames := v_cnames || lower(btrim(v_child->>'name'));
      FOR v_cat IN SELECT jsonb_array_elements_text(coalesce(v_child->'files', '[]')) LOOP
        IF v_cat NOT IN ('brand', 'coach_images', 'testimonials', 'case_studies', 'product_boxes', 'lms_banners', 'image_ads', 'emails', 'social', 'other') THEN
          RAISE EXCEPTION 'unknown file category %', v_cat USING ERRCODE = '22023';
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  IF v_funnels > 1 THEN RAISE EXCEPTION 'only one folder can hold the funnels' USING ERRCODE = '22023'; END IF;
  NEW.updated_by := coalesce(auth.uid(), NEW.updated_by);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_template_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER library_template_check BEFORE INSERT OR UPDATE ON public.agency_delivery FOR EACH ROW EXECUTE FUNCTION app.library_template_check();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_delivery FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.agency_delivery FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.agency_delivery ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.agency_delivery FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.agency_delivery TO authenticated;
--> statement-breakpoint
GRANT UPDATE (starter, library_folders) ON public.agency_delivery TO authenticated;
--> statement-breakpoint
CREATE POLICY agency_delivery_select ON public.agency_delivery FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY agency_delivery_insert ON public.agency_delivery FOR INSERT TO authenticated WITH CHECK (app.can_agency(agency_id, 'client_delivery.manage'));
--> statement-breakpoint
CREATE POLICY agency_delivery_update ON public.agency_delivery FOR UPDATE TO authenticated
  USING (app.can_agency(agency_id, 'client_delivery.manage')) WITH CHECK (app.can_agency(agency_id, 'client_delivery.manage'));
--> statement-breakpoint

-- ── Folders ─────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.media_folders ADD CONSTRAINT media_folders_funnel_fk FOREIGN KEY (funnel_id) REFERENCES public.funnels(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE public.media_folders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.media_folders FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON public.media_folders TO authenticated;
--> statement-breakpoint
GRANT UPDATE (parent_id, name, position, hidden) ON public.media_folders TO authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.media_folders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.media_folders FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE POLICY media_folders_select ON public.media_folders FOR SELECT TO authenticated USING (app.library_can(sub_account_id));
--> statement-breakpoint
-- People add custom folders only; fixed and funnel folders come from the template functions below.
CREATE POLICY media_folders_insert ON public.media_folders FOR INSERT TO authenticated
  WITH CHECK (app.library_can(sub_account_id) AND created_by = (SELECT auth.uid()) AND system_key IS NULL AND funnel_id IS NULL AND NOT hidden);
--> statement-breakpoint
CREATE POLICY media_folders_update ON public.media_folders FOR UPDATE TO authenticated
  USING (app.library_can(sub_account_id)) WITH CHECK (app.library_can(sub_account_id));
--> statement-breakpoint
CREATE POLICY media_folders_delete ON public.media_folders FOR DELETE TO authenticated
  USING (app.library_can(sub_account_id) AND system_key IS NULL);
--> statement-breakpoint

-- Fixed folders stay where they are; only agency people rename or hide them. Nothing goes inside itself. The template
-- functions set app.library_system = 'on' to move past these rules.
CREATE FUNCTION app.media_folder_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF coalesce(current_setting('app.library_system', true), '') = 'on' THEN RETURN NEW; END IF;
  IF OLD.system_key IS NOT NULL THEN
    IF NEW.parent_id IS DISTINCT FROM OLD.parent_id THEN
      RAISE EXCEPTION 'this is one of the agency''s fixed folders, so it can''t be moved' USING ERRCODE = '42501';
    END IF;
    IF (NEW.name IS DISTINCT FROM OLD.name OR NEW.hidden IS DISTINCT FROM OLD.hidden) AND NOT app.is_agency_member(OLD.agency_id) THEN
      RAISE EXCEPTION 'only the agency can rename or hide its fixed folders' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.hidden IS DISTINCT FROM OLD.hidden AND NOT app.is_agency_member(OLD.agency_id) THEN
    RAISE EXCEPTION 'only the agency can hide folders' USING ERRCODE = '42501';
  END IF;
  IF NEW.parent_id IS DISTINCT FROM OLD.parent_id AND NEW.parent_id IS NOT NULL AND EXISTS (
    WITH RECURSIVE up(id, parent_id) AS (
      SELECT f.id, f.parent_id FROM public.media_folders f WHERE f.id = NEW.parent_id
      UNION ALL
      SELECT f.id, f.parent_id FROM public.media_folders f JOIN up ON f.id = up.parent_id
    )
    SELECT 1 FROM up WHERE up.id = NEW.id
  ) THEN
    RAISE EXCEPTION 'a folder can''t go inside itself' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.media_folder_guard() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER media_folder_guard BEFORE UPDATE ON public.media_folders FOR EACH ROW EXECUTE FUNCTION app.media_folder_guard();
--> statement-breakpoint

-- Only empty folders are deleted, so nothing is lost by accident (archived files in it go to Unfiled). Skipped when the
-- whole client account goes.
CREATE FUNCTION app.media_folder_before_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = OLD.sub_account_id) THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM public.media_folders f WHERE f.parent_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.media_assets a WHERE a.folder_id = OLD.id AND a.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'empty the folder first: move or delete what''s inside it' USING ERRCODE = '23503';
  END IF;
  UPDATE public.media_assets SET folder_id = NULL WHERE folder_id = OLD.id;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.media_folder_before_delete() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER media_folder_before_delete BEFORE DELETE ON public.media_folders FOR EACH ROW EXECUTE FUNCTION app.media_folder_before_delete();
--> statement-breakpoint

-- A free name among a folder's siblings: "Name", then "Name (2)", ...
CREATE FUNCTION app.library_free_name(p_sub_account_id uuid, p_parent_id uuid, p_name text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_base text := left(btrim(replace(p_name, '/', '-')), 72); v_try text := v_base; v_n int := 1;
BEGIN
  IF v_base = '' THEN v_base := 'Folder'; v_try := v_base; END IF;
  WHILE EXISTS (SELECT 1 FROM public.media_folders f WHERE f.sub_account_id = p_sub_account_id
                 AND f.parent_id IS NOT DISTINCT FROM p_parent_id AND lower(f.name) = lower(v_try)) LOOP
    v_n := v_n + 1; v_try := v_base || ' (' || v_n || ')';
  END LOOP;
  RETURN v_try;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_free_name(uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- The funnel's folder inside the template's funnels tab (made when missing). Null when the account has no such tab.
CREATE FUNCTION app.library_funnel_folder(p_sub_account_id uuid, p_funnel_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_tab public.media_folders%ROWTYPE; v_id uuid; v_name text; v_key text;
BEGIN
  SELECT f.id INTO v_id FROM public.media_folders f WHERE f.sub_account_id = p_sub_account_id AND f.funnel_id = p_funnel_id ORDER BY f.created_at LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT t->>'key' INTO v_key FROM public.sub_accounts s JOIN public.agency_delivery d ON d.agency_id = s.agency_id,
    jsonb_array_elements(d.library_folders) t WHERE s.id = p_sub_account_id AND (t->>'funnels')::boolean IS TRUE LIMIT 1;
  IF v_key IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO v_tab FROM public.media_folders f WHERE f.sub_account_id = p_sub_account_id AND f.system_key = v_key;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT fu.name INTO v_name FROM public.funnels fu WHERE fu.id = p_funnel_id AND fu.sub_account_id = p_sub_account_id;
  IF v_name IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.media_folders (agency_id, sub_account_id, parent_id, name, funnel_id)
  VALUES (v_tab.agency_id, p_sub_account_id, v_tab.id, app.library_free_name(p_sub_account_id, v_tab.id, v_name), p_funnel_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_funnel_folder(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- Adds the agency template's folders an account is missing. Never removes, renames or moves anything: a same-named
-- folder in the right place is adopted as the fixed one.
CREATE FUNCTION app.library_apply_template(p_sub_account_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s public.sub_accounts%ROWTYPE; v_tab jsonb; v_child jsonb; v_tab_id uuid; v_id uuid; v_pos int := 0; v_cpos int; v_fu record;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM set_config('app.library_system', 'on', true);
  FOR v_tab IN SELECT t FROM public.agency_delivery d, jsonb_array_elements(d.library_folders) t WHERE d.agency_id = s.agency_id LOOP
    v_pos := v_pos + 10;
    SELECT id INTO v_tab_id FROM public.media_folders WHERE sub_account_id = s.id AND system_key = v_tab->>'key';
    IF v_tab_id IS NULL THEN
      UPDATE public.media_folders SET system_key = v_tab->>'key'
      WHERE sub_account_id = s.id AND parent_id IS NULL AND system_key IS NULL AND lower(name) = lower(btrim(v_tab->>'name'))
      RETURNING id INTO v_tab_id;
    END IF;
    IF v_tab_id IS NULL THEN
      INSERT INTO public.media_folders (agency_id, sub_account_id, name, system_key, position)
      VALUES (s.agency_id, s.id, app.library_free_name(s.id, NULL, v_tab->>'name'), v_tab->>'key', v_pos)
      RETURNING id INTO v_tab_id;
    END IF;
    v_cpos := 0;
    FOR v_child IN SELECT * FROM jsonb_array_elements(coalesce(v_tab->'children', '[]')) LOOP
      v_cpos := v_cpos + 10;
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.media_folders WHERE sub_account_id = s.id AND system_key = (v_tab->>'key') || '/' || (v_child->>'key'));
      v_id := NULL;
      UPDATE public.media_folders SET system_key = (v_tab->>'key') || '/' || (v_child->>'key')
      WHERE sub_account_id = s.id AND parent_id = v_tab_id AND system_key IS NULL AND lower(name) = lower(btrim(v_child->>'name'))
      RETURNING id INTO v_id;
      IF v_id IS NULL THEN
        INSERT INTO public.media_folders (agency_id, sub_account_id, parent_id, name, system_key, position)
        VALUES (s.agency_id, s.id, v_tab_id, app.library_free_name(s.id, v_tab_id, v_child->>'name'), (v_tab->>'key') || '/' || (v_child->>'key'), v_cpos);
      END IF;
    END LOOP;
    IF (v_tab->>'funnels')::boolean IS TRUE THEN
      FOR v_fu IN SELECT id FROM public.funnels WHERE sub_account_id = s.id ORDER BY created_at LOOP
        PERFORM app.library_funnel_folder(s.id, v_fu.id);
      END LOOP;
    END IF;
  END LOOP;
  PERFORM set_config('app.library_system', '', true);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_apply_template(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- "Apply to existing accounts" (Client delivery): adds missing folders to every live client account of the agency.
CREATE FUNCTION app.library_apply_template_all(p_agency_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub record; v_n int := 0;
BEGIN
  IF NOT app.can_agency(p_agency_id, 'client_delivery.manage') THEN
    RAISE EXCEPTION 'you don''t have permission to change client delivery' USING ERRCODE = '42501';
  END IF;
  FOR v_sub IN SELECT id FROM public.sub_accounts WHERE agency_id = p_agency_id AND deleted_at IS NULL LOOP
    PERFORM app.library_apply_template(v_sub.id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_apply_template_all(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.library_apply_template_all(uuid) TO authenticated;
--> statement-breakpoint

-- New client accounts get the template's folders; new funnels get their folder.
CREATE FUNCTION app.library_on_sub_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.library_apply_template(NEW.id);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_on_sub_account() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER library_folders AFTER INSERT ON public.sub_accounts FOR EACH ROW EXECUTE FUNCTION app.library_on_sub_account();
--> statement-breakpoint
CREATE FUNCTION app.library_on_funnel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.library_funnel_folder(NEW.sub_account_id, NEW.id);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_on_funnel() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER library_folder AFTER INSERT ON public.funnels FOR EACH ROW EXECUTE FUNCTION app.library_on_funnel();
--> statement-breakpoint

-- ── Files ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- The account's folder for a file's category (the template's "files"), else its funnel's folder.
CREATE FUNCTION app.library_auto_folder(p_sub_account_id uuid, p_category text, p_funnel_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_key text; v_id uuid;
BEGIN
  SELECT k INTO v_key FROM (
    SELECT t->>'key' AS k, t->'files' AS files, o FROM public.sub_accounts s JOIN public.agency_delivery d ON d.agency_id = s.agency_id,
      jsonb_array_elements(d.library_folders) WITH ORDINALITY AS x(t, o) WHERE s.id = p_sub_account_id
    UNION ALL
    SELECT (t->>'key') || '/' || (c->>'key'), c->'files', o * 100 + co FROM public.sub_accounts s JOIN public.agency_delivery d ON d.agency_id = s.agency_id,
      jsonb_array_elements(d.library_folders) WITH ORDINALITY AS x(t, o), jsonb_array_elements(coalesce(t->'children', '[]')) WITH ORDINALITY AS y(c, co)
    WHERE s.id = p_sub_account_id
  ) m WHERE coalesce(m.files, '[]') ? p_category ORDER BY o LIMIT 1;
  IF v_key IS NOT NULL THEN
    SELECT id INTO v_id FROM public.media_folders WHERE sub_account_id = p_sub_account_id AND system_key = v_key;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;
  IF p_funnel_id IS NOT NULL THEN RETURN app.library_funnel_folder(p_sub_account_id, p_funnel_id); END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_auto_folder(uuid, text, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
-- The category for a file a person puts in this folder (the template's first "files" entry for its fixed key, else
-- "other"), so a logo uploaded into Logos is found by the logo pickers.
CREATE FUNCTION app.library_folder_category(p_folder_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT m.files->>0 FROM public.media_folders f
    JOIN public.agency_delivery d ON d.agency_id = f.agency_id
    CROSS JOIN LATERAL (
      SELECT t->>'key' AS k, t->'files' AS files FROM jsonb_array_elements(d.library_folders) t
      UNION ALL
      SELECT (t->>'key') || '/' || (c->>'key'), c->'files' FROM jsonb_array_elements(d.library_folders) t, jsonb_array_elements(coalesce(t->'children', '[]')) c
    ) m
    WHERE f.id = p_folder_id AND m.k = f.system_key AND app.library_can(f.sub_account_id) AND jsonb_array_length(coalesce(m.files, '[]')) > 0
  ), 'other');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_folder_category(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.library_folder_category(uuid) TO authenticated;
--> statement-breakpoint
-- The account's folder that shows the onboarding answers (the template's "responses" tab), or null.
CREATE FUNCTION app.library_responses_folder(p_sub_account_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.id FROM public.media_folders f
  JOIN public.agency_delivery d ON d.agency_id = f.agency_id
  CROSS JOIN LATERAL jsonb_array_elements(d.library_folders) t
  WHERE f.sub_account_id = p_sub_account_id AND f.parent_id IS NULL AND f.system_key = t->>'key'
    AND (t->>'responses')::boolean IS TRUE AND app.library_can(p_sub_account_id)
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_responses_folder(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.library_responses_folder(uuid) TO authenticated;
--> statement-breakpoint
CREATE FUNCTION app.media_assets_auto_folder() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.folder_id IS NULL THEN NEW.folder_id := app.library_auto_folder(NEW.sub_account_id, NEW.folder, NEW.funnel_id); END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.media_assets_auto_folder() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER media_assets_auto_folder BEFORE INSERT ON public.media_assets FOR EACH ROW EXECUTE FUNCTION app.media_assets_auto_folder();
--> statement-breakpoint

-- People move files between folders (the other columns they change are granted in 0111).
GRANT UPDATE (folder_id) ON public.media_assets TO authenticated;
--> statement-breakpoint
DROP POLICY media_assets_onboarding_select ON public.media_assets;
--> statement-breakpoint
DROP POLICY media_assets_onboarding_insert ON public.media_assets;
--> statement-breakpoint
DROP POLICY media_assets_onboarding_update ON public.media_assets;
--> statement-breakpoint
-- These sit next to the media library's own policies (app.media_can; permissive, so either lets a row through).
CREATE POLICY media_assets_library_select ON public.media_assets FOR SELECT TO authenticated USING (app.library_can(sub_account_id));
--> statement-breakpoint
CREATE POLICY media_assets_library_insert ON public.media_assets FOR INSERT TO authenticated
  WITH CHECK (app.library_can(sub_account_id) AND created_by = (SELECT auth.uid())
    AND NOT generated AND job_id IS NULL AND role IS NULL AND quality IS NULL AND draft_path IS NULL AND deleted_at IS NULL);
--> statement-breakpoint
CREATE POLICY media_assets_library_update ON public.media_assets FOR UPDATE TO authenticated
  USING (app.library_can(sub_account_id)) WITH CHECK (app.library_can(sub_account_id));
--> statement-breakpoint

-- ── Storage ─────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'objects') THEN
    RAISE NOTICE 'storage schema not present; skipping Library storage';
    RETURN;
  END IF;
  -- Documents: a private bucket, read through short-lived signed links made with the person's session.
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('library', 'library', false, 52428800, ARRAY[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
  ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
  CREATE POLICY library_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'library' AND app.library_can(app.media_path_sub(name)));
  CREATE POLICY library_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'library' AND app.library_can(app.media_path_sub(name)));
  -- A document that fails the server's byte check is removed again.
  CREATE POLICY library_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'library' AND app.library_can(app.media_path_sub(name)));
  -- Images and videos stay in the public media bucket; everyone with Library access may add them.
  DROP POLICY IF EXISTS media_onboarding_select ON storage.objects;
  DROP POLICY IF EXISTS media_onboarding_insert ON storage.objects;
  CREATE POLICY media_library_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'media' AND app.library_can(app.media_path_sub(name)));
  CREATE POLICY media_library_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'media' AND app.library_can(app.media_path_sub(name)));
END;
$$;
--> statement-breakpoint
DROP FUNCTION app.onboarding_upload_can(text);
--> statement-breakpoint

-- ── Existing agencies and files ─────────────────────────────────────────────────────────────────────────────────
-- Every existing agency starts from the built-in "Coaching funnels agency" starter (packages/core/src/delivery-starter.ts),
-- so its accounts keep today's behaviour.
INSERT INTO public.agency_delivery (agency_id, starter, library_folders)
SELECT a.id, 'coaching_funnels', '[{"key":"ads","name":"01 Ads","children":[{"key":"image_ads","name":"Image Ads","files":["image_ads"]},{"key":"video_ads","name":"Video Ads"},{"key":"ad_copy","name":"Ad Copy"}]},{"key":"client_assets","name":"02 Client Assets","children":[{"key":"logos","name":"Logos","files":["brand"]},{"key":"coach_images","name":"Coach Images","files":["coach_images"]},{"key":"testimonials","name":"Testimonials","files":["testimonials"]},{"key":"case_studies","name":"Case Studies","files":["case_studies"]}]},{"key":"funnel","name":"03 Funnel","funnels":true},{"key":"community_assets","name":"04 Community Assets","children":[{"key":"lms_banners","name":"LMS Banners","files":["lms_banners"]},{"key":"product_boxes","name":"Product Boxes","files":["product_boxes"]}]},{"key":"strategy_copy","name":"05 Strategy and Copy"},{"key":"low_ticket_course","name":"06 Low Ticket Course","children":[{"key":"modules","name":"Modules"},{"key":"bonuses","name":"Bonuses"}]},{"key":"high_ticket_training","name":"07 High Ticket Sales Training"},{"key":"nurture","name":"08 Nurture","files":["emails"]},{"key":"onboarding","name":"09 Onboarding","responses":true}]'::jsonb FROM public.agencies a
ON CONFLICT (agency_id) DO NOTHING;
--> statement-breakpoint
SELECT app.library_apply_template(id) FROM public.sub_accounts;
--> statement-breakpoint
-- Photos of the coach from the onboarding form get their own category (Coach Images); the Storage path stays.
UPDATE public.media_assets SET folder = 'coach_images'
WHERE folder = 'brand' AND 'onboarding' = ANY (tags) AND 'photo' = ANY (tags);
--> statement-breakpoint
UPDATE public.media_assets SET folder_id = app.library_auto_folder(sub_account_id, folder, funnel_id) WHERE folder_id IS NULL;
