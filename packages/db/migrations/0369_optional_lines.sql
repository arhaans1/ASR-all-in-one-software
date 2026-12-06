-- Optional lines and quantities the client picks (docs/DOCUMENTS.md "Optional items and quantities"): on proposals and
-- estimates a line can be optional (the client ticks it; "selected" is whether it starts ticked) and its quantity can be
-- left to the client (1 to maxQty, default 1000). Unticked optional lines aren't in the totals. When the client accepts,
-- their choices become the document's lines (unticked ones dropped, quantities set, the flags gone). Invoices and
-- contracts never keep the flags.

-- Each line's amount and GST, and the totals (replaces 0256's version): also keeps "optional" / "selected" and
-- "qtyEditable" / "maxQty", and leaves unticked optional lines out of the totals.
CREATE OR REPLACE FUNCTION app.document_lines(p_lines jsonb, p_gst_mode text, p_seller_state text, p_pos text)
RETURNS TABLE (lines jsonb, subtotal int, cgst int, sgst int, igst int, total int)
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  l jsonb;
  v_out jsonb := '[]'::jsonb;
  v_qty numeric;
  v_price bigint;
  v_rate int;
  v_amount bigint;
  v_tax bigint;
  v_c bigint;
  v_s bigint;
  v_i bigint;
  v_intra boolean := p_pos IS NULL OR p_seller_state IS NULL OR p_pos = p_seller_state;
  t_sub bigint := 0; t_c bigint := 0; t_s bigint := 0; t_i bigint := 0;
  v_name text;
  v_desc text;
  v_hsn text;
  v_opt boolean;
  v_sel boolean;
  v_qe boolean;
  v_max numeric;
