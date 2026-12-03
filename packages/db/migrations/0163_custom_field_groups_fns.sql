-- Custom field groups (T3): triggers, RLS, the group link on fields, default system groups for every
-- client account, folders turned into groups, and the form "Save answers on the contact" helper.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.custom_field_groups
FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.custom_field_groups
FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.custom_field_groups ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.custom_field_groups FROM anon;
--> statement-breakpoint
-- Read like the fields themselves; changed by whoever can change custom fields (settings.edit).
CREATE POLICY custom_field_groups_select ON public.custom_field_groups FOR SELECT TO authenticated
  USING (
    (object = 'contact' AND app.has_module(sub_account_id, 'contacts'))
    OR (object = 'opportunity' AND app.has_module(sub_account_id, 'opportunities'))
  );
--> statement-breakpoint
CREATE POLICY custom_field_groups_insert ON public.custom_field_groups FOR INSERT TO authenticated
  WITH CHECK (app.can_manage_sub_account(sub_account_id) AND kind = 'user' AND system_key IS NULL);
--> statement-breakpoint
CREATE POLICY custom_field_groups_update ON public.custom_field_groups FOR UPDATE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
-- System groups (Qualifying details, Tracking details) stay.
CREATE POLICY custom_field_groups_delete ON public.custom_field_groups FOR DELETE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id) AND kind = 'user');
--> statement-breakpoint

-- People can reorder system groups but not rename them or change what kind a group is.
CREATE FUNCTION app.guard_custom_field_group() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon', 'app_service') AND (
    NEW.kind IS DISTINCT FROM OLD.kind OR NEW.system_key IS DISTINCT FROM OLD.system_key
    OR NEW.object IS DISTINCT FROM OLD.object OR NEW.sub_account_id IS DISTINCT FROM OLD.sub_account_id
    OR (OLD.kind = 'system' AND NEW.name IS DISTINCT FROM OLD.name)) THEN
    RAISE EXCEPTION 'system groups can''t be renamed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER guard_custom_field_group BEFORE UPDATE ON public.custom_field_groups
FOR EACH ROW EXECUTE FUNCTION app.guard_custom_field_group();
--> statement-breakpoint

-- A field's group must be in the same client account; deleting a group moves its fields to Ungrouped.
ALTER TABLE public.custom_field_definitions ADD CONSTRAINT custom_field_definitions_group_fk
  FOREIGN KEY (group_id, sub_account_id) REFERENCES public.custom_field_groups (id, sub_account_id) ON DELETE SET NULL (group_id);
--> statement-breakpoint
CREATE INDEX custom_field_definitions_group_idx ON public.custom_field_definitions (group_id) WHERE group_id IS NOT NULL;
--> statement-breakpoint

-- Keeps group_id and the old folder text in step (folder stays read-compatible for one release):
--  * a field put in a group gets folder = the group's name; moved to Ungrouped, folder is cleared;
--  * a writer that only knows folder (older app code, fields copied from a template whose group ids
--    belong to another account) gets the group of that name, made if needed.
CREATE FUNCTION app.custom_field_group_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE g record; v_name text;
BEGIN
  IF NEW.group_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.group_id IS DISTINCT FROM OLD.group_id OR NEW.object IS DISTINCT FROM OLD.object) THEN
    SELECT id, name INTO g FROM public.custom_field_groups
    WHERE id = NEW.group_id AND sub_account_id = NEW.sub_account_id AND object = NEW.object;
    IF FOUND THEN
      NEW.folder := g.name;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'that group isn''t in this account' USING ERRCODE = '23503';
    END IF;
    NEW.group_id := NULL; -- copied from elsewhere: match the folder name below
  ELSIF TG_OP = 'UPDATE' AND NEW.group_id IS NOT DISTINCT FROM OLD.group_id AND NEW.folder IS NOT DISTINCT FROM OLD.folder THEN
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' AND NEW.group_id IS NULL AND OLD.group_id IS NOT NULL THEN
    NEW.folder := NULL; -- moved to Ungrouped (or its group was deleted)
    RETURN NEW;
  END IF;

  v_name := left(nullif(trim(coalesce(NEW.folder, '')), ''), 40);
  IF v_name IS NULL THEN
    NEW.group_id := NULL;
    NEW.folder := NULL;
    RETURN NEW;
  END IF;
  INSERT INTO public.custom_field_groups (agency_id, sub_account_id, object, name, position)
  SELECT NEW.agency_id, NEW.sub_account_id, NEW.object, v_name, coalesce(max(position) + 1, 0)
  FROM public.custom_field_groups WHERE sub_account_id = NEW.sub_account_id AND object = NEW.object
  ON CONFLICT DO NOTHING;
  SELECT id, name INTO g FROM public.custom_field_groups
  WHERE sub_account_id = NEW.sub_account_id AND object = NEW.object AND lower(name) = lower(v_name);
  NEW.group_id := g.id;
  NEW.folder := g.name;
  RETURN NEW;
