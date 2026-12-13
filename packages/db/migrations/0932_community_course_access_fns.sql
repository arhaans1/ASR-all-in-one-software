-- "Courses in this group" (docs/COURSES.md "Courses in a group"), for 0931's community_course_access.
--
-- included: an active member of the group gets the course as an enrolment with source 'group'. Leaving the group (or the
--   course being taken off it) revokes only enrolments with source 'group', and only when no other group they're in, and
--   no bundle they have, still includes the course. Access from a purchase, the team, a bundle or a level is never
--   touched. Same pattern as bundles (0187).
-- level: the group's members can unlock the course themselves from that level, as with a course's own unlock level
--   (0429): app.student_level_unlocks and app.student_unlock_course now take the lower of the two.
-- paid: nothing is given; the portal shows the course in the group with its price (app.student_group_courses).
--
-- Additive: a new table's policies and triggers, new functions, 0429's two portal functions replaced with versions
-- that also read group levels (a course's own unlock level works as before), and app.grant_course replaced so a
-- purchase takes over a group's enrolment as it does a bundle's.

ALTER TABLE public.community_course_access ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_course_access_select ON public.community_course_access FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
-- Giving courses through a group is both: "Edit courses and give access" and "Moderate the community".
CREATE POLICY community_course_access_write ON public.community_course_access FOR ALL TO authenticated
  USING (app.can(sub_account_id, 'courses.edit') AND app.can(sub_account_id, 'community.moderate'))
  WITH CHECK (app.can(sub_account_id, 'courses.edit') AND app.can(sub_account_id, 'community.moderate'));
--> statement-breakpoint
REVOKE ALL ON public.community_course_access FROM anon;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_course_access FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_course_access FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- A course's own group already comes with the course, so it can't also give it.
CREATE FUNCTION app.check_community_course_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.communities WHERE id = NEW.community_id AND course_id = NEW.course_id) THEN
    RAISE EXCEPTION 'This is the course''s own group: everyone with the course is in it already.' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.check_community_course_access() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER check_community_course_access BEFORE INSERT OR UPDATE OF community_id, course_id ON public.community_course_access
FOR EACH ROW EXECUTE FUNCTION app.check_community_course_access();
--> statement-breakpoint

