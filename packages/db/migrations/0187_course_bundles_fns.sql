-- Course bundles (docs/COURSES.md "Bundles"). A bundle is a course with items; any active enrolment in it grants the
-- included courses (source 'bundle'), and losing it takes away the ones that only the bundle gave.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.course_bundle_items FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.course_bundle_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY course_bundle_items_select ON public.course_bundle_items FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY course_bundle_items_write ON public.course_bundle_items FOR ALL TO authenticated
  USING (app.can(sub_account_id, 'courses.edit')) WITH CHECK (app.can(sub_account_id, 'courses.edit'));
--> statement-breakpoint
REVOKE ALL ON public.course_bundle_items FROM anon;
--> statement-breakpoint

-- No bundles inside bundles: an included course can't have items, and a bundle can't be included elsewhere.
CREATE FUNCTION app.check_bundle_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.course_bundle_items WHERE bundle_id = NEW.course_id)
    OR EXISTS (SELECT 1 FROM public.course_bundle_items WHERE course_id = NEW.bundle_id) THEN
    RAISE EXCEPTION 'a bundle cannot include another bundle' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.check_bundle_item() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER check_bundle_item BEFORE INSERT OR UPDATE OF bundle_id, course_id ON public.course_bundle_items FOR EACH ROW EXECUTE FUNCTION app.check_bundle_item();
--> statement-breakpoint

-- Gives a contact one included course: a new or revoked enrolment becomes an active 'bundle' one; an active enrolment
-- from a purchase or the team keeps its source.
CREATE FUNCTION app.grant_bundle_course(p_course_id uuid, p_contact_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  SELECT co.agency_id, co.sub_account_id, co.id, p_contact_id, 'bundle' FROM public.courses co WHERE co.id = p_course_id
  ON CONFLICT (course_id, contact_id) DO UPDATE SET status = 'active', source = 'bundle'
  WHERE public.course_enrollments.status = 'revoked';
$$;
--> statement-breakpoint
-- Takes away included courses that only a bundle gave, unless another active bundle of the contact still includes them.
CREATE FUNCTION app.revoke_bundle_courses(p_bundle_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.course_enrollments e SET status = 'revoked'
  WHERE e.contact_id = p_contact_id AND e.source = 'bundle' AND e.status = 'active'
    AND e.course_id IN (SELECT i.course_id FROM public.course_bundle_items i WHERE i.bundle_id = p_bundle_id AND (p_course_id IS NULL OR i.course_id = p_course_id)
                        UNION SELECT p_course_id WHERE p_course_id IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM public.course_bundle_items o JOIN public.course_enrollments oe ON oe.course_id = o.bundle_id
                    WHERE o.course_id = e.course_id AND o.bundle_id <> p_bundle_id AND oe.contact_id = p_contact_id AND oe.status = 'active');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.grant_bundle_course(uuid, uuid), app.revoke_bundle_courses(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

-- A purchase, subscription or automation for a course the student already has through a bundle takes over the
-- enrolment, so losing the bundle later doesn't take away a course they paid for. Same body as 0036 otherwise.
CREATE OR REPLACE FUNCTION app.grant_course(p_course_id uuid, p_contact_id uuid, p_source text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_id uuid;
BEGIN
  SELECT co.id, co.agency_id, co.sub_account_id INTO c FROM public.courses co
  JOIN public.contacts ct ON ct.id = p_contact_id AND ct.sub_account_id = co.sub_account_id
  WHERE co.id = p_course_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  VALUES (c.agency_id, c.sub_account_id, c.id, p_contact_id, p_source)
  ON CONFLICT (course_id, contact_id) DO UPDATE SET status = 'active',
    source = CASE WHEN public.course_enrollments.source = 'bundle' THEN EXCLUDED.source ELSE public.course_enrollments.source END
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- Access to a bundle opens or closes its courses.
CREATE FUNCTION app.on_bundle_enrollment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_course uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.course_bundle_items WHERE bundle_id = NEW.course_id) THEN RETURN NULL; END IF;
  IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status <> 'active') THEN
    FOR v_course IN SELECT course_id FROM public.course_bundle_items WHERE bundle_id = NEW.course_id ORDER BY position LOOP
      PERFORM app.grant_bundle_course(v_course, NEW.contact_id);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' AND NEW.status <> 'active' AND OLD.status = 'active' THEN
    PERFORM app.revoke_bundle_courses(NEW.course_id, NEW.contact_id, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_bundle_enrollment() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER bundle_access AFTER INSERT OR UPDATE OF status ON public.course_enrollments FOR EACH ROW EXECUTE FUNCTION app.on_bundle_enrollment();
--> statement-breakpoint

-- Adding a course to a bundle gives it to the bundle's students; removing it takes it from those who had it only
-- through this bundle.
CREATE FUNCTION app.on_bundle_item_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR v_contact IN SELECT contact_id FROM public.course_enrollments WHERE course_id = NEW.bundle_id AND status = 'active' LOOP
      PERFORM app.grant_bundle_course(NEW.course_id, v_contact);
    END LOOP;
  ELSIF EXISTS (SELECT 1 FROM public.courses WHERE id = OLD.bundle_id) THEN
    -- (A bundle deleted outright leaves its students the courses they have.)
    FOR v_contact IN SELECT contact_id FROM public.course_enrollments WHERE course_id = OLD.bundle_id AND status = 'active' LOOP
      PERFORM app.revoke_bundle_courses(OLD.bundle_id, v_contact, OLD.course_id);
    END LOOP;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_bundle_item_change() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER bundle_items_access AFTER INSERT OR DELETE ON public.course_bundle_items FOR EACH ROW EXECUTE FUNCTION app.on_bundle_item_change();
--> statement-breakpoint

-- The account's published bundles and the published courses each includes, in order: { bundle id: [course ids] }.
-- Student portal only (the Learning tab and the bundle's page).
CREATE FUNCTION app.student_bundles(p_sub_account_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_object_agg(b.bundle_id, b.ids), '{}'::jsonb) FROM (
    SELECT i.bundle_id, jsonb_agg(i.course_id ORDER BY i.position, i.created_at) AS ids
    FROM public.course_bundle_items i
    JOIN public.courses bc ON bc.id = i.bundle_id AND bc.status = 'published'
    JOIN public.courses c ON c.id = i.course_id AND c.status = 'published'
    WHERE i.sub_account_id = p_sub_account_id
    GROUP BY i.bundle_id) b;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_bundles(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_bundles(uuid) TO app_service;
