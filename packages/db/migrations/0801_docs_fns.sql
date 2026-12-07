-- Docs (docs/DOCS.md): native documents. docs.view opens them, docs.edit writes and saves versions, docs.delete moves
-- them to the bin and deletes them for good. Account owners and admins and every agency role get all three (delete is
-- sensitive, so agency staff don't); team members get Docs one person at a time, like any module.

-- ── Catalog (only the new keys: never a full reseed, so keys added by other migrations stay) ──────────────────────
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('docs.view', 'docs', 'sub_account', 'Open docs', false, false),
  ('docs.edit', 'docs', 'sub_account', 'Write and edit docs', false, false),
  ('docs.delete', 'docs', 'sub_account', 'Delete docs', true, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, g.permission_key FROM (VALUES
  ('agency_owner', 'docs.view'), ('agency_owner', 'docs.edit'), ('agency_owner', 'docs.delete'),
  ('agency_admin', 'docs.view'), ('agency_admin', 'docs.edit'), ('agency_admin', 'docs.delete'),
  ('agency_manager', 'docs.view'), ('agency_manager', 'docs.edit'), ('agency_manager', 'docs.delete'),
  ('agency_staff', 'docs.view'), ('agency_staff', 'docs.edit'),
  ('sub_owner', 'docs.view'), ('sub_owner', 'docs.edit'), ('sub_owner', 'docs.delete'),
  ('sub_admin', 'docs.view'), ('sub_admin', 'docs.edit'), ('sub_admin', 'docs.delete')
) AS g(role_key, permission_key) JOIN public.roles r ON r.key = g.role_key AND r.is_system AND r.agency_id IS NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO public.features (key, label, gates, default_state) VALUES ('docs', 'Docs', 'docs', 'enabled')
ON CONFLICT (key) DO UPDATE SET label = excluded.label, gates = excluded.gates, default_state = excluded.default_state;
--> statement-breakpoint

-- ── Docs ─────────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.docs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.docs FROM anon;
--> statement-breakpoint
CREATE POLICY docs_select ON public.docs FOR SELECT TO authenticated
  USING (app.can(sub_account_id, 'docs.view'));
--> statement-breakpoint
CREATE POLICY docs_insert ON public.docs FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'docs.edit') AND created_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY docs_update ON public.docs FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'docs.edit')) WITH CHECK (app.can(sub_account_id, 'docs.edit'));
--> statement-breakpoint
CREATE POLICY docs_delete ON public.docs FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'docs.delete'));
--> statement-breakpoint
-- The person saving is the last editor (whatever the app sends); a doc never moves to another account or changes its
-- creator; only docs.delete moves it to the bin and back.
CREATE FUNCTION app.docs_before_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.updated_by := coalesce(auth.uid(), NEW.created_by);
    IF NEW.archived_at IS NOT NULL AND auth.uid() IS NOT NULL AND NOT app.can(NEW.sub_account_id, 'docs.delete') THEN
      RAISE EXCEPTION 'Only people who can delete docs can bin them' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.sub_account_id <> OLD.sub_account_id OR NEW.agency_id <> OLD.agency_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'A doc keeps its account and creator' USING ERRCODE = '42501';
  END IF;
  IF NEW.archived_at IS DISTINCT FROM OLD.archived_at AND auth.uid() IS NOT NULL AND NOT app.can(NEW.sub_account_id, 'docs.delete') THEN
    RAISE EXCEPTION 'Only people who can delete docs can bin or restore them' USING ERRCODE = '42501';
  END IF;
  IF auth.uid() IS NOT NULL THEN NEW.updated_by := auth.uid(); END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.docs_before_write() FROM public;
--> statement-breakpoint
CREATE TRIGGER docs_before_write BEFORE INSERT OR UPDATE ON public.docs FOR EACH ROW EXECUTE FUNCTION app.docs_before_write();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.docs FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.docs FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- ── Versions ─────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.doc_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.doc_versions FROM anon;
--> statement-breakpoint
CREATE POLICY doc_versions_select ON public.doc_versions FOR SELECT TO authenticated
  USING (app.can(sub_account_id, 'docs.view'));
--> statement-breakpoint
CREATE POLICY doc_versions_insert ON public.doc_versions FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'docs.edit') AND created_by = (SELECT auth.uid()));
--> statement-breakpoint
-- The latest snapshot follows its editor until the next 10-minute window; only their own.
CREATE POLICY doc_versions_update ON public.doc_versions FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'docs.edit') AND created_by = (SELECT auth.uid()))
  WITH CHECK (app.can(sub_account_id, 'docs.edit') AND created_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY doc_versions_delete ON public.doc_versions FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'docs.delete'));
--> statement-breakpoint
-- A snapshot stays with its doc and revision; only its content, label and time follow.
CREATE FUNCTION app.doc_versions_before_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.doc_id <> OLD.doc_id OR NEW.sub_account_id <> OLD.sub_account_id OR NEW.agency_id <> OLD.agency_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'A version stays with its doc' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.doc_versions_before_update() FROM public;
--> statement-breakpoint
CREATE TRIGGER doc_versions_before_update BEFORE UPDATE ON public.doc_versions FOR EACH ROW EXECUTE FUNCTION app.doc_versions_before_update();
--> statement-breakpoint
-- Keep the newest 100 snapshots of a doc (runs as the definer: editors can't delete history themselves).
CREATE FUNCTION app.doc_versions_prune() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.doc_versions v
  WHERE v.doc_id = NEW.doc_id
    AND v.id IN (SELECT x.id FROM public.doc_versions x WHERE x.doc_id = NEW.doc_id ORDER BY x.created_at DESC, x.id DESC OFFSET 100);
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.doc_versions_prune() FROM public;
--> statement-breakpoint
CREATE TRIGGER doc_versions_prune AFTER INSERT ON public.doc_versions FOR EACH ROW EXECUTE FUNCTION app.doc_versions_prune();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.doc_versions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- Not on UPDATE: the latest snapshot follows every autosave (the doc's own audit row already records it).
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.doc_versions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