-- Gives a contact a course through a group: a new or revoked enrolment becomes an active 'group' one; an active one
-- (bought, given by the team, a bundle, a level) keeps its source.
CREATE FUNCTION app.grant_group_course(p_course_id uuid, p_contact_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  SELECT co.agency_id, co.sub_account_id, co.id, p_contact_id, 'group' FROM public.courses co
  JOIN public.contacts ct ON ct.id = p_contact_id AND ct.sub_account_id = co.sub_account_id
  WHERE co.id = p_course_id
  ON CONFLICT (course_id, contact_id) DO UPDATE SET status = 'active', source = 'group'
  WHERE public.course_enrollments.status = 'revoked';
$$;
--> statement-breakpoint
-- Takes away courses that only this group gave (all its included courses, or just p_course_id), unless another active
-- group of the contact includes them, or a bundle they have does.
CREATE FUNCTION app.revoke_group_courses(p_community_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.course_enrollments e SET status = 'revoked'
  WHERE e.contact_id = p_contact_id AND e.source = 'group' AND e.status = 'active'
    AND e.course_id IN (SELECT a.course_id FROM public.community_course_access a
                        WHERE a.community_id = p_community_id AND a.mode = 'included' AND (p_course_id IS NULL OR a.course_id = p_course_id)
                        UNION SELECT p_course_id WHERE p_course_id IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM public.community_course_access o
                    JOIN public.community_members om ON om.community_id = o.community_id
                    WHERE o.course_id = e.course_id AND o.mode = 'included' AND o.community_id <> p_community_id
                      AND om.contact_id = p_contact_id AND om.status = 'active')
    AND NOT EXISTS (SELECT 1 FROM public.course_bundle_items b JOIN public.course_enrollments be ON be.course_id = b.bundle_id
                    WHERE b.course_id = e.course_id AND be.contact_id = p_contact_id AND be.status = 'active');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.grant_group_course(uuid, uuid), app.revoke_group_courses(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

-- Joining or leaving a group opens or closes the courses it includes. The team's own access (source 'team') has every
-- course already.
CREATE FUNCTION app.on_group_member_courses() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_course uuid;
BEGIN
  IF NEW.source = 'team' THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.community_course_access WHERE community_id = NEW.community_id AND mode = 'included') THEN RETURN NULL; END IF;
  IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status <> 'active') THEN
    FOR v_course IN SELECT course_id FROM public.community_course_access WHERE community_id = NEW.community_id AND mode = 'included' ORDER BY position, created_at LOOP
      PERFORM app.grant_group_course(v_course, NEW.contact_id);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' AND NEW.status <> 'active' AND OLD.status = 'active' THEN
    PERFORM app.revoke_group_courses(NEW.community_id, NEW.contact_id, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_group_member_courses() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER group_courses AFTER INSERT OR UPDATE OF status ON public.community_members FOR EACH ROW EXECUTE FUNCTION app.on_group_member_courses();
--> statement-breakpoint

-- Including a course gives it to the group's members; taking it off (or changing it to level or paid) takes it from
-- those who had it only through this group. (A group deleted outright leaves its members the courses they have, as a
-- deleted bundle does.)
CREATE FUNCTION app.on_community_course_access_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid;
BEGIN
  IF TG_OP <> 'DELETE' AND NEW.mode = 'included' AND (TG_OP = 'INSERT' OR OLD.mode <> 'included' OR OLD.course_id <> NEW.course_id) THEN
    FOR v_contact IN SELECT contact_id FROM public.community_members WHERE community_id = NEW.community_id AND status = 'active' AND source <> 'team' LOOP
      PERFORM app.grant_group_course(NEW.course_id, v_contact);
    END LOOP;
  END IF;
  IF TG_OP <> 'INSERT' AND OLD.mode = 'included' AND (TG_OP = 'DELETE' OR NEW.mode <> 'included' OR OLD.course_id <> NEW.course_id)
     AND EXISTS (SELECT 1 FROM public.communities WHERE id = OLD.community_id) THEN
    FOR v_contact IN SELECT contact_id FROM public.community_members WHERE community_id = OLD.community_id AND status = 'active' AND source <> 'team' LOOP
      PERFORM app.revoke_group_courses(OLD.community_id, v_contact, OLD.course_id);
    END LOOP;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_community_course_access_change() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER group_course_access AFTER INSERT OR UPDATE OF mode, course_id OR DELETE ON public.community_course_access
FOR EACH ROW EXECUTE FUNCTION app.on_community_course_access_change();
--> statement-breakpoint

-- The level from which a contact can unlock a course: the course's own unlock level or the lowest level a group they're
-- an active member of sets for it (mode 'level'); null when neither applies.
CREATE FUNCTION app.contact_unlock_level(p_contact_id uuid, p_course_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT nullif(least(
    coalesce((SELECT co.unlock_level FROM public.courses co WHERE co.id = p_course_id), 99),
    coalesce((SELECT min(a.level) FROM public.community_course_access a
              JOIN public.community_members m ON m.community_id = a.community_id
              JOIN public.communities g ON g.id = a.community_id AND g.status = 'published'
              WHERE a.course_id = p_course_id AND a.mode = 'level' AND m.contact_id = p_contact_id AND m.status = 'active'), 99)), 99);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contact_unlock_level(uuid, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

-- 0429's, with group levels: the published courses the member could unlock ({course id: level}).
CREATE OR REPLACE FUNCTION app.student_level_unlocks(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_points int;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  v_points := app.student_points(p_sub_account_id, p_contact_id);
  RETURN jsonb_build_object('points', v_points, 'level', app.community_level(v_points),
    'courses', coalesce((SELECT jsonb_object_agg(x.id, x.lvl) FROM (
      SELECT co.id, app.contact_unlock_level(p_contact_id, co.id) AS lvl FROM public.courses co
      WHERE co.sub_account_id = p_sub_account_id AND co.status = 'published'
        AND (co.unlock_level IS NOT NULL OR EXISTS (SELECT 1 FROM public.community_course_access a WHERE a.course_id = co.id AND a.mode = 'level'))
        AND NOT EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.course_id = co.id AND e.contact_id = p_contact_id)) x
      WHERE x.lvl IS NOT NULL), '{}'::jsonb));
END; $$;
--> statement-breakpoint

-- 0429's, with group levels: 'unlocked', 'level' (not at the level yet) or 'none'.
CREATE OR REPLACE FUNCTION app.student_unlock_course(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_status text; v_level int;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN 'none'; END IF;
  SELECT id, agency_id INTO c FROM public.courses WHERE id = p_course_id AND sub_account_id = p_sub_account_id AND status = 'published';
  IF NOT FOUND THEN RETURN 'none'; END IF;
  v_level := app.contact_unlock_level(p_contact_id, c.id);
  IF v_level IS NULL THEN RETURN 'none'; END IF;
  SELECT status INTO v_status FROM public.course_enrollments WHERE course_id = c.id AND contact_id = p_contact_id;
  IF FOUND THEN RETURN CASE WHEN v_status = 'active' THEN 'unlocked' ELSE 'none' END; END IF;
  IF app.community_level(app.student_points(p_sub_account_id, p_contact_id)) < v_level THEN RETURN 'level'; END IF;
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  VALUES (c.agency_id, p_sub_account_id, c.id, p_contact_id, 'level')
  ON CONFLICT (course_id, contact_id) DO NOTHING;
  RETURN 'unlocked';
END; $$;
--> statement-breakpoint

-- The portal's "Courses in this group" for a member of the group: published courses with how they get them and whether
-- they have them. Portal only (app_service, after the signed student session); null when they aren't in the group.
CREATE FUNCTION app.student_group_courses(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM public.community_members m JOIN public.communities g ON g.id = m.community_id
                               WHERE m.community_id = p_community_id AND m.contact_id = p_contact_id AND m.status = 'active'
                                 AND g.sub_account_id = p_sub_account_id) THEN NULL
  ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('id', co.id, 'title', co.title, 'cover_image_url', co.cover_image_url,
      'mode', a.mode, 'level', a.level,
      'has_access', EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active'))
      ORDER BY a.position, a.created_at)
    FROM public.community_course_access a JOIN public.courses co ON co.id = a.course_id AND co.status = 'published'
    WHERE a.community_id = p_community_id), '[]'::jsonb) END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_group_courses(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_group_courses(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint

-- 0926's, with 'group' next to 'bundle' and 'team': a purchase, subscription or automation for a course someone has
-- through a group takes over the enrolment, so leaving the group later doesn't take away a course they paid for.
CREATE OR REPLACE FUNCTION app.grant_course(p_course_id uuid, p_contact_id uuid, p_source text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_id uuid;
BEGIN
  SELECT co.id, co.agency_id, co.sub_account_id INTO c FROM public.courses co
  JOIN public.contacts ct ON ct.id = p_contact_id AND ct.sub_account_id = co.sub_account_id
  WHERE co.id = p_course_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  VALUES (c.agency_id, c.sub_account_id, c.id, p_contact_id, p_source)
  ON CONFLICT (course_id, contact_id) DO UPDATE SET status = 'active',
    source = CASE WHEN public.course_enrollments.source IN ('bundle', 'team', 'group') THEN EXCLUDED.source ELSE public.course_enrollments.source END
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