END; $$;
--> statement-breakpoint
-- Only the app (functions running as the owner) makes system / read-only fields; their key and type
-- never change. Not SECURITY DEFINER, so current_user is the person's role.
CREATE FUNCTION app.guard_system_custom_field() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon', 'app_service') THEN
    IF TG_OP = 'INSERT' AND (NEW.is_system OR NEW.read_only) THEN
      RAISE EXCEPTION 'only the app makes system fields' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW.is_system IS DISTINCT FROM OLD.is_system OR NEW.read_only IS DISTINCT FROM OLD.read_only
        OR (OLD.is_system AND (NEW.key IS DISTINCT FROM OLD.key OR NEW.type IS DISTINCT FROM OLD.type OR NEW.object IS DISTINCT FROM OLD.object))) THEN
      RAISE EXCEPTION 'system fields can''t be changed this way' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.guard_system_custom_field() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER guard_system_field BEFORE INSERT OR UPDATE ON public.custom_field_definitions
FOR EACH ROW EXECUTE FUNCTION app.guard_system_custom_field();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.custom_field_group_sync() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.guard_custom_field_group() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER group_sync BEFORE INSERT OR UPDATE ON public.custom_field_definitions
FOR EACH ROW EXECUTE FUNCTION app.custom_field_group_sync();
--> statement-breakpoint
-- System fields (made by the app) can't be deleted by people.
CREATE POLICY custom_fields_keep_system ON public.custom_field_definitions AS RESTRICTIVE FOR DELETE TO authenticated
  USING (NOT is_system);
--> statement-breakpoint

-- Renaming a group renames the folder text on its fields.
CREATE FUNCTION app.custom_field_group_renamed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.custom_field_definitions SET folder = NEW.name WHERE group_id = NEW.id AND folder IS DISTINCT FROM NEW.name;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.custom_field_group_renamed() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER group_renamed AFTER UPDATE OF name ON public.custom_field_groups
FOR EACH ROW WHEN (NEW.name IS DISTINCT FROM OLD.name) EXECUTE FUNCTION app.custom_field_group_renamed();
--> statement-breakpoint

