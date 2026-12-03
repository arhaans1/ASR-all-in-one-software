-- Split tests (A/B tests) on published pages, docs/FUNNELS.md "A/B tests".

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.page_ab_tests FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.page_ab_tests FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.page_ab_tests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY page_ab_tests_select ON public.page_ab_tests FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
-- Starting, changing and ending a test changes what visitors see, like publishing.
CREATE POLICY page_ab_tests_write ON public.page_ab_tests FOR ALL TO authenticated
  USING (app.can(sub_account_id, 'funnels.publish')) WITH CHECK (app.can(sub_account_id, 'funnels.publish'));
--> statement-breakpoint
REVOKE ALL ON public.page_ab_tests FROM anon;
--> statement-breakpoint

-- Visits are written by the server only (app.page_ab_variant), once per visitor and test. They're a
-- ledger like usage counters, so only removals are audited.
ALTER TABLE public.page_ab_visits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.page_ab_visits FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
REVOKE ALL ON public.page_ab_visits FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.page_ab_visits FROM authenticated;
--> statement-breakpoint
CREATE POLICY page_ab_visits_select ON public.page_ab_visits FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint

-- A test splits a page with another page of the same kind (both built from sections, or both HTML),
-- neither of them in another running test. The pages can't be swapped later (start a new test).
CREATE FUNCTION app.check_ab_test() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a_html boolean; b_html boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.page_id <> OLD.page_id OR NEW.variant_page_id <> OLD.variant_page_id) THEN
    RAISE EXCEPTION 'start a new test to split different pages' USING ERRCODE = '22023';
  END IF;
  IF NEW.status = 'ended' THEN
    NEW.ended_at := coalesce(NEW.ended_at, now());
    RETURN NEW;
  END IF;
  NEW.ended_at := NULL;
  NEW.winner := NULL;
  SELECT coalesce(published_content, content) ? 'html' INTO a_html FROM public.pages WHERE id = NEW.page_id AND sub_account_id = NEW.sub_account_id;
  SELECT coalesce(published_content, content) ? 'html' INTO b_html FROM public.pages WHERE id = NEW.variant_page_id AND sub_account_id = NEW.sub_account_id;
  IF a_html IS NULL OR b_html IS NULL THEN RAISE EXCEPTION 'pick one of your pages as the variant' USING ERRCODE = '22023'; END IF;
  IF a_html <> b_html THEN
    RAISE EXCEPTION 'the variant must be the same kind of page (both built from sections, or both HTML)' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.page_ab_tests t WHERE t.status = 'running' AND t.id <> NEW.id
      AND (t.page_id IN (NEW.page_id, NEW.variant_page_id) OR t.variant_page_id IN (NEW.page_id, NEW.variant_page_id))) THEN
    RAISE EXCEPTION 'one of these pages is already in a running test' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.check_ab_test() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER check_ab_test BEFORE INSERT OR UPDATE ON public.page_ab_tests FOR EACH ROW EXECUTE FUNCTION app.check_ab_test();
--> statement-breakpoint

-- For visitors (anon): the variant a visitor sees on a published page with a running test, or null
-- (no test, the variant isn't live, or no visitor id: robots and prefetches see A and aren't counted).
-- A new visitor is shown B with the test's split chance; after that, always the same variant.
CREATE FUNCTION app.page_ab_variant(p_page_id uuid, p_visitor uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t record; v text;
BEGIN
  IF p_visitor IS NULL THEN RETURN NULL; END IF;
  SELECT x.id, x.agency_id, x.sub_account_id, x.split_percent, b.slug INTO t
  FROM public.page_ab_tests x
  JOIN public.pages a ON a.id = x.page_id
  JOIN public.pages b ON b.id = x.variant_page_id
  WHERE x.page_id = p_page_id AND x.status = 'running'
    AND a.published_content IS NOT NULL AND b.published_content IS NOT NULL
    AND (a.published_content ? 'html') = (b.published_content ? 'html');
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.page_ab_visits (agency_id, sub_account_id, test_id, visitor_id, variant)
  VALUES (t.agency_id, t.sub_account_id, t.id, p_visitor, CASE WHEN random() * 100 < t.split_percent THEN 'b' ELSE 'a' END)
  ON CONFLICT (test_id, visitor_id) DO NOTHING;
  SELECT variant INTO v FROM public.page_ab_visits WHERE test_id = t.id AND visitor_id = p_visitor;
  RETURN jsonb_build_object('test_id', t.id, 'variant', v, 'slug', CASE WHEN v = 'b' THEN t.slug END);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.page_ab_variant(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.page_ab_variant(uuid, uuid) TO anon, authenticated;
--> statement-breakpoint

-- Results look up each visitor's conversions by the visitor id their records carry.
CREATE INDEX form_submissions_visitor_idx ON public.form_submissions ((tracking ->> 'visitor_id'));
--> statement-breakpoint
CREATE INDEX webinar_registrations_visitor_idx ON public.webinar_registrations ((tracking ->> 'visitor_id'));
--> statement-breakpoint
CREATE INDEX appointments_visitor_idx ON public.appointments ((tracking ->> 'visitor_id'));
--> statement-breakpoint
CREATE INDEX orders_visitor_idx ON public.orders ((tracking ->> 'visitor_id'));
--> statement-breakpoint
CREATE INDEX contacts_visitor_idx ON public.contacts ((custom_fields ->> 'visitor_id'));
