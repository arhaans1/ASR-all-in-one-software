-- Folders on the WhatsApp templates page (like the Automations folders). They only organise templates in the app:
-- nothing changes at Meta, and a template in no folder stays at the top level. The team reads them where templates are
-- read (conversations or automations); admins create, rename, move and delete them.
ALTER TABLE public.whatsapp_template_folders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY whatsapp_template_folders_select ON public.whatsapp_template_folders FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'conversations') OR app.has_module(sub_account_id, 'automations'));
--> statement-breakpoint
CREATE POLICY whatsapp_template_folders_write ON public.whatsapp_template_folders FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.whatsapp_template_folders FROM anon;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.whatsapp_template_folders FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.whatsapp_template_folders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- A folder can't go inside itself or one of its own subfolders, and folders nest 5 deep at most.
CREATE FUNCTION app.wa_template_folder_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_up int; v_down int;
BEGIN
  IF NEW.parent_id IS NULL THEN v_up := 0;
  ELSE
    WITH RECURSIVE up AS (
      SELECT f.id, f.parent_id, 1 AS n FROM public.whatsapp_template_folders f WHERE f.id = NEW.parent_id AND f.sub_account_id = NEW.sub_account_id
      UNION ALL
      SELECT f.id, f.parent_id, up.n + 1 FROM public.whatsapp_template_folders f JOIN up ON f.id = up.parent_id WHERE up.n < 20
    )
    SELECT CASE WHEN bool_or(up.id = NEW.id) THEN -1 ELSE coalesce(max(up.n), 0) END INTO v_up FROM up;
    IF v_up = -1 THEN RAISE EXCEPTION 'a folder can''t go inside itself or one of its own folders' USING ERRCODE = '22023'; END IF;
  END IF;
  v_down := 0;
  IF TG_OP = 'UPDATE' THEN
    WITH RECURSIVE down AS (
      SELECT f.id, 1 AS n FROM public.whatsapp_template_folders f WHERE f.parent_id = NEW.id
      UNION ALL
      SELECT f.id, down.n + 1 FROM public.whatsapp_template_folders f JOIN down ON f.parent_id = down.id WHERE down.n < 20
    )
    SELECT coalesce(max(n), 0) INTO v_down FROM down;
  END IF;
  IF v_up + 1 + v_down > 5 THEN RAISE EXCEPTION 'folders go 5 levels deep at most' USING ERRCODE = '22023'; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.wa_template_folder_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER check_parent BEFORE INSERT OR UPDATE OF parent_id ON public.whatsapp_template_folders FOR EACH ROW EXECUTE FUNCTION app.wa_template_folder_check();
--> statement-breakpoint

-- Puts templates (any status) in a folder of the same account, or at the top level (null). The row of a template Meta
-- has reviewed is otherwise read-only (whatsapp_templates_update, migration 0059), so admins move it through here; only
-- folder_id changes. Returns how many templates it matched.
CREATE FUNCTION app.wa_template_set_folder(p_sub_account_id uuid, p_ids uuid[], p_folder_id uuid) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n int;
BEGIN
  IF NOT app.can_manage_sub_account(p_sub_account_id) THEN
    RAISE EXCEPTION 'only admins can move WhatsApp templates' USING ERRCODE = '42501';
  END IF;
  IF p_folder_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.whatsapp_template_folders f WHERE f.id = p_folder_id AND f.sub_account_id = p_sub_account_id
  ) THEN
    RAISE EXCEPTION 'that folder isn''t in this account' USING ERRCODE = '22023';
  END IF;
  UPDATE public.whatsapp_templates t SET folder_id = p_folder_id
  WHERE t.sub_account_id = p_sub_account_id AND t.id = ANY (coalesce(p_ids, '{}'));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.wa_template_set_folder(uuid, uuid[], uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.wa_template_set_folder(uuid, uuid[], uuid) TO authenticated;
