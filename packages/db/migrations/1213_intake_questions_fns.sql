-- The onboarding form's file questions and conditions (docs/ONBOARDING-REVAMP.md "Onboarding form: file questions and
-- conditions"): the agency's own questions can be of kind "file" (accept: images, media, documents or any; maxFiles
-- 1 to 20; the files live in the Library, tagged with the question) and can carry a showIf on a question above them
-- in the same section. Same checks as 0511 otherwise (packages/core/src/intake-form-builder.ts checks the same).
CREATE OR REPLACE FUNCTION app.intake_form_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  s jsonb; f jsonb; o jsonb;
  v_skey text; v_fkey text; v_kind text; v_builtin boolean;
  v_skeys text[] := '{}'; v_fkeys text[]; v_vals text[];
BEGIN
  IF NEW.intake_form IS NULL THEN RETURN NEW; END IF;
  IF jsonb_typeof(NEW.intake_form) <> 'array' THEN RAISE EXCEPTION 'the onboarding form is a list of sections' USING ERRCODE = '22023'; END IF;
  IF jsonb_array_length(NEW.intake_form) > 30 THEN RAISE EXCEPTION 'up to 30 sections' USING ERRCODE = '22023'; END IF;
  IF octet_length(NEW.intake_form::text) > 300000 THEN RAISE EXCEPTION 'the onboarding form is too big' USING ERRCODE = '22023'; END IF;
  FOR s IN SELECT * FROM jsonb_array_elements(NEW.intake_form) LOOP
    IF jsonb_typeof(s) <> 'object' THEN RAISE EXCEPTION 'each section is an object' USING ERRCODE = '22023'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(s) k WHERE k NOT IN ('key', 'title', 'description', 'fields')) THEN
      RAISE EXCEPTION 'unknown section field' USING ERRCODE = '22023';
    END IF;
    v_skey := s->>'key';
    v_builtin := v_skey IN ('contact', 'business', 'domain', 'payment', 'meta', 'audience', 'method', 'positioning', 'offer', 'starting');
    IF v_skey IS NULL OR NOT (v_builtin OR v_skey ~ '^sec_[a-z0-9_]{1,40}$') THEN
      RAISE EXCEPTION 'a section''s key is a built-in one or sec_<slug>' USING ERRCODE = '22023';
    END IF;
    IF v_skey = ANY (v_skeys) THEN RAISE EXCEPTION 'each section can be in the form once' USING ERRCODE = '22023'; END IF;
    v_skeys := v_skeys || v_skey;
    IF jsonb_typeof(s->'title') IS DISTINCT FROM 'string' OR length(btrim(s->>'title')) NOT BETWEEN 1 AND 120 THEN
      RAISE EXCEPTION 'every section needs a title (up to 120 characters)' USING ERRCODE = '22023';
    END IF;
    IF s ? 'description' AND (jsonb_typeof(s->'description') IS DISTINCT FROM 'string' OR length(s->>'description') > 500) THEN
      RAISE EXCEPTION 'a section''s description is up to 500 characters' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(s->'fields') IS DISTINCT FROM 'array' OR jsonb_array_length(s->'fields') > 60 THEN
      RAISE EXCEPTION 'a section has a list of up to 60 questions' USING ERRCODE = '22023';
    END IF;
    v_fkeys := '{}';
    FOR f IN SELECT * FROM jsonb_array_elements(s->'fields') LOOP
      IF jsonb_typeof(f) <> 'object' THEN RAISE EXCEPTION 'each question is an object' USING ERRCODE = '22023'; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_object_keys(f) k WHERE k NOT IN ('key', 'label', 'kind', 'help', 'placeholder', 'counted', 'options', 'columns', 'maxRows', 'accept', 'maxFiles', 'showIf')) THEN
        RAISE EXCEPTION 'unknown question field' USING ERRCODE = '22023';
      END IF;
      v_fkey := f->>'key';
      v_kind := f->>'kind';
      IF v_fkey IS NULL OR v_fkey !~ '^[a-zA-Z][a-zA-Z0-9_]{0,40}$' OR (NOT v_builtin AND v_fkey !~ '^f_[a-z0-9_]{1,40}$') THEN
        RAISE EXCEPTION 'a question''s key is a built-in one or f_<slug>' USING ERRCODE = '22023';
      END IF;
      IF v_fkey = ANY (v_fkeys) THEN RAISE EXCEPTION 'each question can be in a section once' USING ERRCODE = '22023'; END IF;
      -- A condition: only on the agency's own questions, on a question above it in the same section.
      IF f ? 'showIf' THEN
        IF v_fkey !~ '^f_' OR jsonb_typeof(f->'showIf') <> 'object'
          OR EXISTS (SELECT 1 FROM jsonb_object_keys(f->'showIf') k WHERE k NOT IN ('field', 'equals'))
          OR NOT (coalesce(f->'showIf'->>'field', '') = ANY (v_fkeys))
          OR jsonb_typeof(f->'showIf'->'equals') IS DISTINCT FROM 'array' OR jsonb_array_length(f->'showIf'->'equals') NOT BETWEEN 1 AND 50
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(f->'showIf'->'equals') e WHERE jsonb_typeof(e) <> 'string' OR length(e #>> '{}') > 60) THEN
          RAISE EXCEPTION 'a question can only be shown by the answers of a question above it in the same section' USING ERRCODE = '22023';
        END IF;
      END IF;
      v_fkeys := v_fkeys || v_fkey;
      IF v_kind IS NULL OR v_kind NOT IN ('text', 'email', 'tel', 'url', 'textarea', 'select', 'multiselect', 'checkbox', 'table', 'file', 'secret', 'gateway_secret') THEN
        RAISE EXCEPTION 'unknown question kind' USING ERRCODE = '22023';
      END IF;
      IF v_kind IN ('secret', 'gateway_secret') AND (v_skey NOT IN ('domain', 'payment') OR v_fkey ~ '^f_') THEN
        RAISE EXCEPTION 'logins are only part of the domain and payment sections' USING ERRCODE = '22023';
      END IF;
      IF jsonb_typeof(f->'label') IS DISTINCT FROM 'string' OR length(btrim(f->>'label')) NOT BETWEEN 1 AND 300 THEN
        RAISE EXCEPTION 'every question needs a label (up to 300 characters)' USING ERRCODE = '22023';
      END IF;
      IF (f ? 'help' AND (jsonb_typeof(f->'help') IS DISTINCT FROM 'string' OR length(f->>'help') > 500))
        OR (f ? 'placeholder' AND (jsonb_typeof(f->'placeholder') IS DISTINCT FROM 'string' OR length(f->>'placeholder') > 500)) THEN
        RAISE EXCEPTION 'help and examples are up to 500 characters' USING ERRCODE = '22023';
      END IF;
      IF jsonb_typeof(f->'counted') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'required is true or false' USING ERRCODE = '22023'; END IF;
      -- Choices: the agency's own one-choice and several-choice questions.
      IF f ? 'options' THEN
        IF v_kind NOT IN ('select', 'multiselect') OR v_fkey !~ '^f_' OR jsonb_typeof(f->'options') <> 'array'
          OR jsonb_array_length(f->'options') NOT BETWEEN 1 AND 50 THEN
          RAISE EXCEPTION 'a choice question has 1 to 50 choices' USING ERRCODE = '22023';
        END IF;
        v_vals := '{}';
        FOR o IN SELECT * FROM jsonb_array_elements(f->'options') LOOP
          IF jsonb_typeof(o) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(o) k WHERE k NOT IN ('value', 'label'))
            OR coalesce(o->>'value', '') !~ '^[a-z0-9_]{1,60}$' OR o->>'value' = ANY (v_vals)
            OR jsonb_typeof(o->'label') IS DISTINCT FROM 'string' OR length(btrim(o->>'label')) NOT BETWEEN 1 AND 200 THEN
            RAISE EXCEPTION 'each choice has its own value and a label (up to 200 characters)' USING ERRCODE = '22023';
          END IF;
          v_vals := v_vals || (o->>'value');
        END LOOP;
      ELSIF v_kind IN ('select', 'multiselect') AND v_fkey ~ '^f_' THEN
        RAISE EXCEPTION 'a choice question has 1 to 50 choices' USING ERRCODE = '22023';
      END IF;
      -- Files: the agency's own file questions say what they take and how many.
      IF v_kind = 'file' OR f ? 'accept' OR f ? 'maxFiles' THEN
        IF v_kind <> 'file' OR v_fkey !~ '^f_' OR coalesce(f->>'accept', '') NOT IN ('images', 'media', 'documents', 'any')
          OR jsonb_typeof(f->'maxFiles') IS DISTINCT FROM 'number' OR (f->>'maxFiles') !~ '^\d{1,2}$' OR (f->>'maxFiles')::int NOT BETWEEN 1 AND 20 THEN
          RAISE EXCEPTION 'a file question takes images, media, documents or any, and 1 to 20 files' USING ERRCODE = '22023';
        END IF;
      END IF;
      -- Rows: the agency's own table questions.
      IF f ? 'columns' OR f ? 'maxRows' THEN
        IF v_kind <> 'table' OR v_fkey !~ '^f_' OR jsonb_typeof(f->'columns') IS DISTINCT FROM 'array'
          OR jsonb_array_length(f->'columns') NOT BETWEEN 1 AND 10
          OR jsonb_typeof(f->'maxRows') IS DISTINCT FROM 'number' OR (f->>'maxRows') !~ '^\d{1,2}$' OR (f->>'maxRows')::int NOT BETWEEN 1 AND 50 THEN
          RAISE EXCEPTION 'a table question has 1 to 10 columns and up to 50 rows' USING ERRCODE = '22023';
        END IF;
        v_vals := '{}';
        FOR o IN SELECT * FROM jsonb_array_elements(f->'columns') LOOP
          IF jsonb_typeof(o) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(o) k WHERE k NOT IN ('key', 'label'))
            OR coalesce(o->>'key', '') !~ '^[a-z0-9_]{1,40}$' OR o->>'key' = ANY (v_vals)
            OR jsonb_typeof(o->'label') IS DISTINCT FROM 'string' OR length(btrim(o->>'label')) NOT BETWEEN 1 AND 120 THEN
            RAISE EXCEPTION 'each column has its own key and a label (up to 120 characters)' USING ERRCODE = '22023';
          END IF;
          v_vals := v_vals || (o->>'key');
        END LOOP;
      ELSIF v_kind = 'table' AND v_fkey ~ '^f_' THEN
        RAISE EXCEPTION 'a table question has 1 to 10 columns and up to 50 rows' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END LOOP;
  RETURN NEW;
END;
$$;
