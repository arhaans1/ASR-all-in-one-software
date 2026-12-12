-- Nested folders on the Automations page (GHL's workflow folders). workflows.folder (the folder's name) stays and is kept
-- in step with workflows.folder_id here, so everything that files a workflow by name keeps working: lead scoring rules,
-- funnel copies and templates (a copy from another account lands in the top-level folder of that name, made if missing).

ALTER TABLE public.workflow_folders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_folders_select ON public.workflow_folders FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'automations'));
--> statement-breakpoint
CREATE POLICY workflow_folders_write ON public.workflow_folders FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.workflow_folders FROM anon;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.workflow_folders FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.workflow_folders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- A folder can't go inside itself or one of its own subfolders, and folders nest 5 deep at most.
CREATE FUNCTION app.workflow_folder_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_up int; v_down int;
BEGIN
  IF NEW.parent_id IS NULL THEN v_up := 0;
  ELSE
    WITH RECURSIVE up AS (
      SELECT f.id, f.parent_id, 1 AS n FROM public.workflow_folders f WHERE f.id = NEW.parent_id AND f.sub_account_id = NEW.sub_account_id
      UNION ALL
      SELECT f.id, f.parent_id, up.n + 1 FROM public.workflow_folders f JOIN up ON f.id = up.parent_id WHERE up.n < 20
    )
    SELECT CASE WHEN bool_or(up.id = NEW.id) THEN -1 ELSE coalesce(max(up.n), 0) END INTO v_up FROM up;
    IF v_up = -1 THEN RAISE EXCEPTION 'a folder can''t go inside itself or one of its own folders' USING ERRCODE = '22023'; END IF;
  END IF;
  v_down := 0;
  IF TG_OP = 'UPDATE' THEN
    WITH RECURSIVE down AS (
      SELECT f.id, 1 AS n FROM public.workflow_folders f WHERE f.parent_id = NEW.id
      UNION ALL
      SELECT f.id, down.n + 1 FROM public.workflow_folders f JOIN down ON f.parent_id = down.id WHERE down.n < 20
    )
    SELECT coalesce(max(n), 0) INTO v_down FROM down;
  END IF;
  IF v_up + 1 + v_down > 5 THEN RAISE EXCEPTION 'folders go 5 levels deep at most' USING ERRCODE = '22023'; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_folder_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER check_parent BEFORE INSERT OR UPDATE OF parent_id ON public.workflow_folders FOR EACH ROW EXECUTE FUNCTION app.workflow_folder_check();
--> statement-breakpoint

