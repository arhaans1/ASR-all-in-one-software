-- Community + courses as one member space: each sub-account has one "general" community (the
-- Community tab: everyone with any access) and groups. Every course gets its own group; enrolling in
-- the course gives the group, revoking or cancelling takes it away. All existing grant paths
-- (payments, refunds, subscription cancel, plan changes, automations, the team) go through
-- course_enrollments, so a trigger there keeps the group in step.

ALTER TABLE public.communities ADD CONSTRAINT communities_course_fk FOREIGN KEY (course_id, sub_account_id)
  REFERENCES public.courses (id, sub_account_id) ON DELETE SET NULL (course_id);
--> statement-breakpoint

-- The sub-account's general community, made (published, with its channels) the first time it's needed.
CREATE FUNCTION app.ensure_general_community(p_sub_account_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.communities WHERE sub_account_id = p_sub_account_id AND kind = 'general';
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT id, agency_id INTO s FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.communities (agency_id, sub_account_id, name, kind, status, position)
  VALUES (s.agency_id, s.id, 'Community', 'general', 'published', 0)
  ON CONFLICT (sub_account_id) WHERE kind = 'general' DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RETURN (SELECT id FROM public.communities WHERE sub_account_id = p_sub_account_id AND kind = 'general');
  END IF;
  INSERT INTO public.community_channels (agency_id, sub_account_id, community_id, name, position, team_only) VALUES
    (s.agency_id, s.id, v_id, 'Announcements', 0, true),
    (s.agency_id, s.id, v_id, 'General', 1, false),
    (s.agency_id, s.id, v_id, 'Wins', 2, false);
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- A course's discussion group (published, one "Discussion" channel). Returns the group.
CREATE FUNCTION app.create_course_group(p_course_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE co record; v_id uuid;
BEGIN
  SELECT * INTO co FROM public.courses WHERE id = p_course_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT id INTO v_id FROM public.communities WHERE course_id = co.id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  PERFORM app.ensure_general_community(co.sub_account_id);
  INSERT INTO public.communities (agency_id, sub_account_id, name, kind, course_id, status, cover_image_url, position, created_by)
  VALUES (co.agency_id, co.sub_account_id, left(co.title, 120), 'group', co.id, 'published', co.cover_image_url,
    (SELECT coalesce(max(position), 0) + 1 FROM public.communities WHERE sub_account_id = co.sub_account_id), co.created_by)
  RETURNING id INTO v_id;
  INSERT INTO public.community_channels (agency_id, sub_account_id, community_id, name, position)
  VALUES (co.agency_id, co.sub_account_id, v_id, 'Discussion', 0);
  RETURN v_id;
END; $$;
--> statement-breakpoint

CREATE FUNCTION app.on_course_created() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.create_course_group(NEW.id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER course_group AFTER INSERT ON public.courses FOR EACH ROW EXECUTE FUNCTION app.on_course_created();
--> statement-breakpoint

-- Renaming the course (or changing its cover) renames its group, unless the team gave the group its own.
CREATE FUNCTION app.on_course_renamed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.communities SET name = left(NEW.title, 120)
  WHERE course_id = NEW.id AND name = left(OLD.title, 120) AND NEW.title IS DISTINCT FROM OLD.title;
  UPDATE public.communities SET cover_image_url = NEW.cover_image_url
  WHERE course_id = NEW.id AND cover_image_url IS NOT DISTINCT FROM OLD.cover_image_url AND NEW.cover_image_url IS DISTINCT FROM OLD.cover_image_url;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER course_group_rename AFTER UPDATE OF title, cover_image_url ON public.courses FOR EACH ROW EXECUTE FUNCTION app.on_course_renamed();
--> statement-breakpoint

-- Course access drives group access. Revoking leaves people the team added to the group by hand.
CREATE FUNCTION app.sync_course_group_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE g record;
BEGIN
  SELECT id, agency_id, sub_account_id INTO g FROM public.communities WHERE course_id = NEW.course_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NEW.status = 'active' THEN
    INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
    VALUES (g.agency_id, g.sub_account_id, g.id, NEW.contact_id, 'course')
    ON CONFLICT (community_id, contact_id) DO UPDATE SET status = 'active' WHERE public.community_members.status <> 'active';
  ELSE
    UPDATE public.community_members SET status = 'removed'
    WHERE community_id = g.id AND contact_id = NEW.contact_id AND status = 'active' AND source <> 'manual';
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER course_group_member AFTER INSERT OR UPDATE OF status ON public.course_enrollments
FOR EACH ROW EXECUTE FUNCTION app.sync_course_group_member();
--> statement-breakpoint

-- Linking a group to a course brings in the course's current students.
CREATE FUNCTION app.on_group_linked() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.course_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.course_id IS DISTINCT FROM OLD.course_id) THEN
    INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
    SELECT NEW.agency_id, NEW.sub_account_id, NEW.id, e.contact_id, 'course'
    FROM public.course_enrollments e WHERE e.course_id = NEW.course_id AND e.status = 'active'
    ON CONFLICT (community_id, contact_id) DO UPDATE SET status = 'active' WHERE public.community_members.status <> 'active';
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER group_linked AFTER INSERT OR UPDATE OF course_id ON public.communities
FOR EACH ROW EXECUTE FUNCTION app.on_group_linked();
--> statement-breakpoint

-- Does this contact have any access here (a published course or group)? Opens the general community.
CREATE FUNCTION app.student_has_access(p_sub_account_id uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
                 WHERE e.contact_id = p_contact_id AND e.sub_account_id = p_sub_account_id AND e.status = 'active' AND co.status = 'published')
      OR EXISTS (SELECT 1 FROM public.community_members m JOIN public.communities cm ON cm.id = m.community_id
                 WHERE m.contact_id = p_contact_id AND m.sub_account_id = p_sub_account_id AND m.status = 'active' AND cm.status = 'published'
                   AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published')));
$$;
--> statement-breakpoint

-- Membership now also covers the general community (anyone with access) and course groups (anyone
-- enrolled, even before the member row exists).
CREATE OR REPLACE FUNCTION app.community_is_member(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.communities cm
    WHERE cm.id = p_community_id AND cm.sub_account_id = p_sub_account_id AND cm.status = 'published'
      -- A course's group opens with the course.
      AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))
      AND (EXISTS (SELECT 1 FROM public.community_members m WHERE m.community_id = cm.id AND m.contact_id = p_contact_id AND m.status = 'active')
        OR (cm.course_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.course_enrollments e
              WHERE e.course_id = cm.course_id AND e.contact_id = p_contact_id AND e.status = 'active'))
        OR (cm.kind = 'general' AND app.student_has_access(p_sub_account_id, p_contact_id))));
