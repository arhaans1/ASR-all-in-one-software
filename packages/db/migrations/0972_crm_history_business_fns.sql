-- Deal history (docs/CONTACTS.md "Deal history"): a trigger on opportunities adds a row whenever a deal's value,
-- owner or status changes (by anyone: the deal window, the board, bulk actions, imports, automations, the AI connector),
-- with who changed it. Stage moves stay in deal_stage_moves. Nobody writes the rows directly; people who can see the
-- deal (opportunities module and data scope) read them, as for deal_stage_moves.
ALTER TABLE public.deal_changes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY deal_changes_select ON public.deal_changes FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'opportunities') AND EXISTS (SELECT 1 FROM public.opportunities o WHERE o.id = opportunity_id));
--> statement-breakpoint
REVOKE ALL ON public.deal_changes FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.deal_changes FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.deal_changes FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE FUNCTION app.opportunity_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_by uuid := (SELECT p.id FROM public.profiles p WHERE p.id = auth.uid());
BEGIN
  IF NEW.value IS DISTINCT FROM OLD.value THEN
    INSERT INTO public.deal_changes (agency_id, sub_account_id, opportunity_id, field, old_value, new_value, changed_by)
    VALUES (NEW.agency_id, NEW.sub_account_id, NEW.id, 'value', OLD.value::text, NEW.value::text, v_by);
  END IF;
  IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
    INSERT INTO public.deal_changes (agency_id, sub_account_id, opportunity_id, field, old_value, new_value, changed_by)
    VALUES (NEW.agency_id, NEW.sub_account_id, NEW.id, 'owner', OLD.owner_user_id::text, NEW.owner_user_id::text, v_by);
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.deal_changes (agency_id, sub_account_id, opportunity_id, field, old_value, new_value, changed_by)
    VALUES (NEW.agency_id, NEW.sub_account_id, NEW.id, 'status', OLD.status::text, NEW.status::text, v_by);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.opportunity_change() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER opportunity_change AFTER UPDATE OF value, owner_user_id, status ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION app.opportunity_change();
--> statement-breakpoint

-- Business phone and address (Settings → Account; merge fields {{location.phone}} / {{location.address}}): set by people who can change the account's
-- settings, as app.update_sub_account. Empty clears it.
CREATE FUNCTION app.set_sub_account_business(p_sub_account_id uuid, p_phone text, p_address text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sub_accounts%ROWTYPE; v_phone text := nullif(btrim(coalesce(p_phone, '')), ''); v_address text := nullif(btrim(coalesce(p_address, '')), '');
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR s.deleted_at IS NOT NULL OR NOT app.agency_live(s.agency_id) THEN RAISE EXCEPTION 'client account not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT (app.can(s.id, 'settings.edit') OR app.platform_sub_access(s.id)) THEN
    RAISE EXCEPTION 'you don''t have permission to change this account''s settings' USING ERRCODE = '42501';
  END IF;
  IF length(v_phone) > 40 THEN RAISE EXCEPTION 'the business phone must be at most 40 characters' USING ERRCODE = '22023'; END IF;
  IF length(v_address) > 500 THEN RAISE EXCEPTION 'the business address must be at most 500 characters' USING ERRCODE = '22023'; END IF;
  UPDATE public.sub_accounts SET business_phone = v_phone, business_address = v_address WHERE id = s.id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_sub_account_business(uuid, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_sub_account_business(uuid, text, text) TO authenticated;
--> statement-breakpoint

-- Each client account's time zone, business name, phone and address, for merge fields in a batch the runners send
-- (automations, broadcasts, form confirmations, recurring invoices; app_service), like app.account_time_zones.
CREATE FUNCTION app.account_merge_details(p_ids uuid[]) RETURNS TABLE(id uuid, timezone text, name text, business_phone text, business_address text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, s.timezone, s.name, s.business_phone, s.business_address FROM public.sub_accounts s WHERE s.id = ANY (p_ids);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.account_merge_details(uuid[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.account_merge_details(uuid[]) TO app_service;
--> statement-breakpoint

-- Published pages: {{location.phone}} and {{location.address}} as well (already public on the business's own page once
-- used there). Same as 0899 plus 'location'; grants are kept (CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION app.published_page_values(p_page_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'custom_values', coalesce((SELECT jsonb_object_agg(cv.key, cv.value) FROM public.custom_values cv
                               WHERE cv.sub_account_id = p.sub_account_id
                                 AND p.published_content::text ~ ('custom_values\.' || cv.key || '([^a-z0-9_]|$)')), '{}'::jsonb),
    'location', (SELECT jsonb_build_object(
                   'phone', CASE WHEN p.published_content::text ~ 'location\.phone' THEN s.business_phone END,
                   'address', CASE WHEN p.published_content::text ~ 'location\.address' THEN s.business_address END)
                 FROM public.sub_accounts s WHERE s.id = p.sub_account_id),
    'funnel', (SELECT jsonb_build_object(
                 'name', f.name, 'type', f.type, 'settings', f.settings, 'webinar_id', f.assets ->> 'webinarId',
                 'next', coalesce((
                   SELECT jsonb_agg(jsonb_build_object(
                            'key', n.key, 'kind', n.kind, 'slug', np.slug,
                            'url', CASE WHEN n.kind IN ('checkout', 'link') THEN n.url END)
                          ORDER BY n.position, n.created_at)
                   FROM public.funnel_steps n
                   LEFT JOIN public.pages np ON np.id = n.page_id AND np.sub_account_id = p.sub_account_id AND np.published_content IS NOT NULL
                   WHERE n.funnel_id = f.id AND (n.position, n.created_at) > (fs.position, fs.created_at)), '[]'::jsonb))
               FROM public.funnel_steps fs JOIN public.funnels f ON f.id = fs.funnel_id
               WHERE fs.page_id = p.id LIMIT 1))
  FROM public.pages p
  WHERE p.id = p_page_id AND p.published_content IS NOT NULL;
$$;
