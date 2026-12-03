-- Meta datasets (pixel id + encrypted Conversions API token), site-wide tracking code, and the
-- custom-code guard (T2). Tokens are never readable by users: the server reads them only through
-- app.get_meta_dataset() as app_service.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_datasets FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meta_datasets FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.meta_datasets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Page builders see which datasets exist (to pick one); only admins add, change and remove them.
CREATE POLICY meta_datasets_select ON public.meta_datasets FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY meta_datasets_write ON public.meta_datasets FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.meta_datasets FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, name, pixel_id, token_hint, test_event_code, enabled, last_test_at, last_test_status, created_by, created_at, updated_at),
  INSERT, UPDATE, DELETE ON public.meta_datasets TO authenticated;
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.site_tracking_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.site_tracking_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.site_tracking_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY site_tracking_settings_select ON public.site_tracking_settings FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY site_tracking_settings_write ON public.site_tracking_settings FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.site_tracking_settings FROM anon;
--> statement-breakpoint
-- The site's default dataset must be one of this client account's own.
ALTER TABLE public.site_tracking_settings ADD CONSTRAINT site_tracking_settings_dataset_fk
  FOREIGN KEY (meta_dataset_id, sub_account_id) REFERENCES public.meta_datasets (id, sub_account_id) ON DELETE SET NULL (meta_dataset_id);
--> statement-breakpoint

-- Head / body code (site, funnel and page level) runs in visitors' browsers, so writing it needs the
-- superadmin-gated permission funnels.custom_code. Applies to people's own statements; trusted server
-- steps and SECURITY DEFINER copies (templates) are not people typing code.
CREATE OR REPLACE FUNCTION app.guard_custom_code() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  n_head text; n_body text; o_head text; o_body text;
BEGIN
  IF current_user <> 'authenticated' THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'site_tracking_settings' THEN
    n_head := NEW.head_code; n_body := NEW.body_code;
    IF TG_OP = 'UPDATE' THEN o_head := OLD.head_code; o_body := OLD.body_code; END IF;
  ELSIF TG_TABLE_NAME = 'funnels' THEN
    n_head := NEW.settings ->> 'headCode'; n_body := NEW.settings ->> 'bodyCode';
    IF TG_OP = 'UPDATE' THEN o_head := OLD.settings ->> 'headCode'; o_body := OLD.settings ->> 'bodyCode'; END IF;
  ELSE
    n_head := NEW.content ->> 'headCode'; n_body := NEW.content ->> 'bodyCode';
    IF TG_OP = 'UPDATE' THEN o_head := OLD.content ->> 'headCode'; o_body := OLD.content ->> 'bodyCode'; END IF;
    -- Publishing copies the (already checked) draft; any other change to the live copy's code is a write too.
    -- (Unpublishing removes it, which anyone who can publish may do.)
    IF NEW.published_content IS NOT NULL AND (
         coalesce(NEW.published_content ->> 'headCode', '') IS DISTINCT FROM coalesce(CASE WHEN TG_OP = 'UPDATE' THEN OLD.published_content ->> 'headCode' END, '')
         AND coalesce(NEW.published_content ->> 'headCode', '') IS DISTINCT FROM coalesce(n_head, '')
       OR coalesce(NEW.published_content ->> 'bodyCode', '') IS DISTINCT FROM coalesce(CASE WHEN TG_OP = 'UPDATE' THEN OLD.published_content ->> 'bodyCode' END, '')
         AND coalesce(NEW.published_content ->> 'bodyCode', '') IS DISTINCT FROM coalesce(n_body, '')) THEN
      IF NOT app.can(NEW.sub_account_id, 'funnels.custom_code') THEN
        RAISE EXCEPTION 'adding or changing custom code needs the funnels.custom_code permission' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  IF coalesce(n_head, '') IS DISTINCT FROM coalesce(o_head, '') OR coalesce(n_body, '') IS DISTINCT FROM coalesce(o_body, '') THEN
    IF NOT app.can(NEW.sub_account_id, 'funnels.custom_code') THEN
      RAISE EXCEPTION 'adding or changing custom code needs the funnels.custom_code permission' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- A trigger function only: nobody calls it directly (triggers fire regardless of EXECUTE).
REVOKE ALL ON FUNCTION app.guard_custom_code() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER guard_custom_code BEFORE INSERT OR UPDATE ON public.site_tracking_settings FOR EACH ROW EXECUTE FUNCTION app.guard_custom_code();
--> statement-breakpoint
CREATE TRIGGER guard_custom_code BEFORE INSERT OR UPDATE OF settings ON public.funnels FOR EACH ROW EXECUTE FUNCTION app.guard_custom_code();
--> statement-breakpoint
CREATE TRIGGER guard_custom_code BEFORE INSERT OR UPDATE OF content, published_content ON public.pages FOR EACH ROW EXECUTE FUNCTION app.guard_custom_code();
--> statement-breakpoint

-- Trusted server steps (sending events, "Send test event"): a dataset with its sealed token.
CREATE OR REPLACE FUNCTION app.get_meta_dataset(p_id uuid)
RETURNS TABLE (id uuid, agency_id uuid, sub_account_id uuid, pixel_id text, encrypted_token text, test_event_code text, enabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.id, d.agency_id, d.sub_account_id, d.pixel_id, d.encrypted_token, d.test_event_code, d.enabled
  FROM public.meta_datasets d WHERE d.id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_meta_dataset(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_meta_dataset(uuid) TO app_service;
--> statement-breakpoint

-- For visitors: what a published page loads besides its content: the Meta Pixel id (the page's
-- funnel's dataset, else the site's default; enabled datasets only) and the site's and funnel's
-- head / body code. Never the token.
CREATE OR REPLACE FUNCTION app.published_page_tracking(p_page_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'pixel_id', coalesce(fd.pixel_id, sd.pixel_id),
    'site_head', coalesce(st.head_code, ''),
    'site_body', coalesce(st.body_code, ''),
    'funnel_head', coalesce(f.settings ->> 'headCode', ''),
    'funnel_body', coalesce(f.settings ->> 'bodyCode', ''))
  FROM public.pages p
  LEFT JOIN public.site_tracking_settings st ON st.sub_account_id = p.sub_account_id
  LEFT JOIN public.meta_datasets sd ON sd.id = st.meta_dataset_id AND sd.sub_account_id = p.sub_account_id AND sd.enabled
  LEFT JOIN LATERAL (
    SELECT fu.settings FROM public.funnel_steps fs JOIN public.funnels fu ON fu.id = fs.funnel_id
    WHERE fs.page_id = p.id AND fu.sub_account_id = p.sub_account_id ORDER BY fu.created_at LIMIT 1
  ) f ON true
  LEFT JOIN public.meta_datasets fd
    ON fd.id = CASE WHEN (f.settings ->> 'metaDatasetId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (f.settings ->> 'metaDatasetId')::uuid END
    AND fd.sub_account_id = p.sub_account_id AND fd.enabled
  WHERE p.id = p_page_id AND p.published_content IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.published_page_tracking(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.published_page_tracking(uuid) TO anon, authenticated;