$$;
--> statement-breakpoint

-- How many people are in a community (the general one: everyone with access).
CREATE FUNCTION app.community_member_count(p_community_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN cm.kind = 'general' THEN
      (SELECT count(*)::int FROM (
        SELECT e.contact_id FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
        WHERE e.sub_account_id = cm.sub_account_id AND e.status = 'active' AND co.status = 'published'
        UNION
        SELECT m.contact_id FROM public.community_members m JOIN public.communities x ON x.id = m.community_id
        WHERE m.sub_account_id = cm.sub_account_id AND m.status = 'active' AND x.status = 'published'
          AND (x.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = x.course_id AND gc.status = 'published'))) u)
    ELSE (SELECT count(*)::int FROM public.community_members m WHERE m.community_id = cm.id AND m.status = 'active') END
  FROM public.communities cm WHERE cm.id = p_community_id;
$$;
--> statement-breakpoint

-- The communities a student can open (the general one first).
CREATE OR REPLACE FUNCTION app.student_communities(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description, 'kind', cm.kind,
    'course_id', cm.course_id, 'members', app.community_member_count(cm.id)) ORDER BY (cm.kind = 'general') DESC, cm.position, cm.created_at), '[]'::jsonb)
  FROM public.communities cm
  WHERE cm.sub_account_id = p_sub_account_id AND cm.status = 'published' AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id);
$$;
--> statement-breakpoint