-- The default groups every client account has on its contacts: Qualifying details (answers from
-- forms) and Tracking details (filled by the tracker; its fields are read-only). A user group that
-- already has one of these names becomes the system group.
CREATE FUNCTION app.seed_custom_field_groups(p_sub_account_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES ('qualifying', 'Qualifying details', 0), ('tracking', 'Tracking details', 1)) x(k, name, pos) LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.custom_field_groups WHERE sub_account_id = p_sub_account_id AND object = 'contact' AND system_key = v.k);
    UPDATE public.custom_field_groups SET kind = 'system', system_key = v.k
    WHERE sub_account_id = p_sub_account_id AND object = 'contact' AND lower(name) = lower(v.name);
    IF NOT FOUND THEN
      INSERT INTO public.custom_field_groups (agency_id, sub_account_id, object, name, position, kind, system_key)
      SELECT s.agency_id, s.id, 'contact', v.name, v.pos, 'system', v.k FROM public.sub_accounts s WHERE s.id = p_sub_account_id;
    END IF;
  END LOOP;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.seed_custom_field_groups(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION app.seed_sub_account_field_groups() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.seed_custom_field_groups(NEW.id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.seed_sub_account_field_groups() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER seed_field_groups AFTER INSERT ON public.sub_accounts
FOR EACH ROW EXECUTE FUNCTION app.seed_sub_account_field_groups();
--> statement-breakpoint

-- Backfill: system groups for every existing client account, then each distinct folder becomes a
-- group (in the order its first field appears) and its fields point at it.
SELECT app.seed_custom_field_groups(id) FROM public.sub_accounts;
--> statement-breakpoint
INSERT INTO public.custom_field_groups (agency_id, sub_account_id, object, name, position)
SELECT agency_id, sub_account_id, object, name, 1 + row_number() OVER (PARTITION BY sub_account_id, object ORDER BY first_pos, name)
FROM (
  SELECT agency_id, sub_account_id, object, left(trim(folder), 40) AS name, min(position) AS first_pos
  FROM public.custom_field_definitions
  WHERE nullif(trim(coalesce(folder, '')), '') IS NOT NULL
  GROUP BY agency_id, sub_account_id, object, left(trim(folder), 40)
) f
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE public.custom_field_definitions d SET group_id = g.id
FROM public.custom_field_groups g
WHERE d.group_id IS NULL AND nullif(trim(coalesce(d.folder, '')), '') IS NOT NULL
  AND g.sub_account_id = d.sub_account_id AND g.object = d.object AND lower(g.name) = lower(left(trim(d.folder), 40));
--> statement-breakpoint

-- Visitors' form: also the contact fields that question answers are saved to ("Save answers on the contact").
CREATE OR REPLACE FUNCTION app.get_public_form(p_form_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, name text, fields jsonb, settings jsonb, status text, business_name text, branding jsonb, custom_defs jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.id, f.sub_account_id, f.name, f.fields, f.settings, f.status, s.name, a.branding,
    coalesce((
      SELECT jsonb_agg(jsonb_build_object('key', d.key, 'label', d.label, 'type', d.type, 'options', d.options, 'placeholder', d.placeholder))
      FROM public.custom_field_definitions d
      WHERE d.sub_account_id = f.sub_account_id AND d.object = 'contact' AND NOT d.read_only
        AND d.key IN (SELECT x->>'customFieldKey' FROM jsonb_array_elements(f.fields) x WHERE nullif(x->>'customFieldKey', '') IS NOT NULL)
    ), '[]'::jsonb)
  FROM public.forms f
  JOIN public.sub_accounts s ON s.id = f.sub_account_id
  JOIN public.agencies a ON a.id = f.agency_id
  WHERE f.id = p_form_id;
$$;
--> statement-breakpoint

-- "Save answers on the contact": makes (once) the contact fields a form's questions are saved to and
-- returns {form field id: custom field key}. Runs for whoever can edit the form (the funnels module),
-- who may not be allowed to change custom fields themselves. p_fields: [{id, label, type, options, key}]
-- where key is the field's existing mapping (kept, even after the question is renamed) or null.
-- p_group: 'qualifying' (the system group) or 'form' (a group named after the form).
CREATE FUNCTION app.form_answer_fields(p_form_id uuid, p_fields jsonb, p_group text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  f record; d record; e jsonb; v_group uuid; v_key text; v_base text; v_label text; v_type public.custom_field_type;
  v_opts text[]; v_pos int; v_out jsonb := '{}'::jsonb; i int; v_reuse boolean; v_used text[] := '{}';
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
