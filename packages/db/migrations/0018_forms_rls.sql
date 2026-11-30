-- Forms and submissions.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.forms
FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.forms
FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.forms ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY forms_all ON public.forms FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'funnels')) WITH CHECK (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint

-- Submissions are written only by app.submit_form(); people with the pages module read them
-- (and managers may delete them, e.g. spam).
ALTER TABLE public.form_submissions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.form_submissions
FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
REVOKE INSERT, UPDATE, TRUNCATE ON public.form_submissions FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY form_submissions_select ON public.form_submissions FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY form_submissions_delete ON public.form_submissions FOR DELETE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- What a visitor needs to show a form: its fields and settings, branding, and the definitions
-- of any contact custom fields it uses.
CREATE FUNCTION app.get_public_form(p_form_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, name text, fields jsonb, settings jsonb, status text, business_name text, branding jsonb, custom_defs jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.id, f.sub_account_id, f.name, f.fields, f.settings, f.status, s.name, a.branding,
    coalesce((
      SELECT jsonb_agg(jsonb_build_object('key', d.key, 'label', d.label, 'type', d.type, 'options', d.options, 'placeholder', d.placeholder))
      FROM public.custom_field_definitions d
      WHERE d.sub_account_id = f.sub_account_id AND d.object = 'contact'
        AND d.key IN (SELECT x->>'customFieldKey' FROM jsonb_array_elements(f.fields) x WHERE x->>'kind' = 'custom')
    ), '[]'::jsonb)
  FROM public.forms f
  JOIN public.sub_accounts s ON s.id = f.sub_account_id
  JOIN public.agencies a ON a.id = f.agency_id
  WHERE f.id = p_form_id;
$$;
--> statement-breakpoint

-- Records a submission. The app validates answers against the form first; this function only
-- trusts the form's own settings (tags, client account) and keeps custom fields to ones defined
-- for that client. Finds the contact by email, then phone; creates one if needed.
CREATE FUNCTION app.submit_form(p_form_id uuid, p_contact jsonb, p_custom jsonb, p_answers jsonb, p_meta jsonb)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  f record;
  v_contact uuid;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
  v_first text := left(nullif(trim(p_contact ->> 'first_name'), ''), 100);
  v_last text := left(nullif(trim(p_contact ->> 'last_name'), ''), 100);
  v_company text := left(nullif(trim(p_contact ->> 'company_name'), ''), 200);
  v_custom jsonb;
  v_tags text[];
  v_summary text;
BEGIN
  SELECT * INTO f FROM public.forms WHERE id = p_form_id AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'form not available' USING ERRCODE = 'P0002';
  END IF;
  IF pg_column_size(p_answers) > 50000 OR pg_column_size(p_custom) > 50000 OR pg_column_size(p_meta) > 5000 THEN
    RAISE EXCEPTION 'submission too large' USING ERRCODE = '22001';
  END IF;

  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v_custom
  FROM jsonb_each(coalesce(p_custom, '{}'::jsonb)) e
  WHERE EXISTS (
    SELECT 1 FROM public.custom_field_definitions d
    WHERE d.sub_account_id = f.sub_account_id AND d.object = 'contact' AND d.key = e.key);

  SELECT coalesce(array_agg(DISTINCT t), '{}') INTO v_tags
  FROM jsonb_array_elements_text(coalesce(f.settings -> 'tags', '[]'::jsonb)) t
  WHERE length(t) BETWEEN 1 AND 50;

  IF v_email IS NOT NULL OR v_phone IS NOT NULL OR v_first IS NOT NULL OR v_last IS NOT NULL THEN
    IF v_email IS NOT NULL THEN
      SELECT c.id INTO v_contact FROM public.contacts c WHERE c.sub_account_id = f.sub_account_id AND lower(c.email) = v_email;
    END IF;
    IF v_contact IS NULL AND v_phone IS NOT NULL THEN
      SELECT c.id INTO v_contact FROM public.contacts c
      WHERE c.sub_account_id = f.sub_account_id AND c.phone = v_phone ORDER BY c.created_at LIMIT 1;
    END IF;

    IF v_contact IS NULL THEN
      INSERT INTO public.contacts (agency_id, sub_account_id, first_name, last_name, email, phone, company_name, tags, custom_fields, source)
      VALUES (f.agency_id, f.sub_account_id, v_first, v_last, v_email, v_phone, v_company, v_tags, v_custom, left('Form: ' || f.name, 120))
      RETURNING id INTO v_contact;
    ELSE
      UPDATE public.contacts c SET
        first_name = coalesce(v_first, c.first_name),
        last_name = coalesce(v_last, c.last_name),
        email = coalesce(c.email, v_email),
        phone = coalesce(v_phone, c.phone),
        company_name = coalesce(v_company, c.company_name),
        tags = ARRAY(SELECT DISTINCT unnest(c.tags || v_tags)),
        custom_fields = c.custom_fields || v_custom
      WHERE c.id = v_contact;
    END IF;
  END IF;

  INSERT INTO public.form_submissions (agency_id, sub_account_id, form_id, contact_id, answers, meta)
  VALUES (f.agency_id, f.sub_account_id, f.id, v_contact, coalesce(p_answers, '[]'::jsonb), coalesce(p_meta, '{}'::jsonb));

  IF v_contact IS NOT NULL THEN
    SELECT string_agg((a ->> 'label') || ': ' || left(a ->> 'value', 500), E'\n') INTO v_summary
    FROM jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) a;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (f.agency_id, f.sub_account_id, v_contact, left('Submitted the form "' || f.name || '"' || coalesce(E'\n\n' || v_summary, ''), 10000));
  END IF;
  RETURN v_contact;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_public_form(uuid), app.submit_form(uuid, jsonb, jsonb, jsonb, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_public_form(uuid), app.submit_form(uuid, jsonb, jsonb, jsonb, jsonb) TO anon, authenticated;
