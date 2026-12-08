-- Account types (docs/ONBOARDING-REVAMP.md §6): a client account is managed by the agency (the default; every existing
-- account) or self-managed by the client. Self-managed accounts get none of the agency's client delivery setup: no
-- fixed Library folders (the Onboarding and Project overview tabs are hidden by the app).

-- Accounts made by app.onboard_client (the "New client account" form) take the type the app set for this transaction,
-- so a self-managed account never gets the fixed folders the Library seeds on insert. Anyone who may insert the row
-- may choose the type anyway (the column has a check).
CREATE FUNCTION app.sub_account_management_default() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v text := current_setting('app.new_account_management', true);
BEGIN
  IF v IN ('managed', 'self') THEN NEW.management := v; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sub_account_management_default() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER management_default BEFORE INSERT ON public.sub_accounts FOR EACH ROW EXECUTE FUNCTION app.sub_account_management_default();
--> statement-breakpoint

-- The agency's people who can create client accounts change the type. To self-managed: the fixed folders become
-- ordinary folders the client can rename, move and delete (shown again if hidden; nothing is deleted). Back to managed:
-- the agency's template is applied again, adopting same-named folders.
CREATE FUNCTION app.set_sub_account_management(p_sub_account_id uuid, p_management text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sub_accounts%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR s.deleted_at IS NOT NULL OR NOT app.agency_live(s.agency_id) THEN
    RAISE EXCEPTION 'client account not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT app.can_agency_on(s.agency_id, s.id, 'sub_accounts.create') THEN
    RAISE EXCEPTION 'only agency staff who can create client accounts can change who manages an account' USING ERRCODE = '42501';
  END IF;
  IF p_management IS NULL OR p_management NOT IN ('managed', 'self') THEN
    RAISE EXCEPTION 'management must be managed or self' USING ERRCODE = '22023';
  END IF;
  IF p_management = s.management THEN RETURN; END IF;
  UPDATE public.sub_accounts SET management = p_management WHERE id = s.id;
  IF p_management = 'self' THEN
    PERFORM set_config('app.library_system', 'on', true);
    UPDATE public.media_folders SET system_key = NULL, hidden = false
    WHERE sub_account_id = s.id AND (system_key IS NOT NULL OR hidden);
    PERFORM set_config('app.library_system', '', true);
  ELSE
    PERFORM app.library_apply_template(s.id);
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_sub_account_management(uuid, text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_sub_account_management(uuid, text) TO authenticated;
--> statement-breakpoint

-- 0503's template functions, now skipping self-managed accounts.
CREATE OR REPLACE FUNCTION app.library_apply_template(p_sub_account_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s public.sub_accounts%ROWTYPE; v_tab jsonb; v_child jsonb; v_tab_id uuid; v_id uuid; v_pos int := 0; v_cpos int; v_fu record;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF NOT FOUND OR s.management = 'self' THEN RETURN; END IF;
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
CREATE OR REPLACE FUNCTION app.library_apply_template_all(p_agency_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub record; v_n int := 0;
BEGIN
  IF NOT app.can_agency(p_agency_id, 'client_delivery.manage') THEN
    RAISE EXCEPTION 'you don''t have permission to change client delivery' USING ERRCODE = '42501';
  END IF;
  FOR v_sub IN SELECT id FROM public.sub_accounts WHERE agency_id = p_agency_id AND deleted_at IS NULL AND management = 'managed' LOOP
    PERFORM app.library_apply_template(v_sub.id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