BEGIN
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) > 100 THEN
    RAISE EXCEPTION 'invalid lines' USING ERRCODE = '22023';
  END IF;
  FOR l IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_name := btrim(coalesce(l ->> 'name', ''));
    v_desc := nullif(btrim(coalesce(l ->> 'description', '')), '');
    v_hsn := nullif(btrim(coalesce(l ->> 'hsnSac', '')), '');
    v_opt := coalesce((l -> 'optional') = 'true'::jsonb, false);
    v_sel := v_opt AND coalesce((l -> 'selected') = 'true'::jsonb, false);
    v_qe := coalesce((l -> 'qtyEditable') = 'true'::jsonb, false);
    BEGIN
      v_qty := round((l ->> 'qty')::numeric, 3);
      v_price := (l ->> 'unitPrice')::bigint;
      v_rate := coalesce((l ->> 'rate')::int, 0);
      v_max := CASE WHEN v_qe THEN (l ->> 'maxQty')::numeric END;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'invalid line' USING ERRCODE = '22023';
    END;
    IF length(v_name) NOT BETWEEN 1 AND 200 OR length(v_desc) > 2000 OR (v_hsn IS NOT NULL AND v_hsn !~ '^[0-9]{4,8}$')
       OR v_qty IS NULL OR v_qty <= 0 OR v_qty > 1000000 OR v_price IS NULL OR v_price < 0 OR v_price > 100000000000
       OR v_rate NOT BETWEEN 0 AND 40
       OR (v_max IS NOT NULL AND (v_max <> trunc(v_max) OR v_max < 1 OR v_max > 1000000 OR v_qty > v_max)) THEN
      RAISE EXCEPTION 'invalid line' USING ERRCODE = '22023';
    END IF;
    IF p_gst_mode <> 'gst' THEN v_rate := 0; END IF;
    v_amount := round(v_qty * v_price);
    v_tax := round(v_amount * v_rate / 100.0);
    v_c := CASE WHEN v_intra THEN v_tax / 2 ELSE 0 END;
    v_s := CASE WHEN v_intra THEN v_tax - v_tax / 2 ELSE 0 END;
    v_i := CASE WHEN v_intra THEN 0 ELSE v_tax END;
    v_out := v_out || (jsonb_build_object('productId', CASE WHEN (l ->> 'productId') ~ '^[0-9a-f-]{36}$' THEN l ->> 'productId' END,
      'name', v_name, 'description', v_desc, 'hsnSac', v_hsn, 'qty', v_qty, 'unitPrice', v_price, 'rate', v_rate,
      'amount', v_amount, 'cgst', v_c, 'sgst', v_s, 'igst', v_i, 'total', v_amount + v_tax)
      || CASE WHEN v_opt THEN jsonb_build_object('optional', true, 'selected', v_sel) ELSE '{}'::jsonb END
      || CASE WHEN v_qe THEN jsonb_build_object('qtyEditable', true, 'maxQty', v_max::int) ELSE '{}'::jsonb END);
    IF NOT v_opt OR v_sel THEN
      t_sub := t_sub + v_amount; t_c := t_c + v_c; t_s := t_s + v_s; t_i := t_i + v_i;
    END IF;
  END LOOP;
  IF t_sub + t_c + t_s + t_i > 2000000000 THEN RAISE EXCEPTION 'total too large' USING ERRCODE = '22023'; END IF;
  RETURN QUERY SELECT v_out, t_sub::int, t_c::int, t_s::int, t_i::int, (t_sub + t_c + t_s + t_i)::int;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_lines(jsonb, text, text, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- A document's lines as agreed: unticked optional lines dropped, the client's quantities (when given) set, the flags gone.
CREATE FUNCTION app.document_chosen_lines(p_lines jsonb, p_choices jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE l jsonb; n bigint; c jsonb; v_out jsonb := '[]'::jsonb; v_qty numeric; v_max int;
BEGIN
  IF p_choices IS NOT NULL AND (jsonb_typeof(p_choices) <> 'array' OR jsonb_array_length(p_choices) <> jsonb_array_length(p_lines)) THEN
    RAISE EXCEPTION 'this page is out of date: reload it and choose again' USING ERRCODE = '22023';
  END IF;
  FOR l, n IN SELECT x.l, x.n FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS x(l, n) LOOP
    c := CASE WHEN p_choices IS NULL THEN NULL ELSE p_choices -> (n::int - 1) END;
    IF c IS NOT NULL AND jsonb_typeof(c) <> 'object' THEN c := NULL; END IF;
    IF (l -> 'optional') = 'true'::jsonb THEN
      CONTINUE WHEN NOT CASE WHEN c ? 'selected' THEN (c -> 'selected') = 'true'::jsonb ELSE (l -> 'selected') = 'true'::jsonb END;
    END IF;
    v_qty := (l ->> 'qty')::numeric;
    IF (l -> 'qtyEditable') = 'true'::jsonb AND c ? 'qty' THEN
      v_max := coalesce((l ->> 'maxQty')::int, 1000);
      IF jsonb_typeof(c -> 'qty') <> 'number' OR (c ->> 'qty')::numeric <> trunc((c ->> 'qty')::numeric)
         OR (c ->> 'qty')::numeric NOT BETWEEN 1 AND v_max THEN
        RAISE EXCEPTION 'pick a quantity from 1 to %', v_max USING ERRCODE = '22023';
      END IF;
      v_qty := (c ->> 'qty')::numeric;
    END IF;
    v_out := v_out || ((l - 'optional' - 'selected' - 'qtyEditable' - 'maxQty') || jsonb_build_object('qty', v_qty));
  END LOOP;
  RETURN v_out;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_chosen_lines(jsonb, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint

-- Before a document is saved (replaces 0256's version): the same, and only proposals and estimates keep optional lines
-- and client quantities (anything else gets the lines as they stand: unticked optional ones dropped).
CREATE OR REPLACE FUNCTION app.billing_document_prepare() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  tp record;
  v_name text;
  v_state text;
  r record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.sub_account_id IS DISTINCT FROM OLD.sub_account_id THEN
      RAISE EXCEPTION 'a document keeps its kind' USING ERRCODE = '22023';
    END IF;
    IF OLD.status IN ('accepted', 'signed', 'paid', 'void') AND (NEW.lines IS DISTINCT FROM OLD.lines OR NEW.client IS DISTINCT FROM OLD.client
       OR NEW.gst_mode IS DISTINCT FROM OLD.gst_mode OR NEW.place_of_supply IS DISTINCT FROM OLD.place_of_supply
       OR NEW.body IS DISTINCT FROM OLD.body OR NEW.terms IS DISTINCT FROM OLD.terms OR NEW.number IS DISTINCT FROM OLD.number
       OR NEW.currency IS DISTINCT FROM OLD.currency) THEN
      RAISE EXCEPTION 'this document can no longer be changed' USING ERRCODE = '55000';
    END IF;
    IF OLD.status = 'void' AND NEW.status <> 'void' THEN RAISE EXCEPTION 'a voided document stays void' USING ERRCODE = '55000'; END IF;
  END IF;
  IF NEW.kind = 'contract' THEN NEW.requires_signature := true; END IF;
  IF TG_OP = 'INSERT' AND nullif(btrim(coalesce(NEW.number, '')), '') IS NULL THEN
    NEW.number := app.take_document_number(NEW.agency_id, NEW.sub_account_id, NEW.kind, NEW.gst_mode);
  END IF;
  NEW.number := btrim(NEW.number);
  IF TG_OP = 'INSERT' OR OLD.status = 'draft' OR NEW.seller = '{}'::jsonb THEN
    SELECT * INTO tp FROM public.tax_profiles WHERE sub_account_id = NEW.sub_account_id;
    SELECT name INTO v_name FROM public.sub_accounts WHERE id = NEW.sub_account_id;
    NEW.seller := jsonb_build_object('businessName', v_name, 'legalName', tp.legal_name, 'gstin', tp.gstin, 'address', tp.address,
      'stateCode', left(tp.gstin, 2));
  END IF;
  IF NEW.kind NOT IN ('proposal', 'estimate') AND jsonb_typeof(NEW.lines) = 'array'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.lines) x WHERE x ? 'optional' OR x ? 'qtyEditable' OR x ? 'selected' OR x ? 'maxQty') THEN
    NEW.lines := app.document_chosen_lines(NEW.lines, NULL);
  END IF;
  v_state := NEW.seller ->> 'stateCode';
  NEW.place_of_supply := coalesce(NEW.place_of_supply, nullif(NEW.client ->> 'stateCode', ''), v_state);
  SELECT * INTO r FROM app.document_lines(NEW.lines, NEW.gst_mode, v_state, NEW.place_of_supply);
  NEW.lines := r.lines; NEW.subtotal := r.subtotal; NEW.cgst := r.cgst; NEW.sgst := r.sgst; NEW.igst := r.igst; NEW.total := r.total;
  RETURN NEW;
END; $$;
--> statement-breakpoint

-- What a recurring estimate bills (replaces 0260's version): unticked optional lines don't count.
CREATE OR REPLACE FUNCTION app.document_recurring(d public.billing_documents) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE r record; f record; v_amount bigint := 0; v_once bigint := 0; v_n int := 0;
BEGIN
  IF d.kind NOT IN ('estimate', 'contract') THEN RETURN NULL; END IF;
  FOR r IN
    SELECT coalesce((x.l ->> 'total')::bigint, 0) AS total, p.billing, p.billing_interval, p.billing_interval_count, p.instalment_count
    FROM jsonb_array_elements(d.lines) AS x(l)
    LEFT JOIN public.products p ON p.sub_account_id = d.sub_account_id
      AND p.id = CASE WHEN (x.l ->> 'productId') ~ '^[0-9a-f-]{36}$' THEN (x.l ->> 'productId')::uuid END
    WHERE (x.l -> 'optional') IS DISTINCT FROM 'true'::jsonb OR (x.l -> 'selected') = 'true'::jsonb
  LOOP
    IF r.billing IN ('subscription', 'instalments') THEN
      IF v_n = 0 THEN
        f := r;
      ELSIF r.billing <> f.billing OR r.billing_interval <> f.billing_interval OR r.billing_interval_count <> f.billing_interval_count
         OR r.instalment_count IS DISTINCT FROM f.instalment_count THEN
        RETURN jsonb_build_object('error', 'All recurring items need the same billing period');
      END IF;
      v_n := v_n + 1;
      v_amount := v_amount + r.total;
    ELSE
      v_once := v_once + r.total;
    END IF;
  END LOOP;
  IF v_n = 0 THEN RETURN NULL; END IF;
  IF v_amount <= 0 THEN RETURN jsonb_build_object('error', 'The recurring items need a price'); END IF;
  RETURN jsonb_build_object('billing', f.billing, 'interval', f.billing_interval, 'intervalCount', f.billing_interval_count,
    'totalCount', f.instalment_count, 'amount', v_amount, 'oneTime', v_once, 'firstAmount', v_amount + v_once);
END; $$;
--> statement-breakpoint

-- Server (after checking the signed link): the client accepts (signs) or declines (replaces 0256's version, with the
-- client's choices: [{selected, qty}] per line, null for the lines as they are). Accepting saves the chosen lines.
CREATE FUNCTION app.document_respond(p_id uuid, p_accept boolean, p_name text, p_signature text, p_ip text, p_reason text, p_choices jsonb)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  d record;
  v_name text := btrim(coalesce(p_name, ''));
  v_status text;
  v_label text;
  v_lines jsonb;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR d.status NOT IN ('sent', 'viewed') OR d.kind = 'invoice' THEN
    RAISE EXCEPTION 'this document can''t be answered' USING ERRCODE = '55000';
  END IF;
  IF p_accept THEN
    IF d.due_date IS NOT NULL AND d.kind <> 'contract' AND d.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
      RAISE EXCEPTION 'this document has expired' USING ERRCODE = '55000';
    END IF;
    IF d.requires_signature AND (length(v_name) NOT BETWEEN 1 AND 120 OR p_signature IS NULL OR length(p_signature) > 4800
       OR p_signature !~ '^signature:v1:(M\d{1,3},\d{1,3}(L\d{1,3},\d{1,3})*)+$') THEN
      RAISE EXCEPTION 'a name and signature are needed' USING ERRCODE = '22023';
    END IF;
    v_lines := d.lines;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(d.lines) x WHERE x ? 'optional' OR x ? 'qtyEditable') THEN
      v_lines := app.document_chosen_lines(d.lines, p_choices);
      IF jsonb_array_length(v_lines) = 0 THEN RAISE EXCEPTION 'pick at least one item' USING ERRCODE = '22023'; END IF;
    END IF;
    v_status := CASE WHEN d.kind = 'contract' THEN 'signed' ELSE 'accepted' END;
    UPDATE public.billing_documents SET status = v_status, responded_at = now(), viewed_at = coalesce(viewed_at, now()),
      signer_name = nullif(left(v_name, 120), ''), signature = CASE WHEN d.requires_signature THEN p_signature END,
      signer_ip = left(p_ip, 64), decline_reason = NULL, lines = v_lines
    WHERE id = d.id;
  ELSE
    v_status := 'declined';
    UPDATE public.billing_documents SET status = v_status, responded_at = now(), viewed_at = coalesce(viewed_at, now()),
      decline_reason = nullif(left(btrim(coalesce(p_reason, '')), 1000), ''), signer_ip = left(p_ip, 64)
    WHERE id = d.id;
  END IF;
  v_label := initcap(d.kind) || ' ' || d.number;
  IF d.contact_id IS NOT NULL THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (d.agency_id, d.sub_account_id, d.contact_id,
      v_label || CASE v_status WHEN 'signed' THEN ' signed by ' || v_name WHEN 'accepted' THEN ' accepted' || coalesce(' by ' || nullif(v_name, ''), '')
        ELSE ' declined' || coalesce(': ' || nullif(btrim(coalesce(p_reason, '')), ''), '') END);
  END IF;
  RETURN v_status;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_respond(uuid, boolean, text, text, text, text, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_respond(uuid, boolean, text, text, text, text, jsonb) TO app_service;
--> statement-breakpoint

-- The earlier call (no choices): the lines as they are.
CREATE OR REPLACE FUNCTION app.document_respond(p_id uuid, p_accept boolean, p_name text, p_signature text, p_ip text, p_reason text)
RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.document_respond(p_id, p_accept, p_name, p_signature, p_ip, p_reason, NULL::jsonb);
$$;
