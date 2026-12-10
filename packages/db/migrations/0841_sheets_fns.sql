-- Sheets (docs/SHEETS.md): native spreadsheets. Same keys as docs: docs.view opens them, docs.edit creates, saves and
-- names versions, docs.delete moves them to the bin and deletes them for good. The docs feature gates both.

-- ── Catalog: the docs keys now cover sheets too ──────────────────────────────────────────────────────────────────
UPDATE public.permissions SET label = 'Open docs and sheets' WHERE key = 'docs.view';
--> statement-breakpoint
UPDATE public.permissions SET label = 'Write and edit docs and sheets' WHERE key = 'docs.edit';
--> statement-breakpoint
UPDATE public.permissions SET label = 'Delete docs and sheets' WHERE key = 'docs.delete';
--> statement-breakpoint

-- ── Sheets ───────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.sheets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.sheets FROM anon;
--> statement-breakpoint
CREATE POLICY sheets_select ON public.sheets FOR SELECT TO authenticated
  USING (app.can(sub_account_id, 'docs.view'));
--> statement-breakpoint
CREATE POLICY sheets_insert ON public.sheets FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'docs.edit') AND created_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY sheets_update ON public.sheets FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'docs.edit')) WITH CHECK (app.can(sub_account_id, 'docs.edit'));
--> statement-breakpoint
CREATE POLICY sheets_delete ON public.sheets FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'docs.delete'));
--> statement-breakpoint
-- The person saving is the last editor (whatever the app sends), and edited_at moves only when the title or the data
-- changed; a sheet never moves to another account or changes its creator; only docs.delete bins and restores it.
CREATE FUNCTION app.sheets_before_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.updated_by := coalesce(auth.uid(), NEW.created_by);
    NEW.edited_at := now();
    IF NEW.archived_at IS NOT NULL AND auth.uid() IS NOT NULL AND NOT app.can(NEW.sub_account_id, 'docs.delete') THEN
      RAISE EXCEPTION 'Only people who can delete sheets can bin them' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.sub_account_id <> OLD.sub_account_id OR NEW.agency_id <> OLD.agency_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'A sheet keeps its account and creator' USING ERRCODE = '42501';
  END IF;
  IF NEW.archived_at IS DISTINCT FROM OLD.archived_at AND auth.uid() IS NOT NULL AND NOT app.can(NEW.sub_account_id, 'docs.delete') THEN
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
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sheets_before_write() FROM public;
--> statement-breakpoint
CREATE TRIGGER sheets_before_write BEFORE INSERT OR UPDATE ON public.sheets FOR EACH ROW EXECUTE FUNCTION app.sheets_before_write();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.sheets FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.sheets FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- ── Versions ─────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.sheet_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.sheet_versions FROM anon;
--> statement-breakpoint
CREATE POLICY sheet_versions_select ON public.sheet_versions FOR SELECT TO authenticated
  USING (app.can(sub_account_id, 'docs.view'));
--> statement-breakpoint
CREATE POLICY sheet_versions_insert ON public.sheet_versions FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'docs.edit') AND created_by = (SELECT auth.uid()));
--> statement-breakpoint
-- The latest snapshot follows its editor until the next 10-minute window; only their own.
CREATE POLICY sheet_versions_update ON public.sheet_versions FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'docs.edit') AND created_by = (SELECT auth.uid()))
  WITH CHECK (app.can(sub_account_id, 'docs.edit') AND created_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY sheet_versions_delete ON public.sheet_versions FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'docs.delete'));
--> statement-breakpoint
-- A snapshot stays with its sheet; only its content, label and time follow.
CREATE FUNCTION app.sheet_versions_before_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.sheet_id <> OLD.sheet_id OR NEW.sub_account_id <> OLD.sub_account_id OR NEW.agency_id <> OLD.agency_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'A version stays with its sheet' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sheet_versions_before_update() FROM public;
--> statement-breakpoint
CREATE TRIGGER sheet_versions_before_update BEFORE UPDATE ON public.sheet_versions FOR EACH ROW EXECUTE FUNCTION app.sheet_versions_before_update();
--> statement-breakpoint
-- Keep the newest 100 snapshots of a sheet (runs as the definer: editors can't delete history themselves).
CREATE FUNCTION app.sheet_versions_prune() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.sheet_versions v
  WHERE v.sheet_id = NEW.sheet_id
    AND v.id IN (SELECT x.id FROM public.sheet_versions x WHERE x.sheet_id = NEW.sheet_id ORDER BY x.created_at DESC, x.id DESC OFFSET 100);
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sheet_versions_prune() FROM public;
--> statement-breakpoint
CREATE TRIGGER sheet_versions_prune AFTER INSERT ON public.sheet_versions FOR EACH ROW EXECUTE FUNCTION app.sheet_versions_prune();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.sheet_versions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- Not on UPDATE: the latest snapshot follows every autosave (the sheet's own audit row already records it).
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.sheet_versions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
