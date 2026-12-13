-- Forms that save answers on the contact: renaming a question renames its contact field too (it used to keep the
-- label the question had when the field was made, e.g. "How can we help?" after the question became "What's your
-- goal?"). Same function as 0163, plus the rename in the "keep the existing field" branch. Grants unchanged.
CREATE OR REPLACE FUNCTION app.form_answer_fields(p_form_id uuid, p_fields jsonb, p_group text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  f record; d record; e jsonb; v_group uuid; v_key text; v_base text; v_label text; v_type public.custom_field_type;
  v_opts text[]; v_pos int; v_out jsonb := '{}'::jsonb; i int; v_reuse boolean; v_used text[] := '{}'; v_own boolean;
BEGIN
  SELECT x.id, x.agency_id, x.sub_account_id, x.name INTO f FROM public.forms x WHERE x.id = p_form_id;
  IF NOT FOUND OR NOT app.has_module(f.sub_account_id, 'funnels') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_fields) <> 'array' OR jsonb_array_length(p_fields) > 60 THEN
    RAISE EXCEPTION 'too many fields' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_fields) = 0 THEN RETURN v_out; END IF;

  IF p_group = 'qualifying' THEN
    PERFORM app.seed_custom_field_groups(f.sub_account_id);
    SELECT g.id INTO v_group FROM public.custom_field_groups g
    WHERE g.sub_account_id = f.sub_account_id AND g.object = 'contact' AND g.system_key = 'qualifying';
  ELSE
    -- The group already holding this form's answers, else one named after the form.
    SELECT d2.group_id INTO v_group FROM public.custom_field_definitions d2
    JOIN public.custom_field_groups g ON g.id = d2.group_id AND g.kind = 'user'
    WHERE d2.sub_account_id = f.sub_account_id AND d2.object = 'contact'
      AND d2.key IN (SELECT x->>'key' FROM jsonb_array_elements(p_fields) x WHERE nullif(x->>'key', '') IS NOT NULL)
    LIMIT 1;
    IF v_group IS NULL THEN
      INSERT INTO public.custom_field_groups (agency_id, sub_account_id, object, name, position)
      SELECT f.agency_id, f.sub_account_id, 'contact', left(trim(f.name), 40), coalesce(max(position) + 1, 0)
      FROM public.custom_field_groups WHERE sub_account_id = f.sub_account_id AND object = 'contact'
      ON CONFLICT DO NOTHING;
      SELECT g.id INTO v_group FROM public.custom_field_groups g
      WHERE g.sub_account_id = f.sub_account_id AND g.object = 'contact' AND lower(g.name) = lower(left(trim(f.name), 40));
    END IF;
  END IF;

  SELECT coalesce(max(position) + 1, 0) INTO v_pos FROM public.custom_field_definitions
  WHERE sub_account_id = f.sub_account_id AND object = 'contact';

  FOR e IN SELECT value FROM jsonb_array_elements(p_fields) LOOP
    IF coalesce(e->>'type', '') NOT IN ('text', 'textarea', 'select', 'radio', 'multi_select', 'date', 'number') THEN
      RAISE EXCEPTION 'unsupported field type' USING ERRCODE = '22023';
    END IF;
    v_type := (e->>'type')::public.custom_field_type;
    v_label := left(coalesce(nullif(trim(e->>'label'), ''), 'Answer'), 60);
    v_opts := CASE WHEN v_type IN ('select', 'radio', 'multi_select')
      THEN ARRAY(SELECT left(o, 200) FROM jsonb_array_elements_text(coalesce(e->'options', '[]'::jsonb)) WITH ORDINALITY x(o, n) WHERE trim(o) <> '' ORDER BY n LIMIT 100)
      ELSE '{}'::text[] END;
    v_key := nullif(e->>'key', '');
    IF v_key = ANY (v_used) THEN v_key := NULL; END IF; -- a copied question gets its own field
    v_reuse := false;
    v_own := v_key IS NOT NULL;
    IF v_key IS NOT NULL THEN
      SELECT * INTO d FROM public.custom_field_definitions
      WHERE sub_account_id = f.sub_account_id AND object = 'contact' AND key = v_key;
      v_reuse := FOUND; -- still there: keep it (else it's made again under the same key)
      IF v_reuse AND d.read_only THEN RAISE EXCEPTION 'that field is filled by the app' USING ERRCODE = '22023'; END IF;
    ELSE
      -- A key from the question; a field of the same name and type (another form asked the same) is shared.
      v_base := left(trim(both '_' FROM regexp_replace(lower(v_label), '[^a-z0-9]+', '_', 'g')), 40);
      IF v_base = '' THEN v_base := 'answer'; END IF;
      v_key := v_base;
      i := 2;
      LOOP
        SELECT * INTO d FROM public.custom_field_definitions
        WHERE sub_account_id = f.sub_account_id AND object = 'contact' AND key = v_key;
        EXIT WHEN NOT FOUND;
        IF d.type = v_type AND lower(d.label) = lower(v_label) AND NOT d.read_only AND NOT v_key = ANY (v_used) THEN
          v_reuse := true;
          EXIT;
        END IF;
        v_key := v_base || '_' || i;
        i := i + 1;
      END LOOP;
    END IF;

    IF v_reuse THEN
      -- The question was renamed: its own field (made for this question, used by no other form) takes the new label,
      -- so the contact shows the question as it reads now. A field shared with another form, or a label another
      -- field already has, stays as it is.
      IF v_own AND d.label IS DISTINCT FROM v_label
        AND NOT EXISTS (
          SELECT 1 FROM public.forms o, jsonb_array_elements(CASE WHEN jsonb_typeof(o.fields) = 'array' THEN o.fields ELSE '[]'::jsonb END) y
          WHERE o.sub_account_id = f.sub_account_id AND o.id <> p_form_id AND y->>'customFieldKey' = v_key)
        AND NOT EXISTS (
          SELECT 1 FROM public.custom_field_definitions x
          WHERE x.sub_account_id = f.sub_account_id AND x.object = 'contact' AND lower(x.label) = lower(v_label) AND x.id <> d.id)
      THEN
        UPDATE public.custom_field_definitions SET label = v_label WHERE id = d.id;
      END IF;
      -- New choices on the question are added to the field's choices.
      IF d.type IN ('select', 'radio', 'multi_select') AND NOT d.options @> v_opts THEN
        UPDATE public.custom_field_definitions SET options = (d.options || ARRAY(
          SELECT o FROM unnest(v_opts) WITH ORDINALITY x(o, n) WHERE NOT o = ANY (d.options) ORDER BY n))[1:100]
        WHERE id = d.id;
      END IF;
    ELSE
      -- Labels stay unique on the contact.
      i := 2;
      WHILE EXISTS (SELECT 1 FROM public.custom_field_definitions WHERE sub_account_id = f.sub_account_id AND object = 'contact' AND lower(label) = lower(v_label)) LOOP
        v_label := left(coalesce(nullif(trim(e->>'label'), ''), 'Answer'), 55) || ' (' || i || ')';
        i := i + 1;
      END LOOP;
      INSERT INTO public.custom_field_definitions (agency_id, sub_account_id, object, key, label, type, options, group_id, position)
      VALUES (f.agency_id, f.sub_account_id, 'contact', v_key, v_label, v_type, v_opts, v_group, v_pos);
      v_pos := v_pos + 1;
    END IF;
    v_used := v_used || v_key;
    v_out := v_out || jsonb_build_object(e->>'id', v_key);
  END LOOP;
  RETURN v_out;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.form_answer_fields(uuid, jsonb, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.form_answer_fields(uuid, jsonb, text) TO authenticated;