-- What can be bought to get a course or group: the account's active products for it (cheapest
-- first), only when the account has the product's payment provider connected.
CREATE FUNCTION app.access_offers(p_sub_account_id uuid, p_course_id uuid, p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(x.j ORDER BY x.amount, x.name), '[]'::jsonb) FROM (
    SELECT p.amount, p.name, jsonb_build_object('product_id', p.id, 'name', p.name, 'amount', p.amount, 'currency', p.currency,
      'billing', p.billing, 'interval', p.billing_interval, 'interval_count', p.billing_interval_count,
      'instalment_count', p.instalment_count, 'trial_days', p.trial_days) AS j
    FROM public.products p
    WHERE p.sub_account_id = p_sub_account_id AND p.status = 'active'
      AND ((p_course_id IS NOT NULL AND p.course_id = p_course_id) OR (p_community_id IS NOT NULL AND p.community_id = p_community_id))
      AND EXISTS (SELECT 1 FROM public.payment_accounts pa WHERE pa.sub_account_id = p.sub_account_id AND pa.provider = p.provider)
    ORDER BY p.amount, p.name LIMIT 4) x;
$$;
--> statement-breakpoint

-- Everything for the member portal in one go: the general community, every group and every course,
-- each with whether the student has access and, when locked, how to buy it.
CREATE FUNCTION app.student_space(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'general', (SELECT jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description,
        'access', app.community_is_member(p_sub_account_id, p_contact_id, cm.id), 'members', app.community_member_count(cm.id))
      FROM public.communities cm WHERE cm.sub_account_id = p_sub_account_id AND cm.kind = 'general' AND cm.status = 'published'),
    'groups', coalesce((SELECT jsonb_agg(g.j ORDER BY g.position, g.created_at) FROM (
      SELECT cm.position, cm.created_at, jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description,
        'cover_image_url', cm.cover_image_url, 'course_id', cm.course_id, 'members', app.community_member_count(cm.id),
        'access', app.community_is_member(p_sub_account_id, p_contact_id, cm.id),
        'offers', CASE WHEN app.community_is_member(p_sub_account_id, p_contact_id, cm.id) THEN '[]'::jsonb
                       ELSE app.access_offers(p_sub_account_id, cm.course_id, cm.id) END) AS j
      FROM public.communities cm
      WHERE cm.sub_account_id = p_sub_account_id AND cm.kind = 'group' AND cm.status = 'published'
        -- A course's group shows once the course is published.
        AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))) g), '[]'::jsonb),
    'courses', coalesce((SELECT jsonb_agg(c.j ORDER BY c.has DESC, c.created_at) FROM (
      SELECT (e.id IS NOT NULL) AS has, co.created_at, jsonb_build_object('id', co.id, 'title', co.title, 'description', co.description,
        'cover_image_url', co.cover_image_url, 'access', e.id IS NOT NULL,
        'group_id', (SELECT id FROM public.communities g WHERE g.course_id = co.id AND g.status = 'published'),
        'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'completed', CASE WHEN e.id IS NULL THEN 0 ELSE (SELECT count(*) FROM public.lesson_progress p WHERE p.enrollment_id = e.id) END,
        'offers', CASE WHEN e.id IS NULL THEN app.access_offers(p_sub_account_id, co.id, NULL) ELSE '[]'::jsonb END) AS j
      FROM public.courses co
      LEFT JOIN public.course_enrollments e ON e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active'
      WHERE co.sub_account_id = p_sub_account_id AND co.status = 'published') c), '[]'::jsonb));
$$;
--> statement-breakpoint

-- Sign-in: members of a course's group count once the course is published (the course itself already does).
CREATE OR REPLACE FUNCTION app.student_lookup(p_sub_account_id uuid, p_email text)
RETURNS TABLE (contact_id uuid, first_name text, business_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.first_name, s.name FROM public.contacts c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id
  WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = lower(trim(p_email)) AND app.student_has_access(p_sub_account_id, c.id)
  LIMIT 1;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.ensure_general_community(uuid), app.create_course_group(uuid), app.on_course_created(), app.on_course_renamed(),
  app.sync_course_group_member(), app.on_group_linked(), app.student_has_access(uuid, uuid), app.community_member_count(uuid),
  app.access_offers(uuid, uuid, uuid), app.student_space(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.ensure_general_community(uuid), app.student_space(uuid, uuid) TO app_service;
--> statement-breakpoint

-- Existing courses get their group (with their current students) and their account a general community.
SELECT app.create_course_group(id) FROM public.courses WHERE NOT EXISTS (SELECT 1 FROM public.communities cm WHERE cm.course_id = courses.id);
--> statement-breakpoint
SELECT app.ensure_general_community(sub_account_id) FROM (SELECT DISTINCT sub_account_id FROM public.communities) s;