-- The folder a name means in an account: the top-level folder of that name (else one deeper), made at the top if missing.
CREATE FUNCTION app.workflow_folder_by_name(p_agency_id uuid, p_sub_account_id uuid, p_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text := left(btrim(coalesce(p_name, '')), 40); v_id uuid;
BEGIN
  IF v_name = '' THEN RETURN NULL; END IF;
  SELECT f.id INTO v_id FROM public.workflow_folders f
  WHERE f.sub_account_id = p_sub_account_id AND lower(f.name) = lower(v_name)
  ORDER BY f.parent_id IS NULL DESC, f.created_at, f.id LIMIT 1;
  IF v_id IS NULL THEN
    INSERT INTO public.workflow_folders (agency_id, sub_account_id, name, created_by)
    VALUES (p_agency_id, p_sub_account_id, v_name, auth.uid()) ON CONFLICT DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT f.id INTO v_id FROM public.workflow_folders f
      WHERE f.sub_account_id = p_sub_account_id AND f.parent_id IS NULL AND lower(f.name) = lower(v_name);
    END IF;
  END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_folder_by_name(uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- Keeps workflows.folder (the name) and workflows.folder_id together. A folder id from another account (a template's or
-- a copied funnel's) is dropped and the name decides; a name on its own picks or makes the folder.
CREATE FUNCTION app.workflow_folder_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text; v_id_changed boolean; v_label_changed boolean;
BEGIN
  v_id_changed := TG_OP = 'INSERT' OR NEW.folder_id IS DISTINCT FROM OLD.folder_id;
  v_label_changed := TG_OP = 'INSERT' OR NEW.folder IS DISTINCT FROM OLD.folder;
  IF NOT v_id_changed AND NOT v_label_changed THEN RETURN NEW; END IF;
  IF NEW.folder_id IS NOT NULL THEN
    SELECT f.name INTO v_name FROM public.workflow_folders f WHERE f.id = NEW.folder_id AND f.sub_account_id = NEW.sub_account_id;
    IF v_name IS NULL THEN
      NEW.folder_id := NULL;
      v_id_changed := false;
    ELSIF v_id_changed OR NEW.folder IS NOT DISTINCT FROM v_name THEN
      -- Moved into a folder, or its folder was renamed.
      NEW.folder := v_name;
      RETURN NEW;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND v_id_changed AND NOT v_label_changed THEN
    -- Taken out of its folder.
    NEW.folder := NULL;
    RETURN NEW;
  END IF;
  NEW.folder_id := app.workflow_folder_by_name(NEW.agency_id, NEW.sub_account_id, NEW.folder);
  NEW.folder := (SELECT f.name FROM public.workflow_folders f WHERE f.id = NEW.folder_id);
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_folder_sync() FROM public, anon, authenticated;
--> statement-breakpoint

-- Existing folder names become top-level folders (names that differ only in case share one), without touching the
-- automations' "updated" dates.
INSERT INTO public.workflow_folders (agency_id, sub_account_id, name, created_at)
SELECT DISTINCT ON (w.sub_account_id, lower(btrim(w.folder))) w.agency_id, w.sub_account_id, left(btrim(w.folder), 40), w.created_at
FROM public.workflows w
WHERE btrim(coalesce(w.folder, '')) <> ''
ORDER BY w.sub_account_id, lower(btrim(w.folder)), w.created_at
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE public.workflows DISABLE TRIGGER set_updated_at;
--> statement-breakpoint
UPDATE public.workflows w SET folder_id = f.id, folder = f.name
FROM public.workflow_folders f
WHERE w.folder_id IS NULL AND f.sub_account_id = w.sub_account_id AND f.parent_id IS NULL AND lower(f.name) = lower(btrim(w.folder));
--> statement-breakpoint
ALTER TABLE public.workflows ENABLE TRIGGER set_updated_at;
--> statement-breakpoint

CREATE TRIGGER folder_sync BEFORE INSERT OR UPDATE OF folder, folder_id ON public.workflows FOR EACH ROW EXECUTE FUNCTION app.workflow_folder_sync();
--> statement-breakpoint

-- A renamed folder renames the folder its automations show.
CREATE FUNCTION app.workflow_folder_renamed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.workflows SET folder = NEW.name WHERE folder_id = NEW.id AND sub_account_id = NEW.sub_account_id;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_folder_renamed() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER renamed AFTER UPDATE OF name ON public.workflow_folders FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION app.workflow_folder_renamed();
--> statement-breakpoint

-- Templates: pushing an update never moves an account's automation to another folder by id (ids differ per account);
-- the folder's name still travels. Leaving folder_id out also keeps earlier copies' change checks as they were.
CREATE OR REPLACE FUNCTION app.snapshot_fixed_columns(p_table text) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['id', 'agency_id', 'sub_account_id', 'created_at', 'updated_at', 'created_by'] || CASE p_table
    WHEN 'custom_field_definitions' THEN ARRAY['key', 'group_id', 'folder', 'position', 'is_system', 'read_only']
    WHEN 'custom_values' THEN ARRAY['key', 'folder']
    WHEN 'forms' THEN ARRAY['status']
    WHEN 'pages' THEN ARRAY['slug', 'published_content', 'published_at']
    WHEN 'workflows' THEN ARRAY['status', 'date_checked_on', 'inbound_key', 'inbound_sample', 'inbound_at', 'folder_id']
    WHEN 'funnels' THEN ARRAY['name', 'status', 'published_at', 'checklist']
    ELSE ARRAY[]::text[] END;
$$;
