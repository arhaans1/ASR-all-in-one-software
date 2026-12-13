-- Team members in the member portal (docs/COURSES.md "Team in the portal"), Courses & Community Phase 1.
--
-- Everyone whose access in a client account includes Courses or Community (courses.view / community.view) gets a
-- portal identity there: a contact linked to their user (contacts.team_user_id, 0925), tagged "Team", with every course
-- (enrollments with source 'team', drafts too) and the main community and every group (members with source 'team').
-- Client-account members are linked when their membership or its permissions change, plus the backfill at the end;
-- agency-wide people the first time they press "Open member portal" (app.team_portal_contact). Losing access unlinks
-- the contact (it stays) and ends everything with source 'team'. Team access never starts automations and doesn't
-- count on the leaderboard or in announcement emails.

-- app.can_uncached for a given person rather than the signed-in one (same rules: active account and agency, active
-- membership, the role's permissions and overrides, features on, the module's view key). Internal: no grants.
CREATE FUNCTION app.user_can(p_sub_account_id uuid, p_user_id uuid, p_key text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_sub_account_id IS NULL OR p_user_id IS NULL OR p_key IS NULL THEN RETURN false; END IF;
  RETURN (
  WITH perm AS (SELECT p.key, p.module, p.level, p.superadmin_only FROM public.permissions p WHERE p.key = p_key AND p.level IN ('sub_account', 'agency')),
  sa AS (SELECT s.agency_id, coalesce(s.billing_paused_at <= now(), false) AS paused
         FROM public.sub_accounts s JOIN public.agencies ag ON ag.id = s.agency_id AND ag.deleted_at IS NULL
           AND (ag.billing_paused_at IS NULL OR ag.billing_paused_at > now())
         WHERE s.id = p_sub_account_id AND s.status = 'active' AND s.deleted_at IS NULL),
  ms AS (SELECT m.id FROM public.memberships m JOIN sa ON sa.agency_id = m.agency_id
         WHERE m.user_id = p_user_id AND m.status = 'active'
           AND (m.sub_account_id IS NULL OR (m.sub_account_id = p_sub_account_id AND NOT sa.paused)))
  SELECT EXISTS (
    SELECT 1 FROM perm, sa
    WHERE (NOT perm.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = sa.agency_id AND k.permission_key = perm.key))
      AND (perm.level = 'agency' OR app.key_features_enabled(p_sub_account_id, perm.key, perm.module))
      AND EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.key))
      AND (perm.level = 'agency' OR perm.key = perm.module || '.view' OR EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.module || '.view')))));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.user_can(uuid, uuid, text) FROM public;
--> statement-breakpoint

-- Only app.team_portal_sync links a contact to a user (it sets app.team_sync). Unlinking (null) is always allowed: the
-- profile's deletion does it (ON DELETE SET NULL), and the trigger below ends the team access that went with it.
CREATE FUNCTION app.contacts_team_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.team_user_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.team_user_id IS DISTINCT FROM OLD.team_user_id)
     AND coalesce(current_setting('app.team_sync', true), '') <> 'on' THEN
    RAISE EXCEPTION 'contacts.team_user_id is set by the app' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contacts_team_guard() FROM public;
--> statement-breakpoint
CREATE TRIGGER contacts_team_guard BEFORE INSERT OR UPDATE OF team_user_id ON public.contacts
FOR EACH ROW EXECUTE FUNCTION app.contacts_team_guard();
--> statement-breakpoint

-- Ends what a team contact had as the team: enrollments and memberships with source 'team'. Anything they bought, were
-- given by an automation or added to by hand stays.
CREATE FUNCTION app.team_contact_revoke(p_contact_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.course_enrollments SET status = 'revoked' WHERE contact_id = p_contact_id AND source = 'team' AND status = 'active';
  UPDATE public.community_members SET status = 'removed' WHERE contact_id = p_contact_id AND source = 'team' AND status = 'active';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.team_contact_revoke(uuid) FROM public;
--> statement-breakpoint

CREATE FUNCTION app.on_contact_team_unlinked() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.team_contact_revoke(NEW.id);
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_contact_team_unlinked() FROM public;
--> statement-breakpoint
CREATE TRIGGER contacts_team_unlinked AFTER UPDATE OF team_user_id ON public.contacts
FOR EACH ROW WHEN (OLD.team_user_id IS NOT NULL AND NEW.team_user_id IS NULL) EXECUTE FUNCTION app.on_contact_team_unlinked();
--> statement-breakpoint

-- Gives a team contact every course in the account (drafts too) and the main community and every group without a
-- course (a course's group follows its course). Access they already have keeps its own source.
CREATE FUNCTION app.team_contact_grant(p_contact_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  SELECT ct.id, ct.agency_id, ct.sub_account_id INTO c FROM public.contacts ct WHERE ct.id = p_contact_id AND ct.team_user_id IS NOT NULL;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM app.ensure_general_community(c.sub_account_id);
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  SELECT c.agency_id, c.sub_account_id, co.id, c.id, 'team' FROM public.courses co WHERE co.sub_account_id = c.sub_account_id
  ON CONFLICT (course_id, contact_id) DO UPDATE SET status = 'active', source = 'team'
    WHERE public.course_enrollments.status <> 'active';
  INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
  SELECT c.agency_id, c.sub_account_id, cm.id, c.id, 'team' FROM public.communities cm
  WHERE cm.sub_account_id = c.sub_account_id AND cm.course_id IS NULL
  ON CONFLICT (community_id, contact_id) DO UPDATE SET status = 'active', source = 'team'
    WHERE public.community_members.status <> 'active';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.team_contact_grant(uuid) FROM public;
--> statement-breakpoint

-- Keeps one person's portal identity in one client account in step with their access there. With Courses or Community
-- (app.user_can): links their contact (the one already linked, else the contact with their email, else a new one when
-- p_create) and gives it everything; without: unlinks it (the trigger above ends the team access). Returns the contact.
CREATE FUNCTION app.team_portal_sync(p_sub_account_id uuid, p_user_id uuid, p_create boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_agency uuid;
  v_ok boolean;
  v_contact uuid;
  v_email text;
  v_name text;
  v_match record;
BEGIN
  IF p_sub_account_id IS NULL OR p_user_id IS NULL THEN RETURN NULL; END IF;
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL;
  v_ok := v_agency IS NOT NULL
    AND (app.user_can(p_sub_account_id, p_user_id, 'courses.view') OR app.user_can(p_sub_account_id, p_user_id, 'community.view'));
  SELECT c.id INTO v_contact FROM public.contacts c WHERE c.sub_account_id = p_sub_account_id AND c.team_user_id = p_user_id;
  IF NOT v_ok THEN
    IF v_contact IS NOT NULL THEN
      UPDATE public.contacts SET team_user_id = NULL, tags = array_remove(tags, 'Team') WHERE id = v_contact;
    END IF;
    RETURN NULL;
  END IF;
  IF v_contact IS NULL THEN
    IF NOT p_create THEN RETURN NULL; END IF;
    SELECT nullif(lower(btrim(p.email)), ''), nullif(btrim(p.full_name), '') INTO v_email, v_name FROM public.profiles p WHERE p.id = p_user_id;
    PERFORM set_config('app.team_sync', 'on', true);
    -- One person, one portal profile: a contact with their email is theirs.
    IF v_email IS NOT NULL THEN
      SELECT c.id, c.team_user_id INTO v_match FROM public.contacts c WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = v_email;
      IF FOUND AND v_match.team_user_id IS NULL THEN
        UPDATE public.contacts SET team_user_id = p_user_id, tags = CASE WHEN 'Team' = ANY (tags) THEN tags ELSE array_append(tags, 'Team') END
        WHERE id = v_match.id;
        v_contact := v_match.id;
      ELSIF FOUND THEN
        v_email := NULL; -- that email is another team member's contact
      END IF;
    END IF;
    IF v_contact IS NULL THEN
      INSERT INTO public.contacts (agency_id, sub_account_id, first_name, last_name, email, tags, source, team_user_id)
      VALUES (v_agency, p_sub_account_id,
        left(coalesce(split_part(v_name, ' ', 1), split_part(v_email, '@', 1), 'Team'), 100),
        left(nullif(btrim(substr(v_name, length(split_part(v_name, ' ', 1)) + 1)), ''), 100),
        v_email, ARRAY['Team'], 'team', p_user_id)
      RETURNING id INTO v_contact;
    END IF;
    PERFORM set_config('app.team_sync', 'off', true);
  END IF;
  PERFORM app.team_contact_grant(v_contact);
  RETURN v_contact;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.team_portal_sync(uuid, uuid, boolean) FROM public;
--> statement-breakpoint

-- "Open member portal": the signed-in person's own portal contact in this account, linked or made now. Only for people
-- with Courses or Community here. The app then signs them in to the portal as that contact (their own identity, not a
-- preview or "log in as").
CREATE FUNCTION app.team_portal_contact(p_sub_account_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT (app.can(p_sub_account_id, 'courses.view') OR app.can(p_sub_account_id, 'community.view')) THEN
    RAISE EXCEPTION 'You need Courses or Community in this account to open the member portal.' USING ERRCODE = '42501';
  END IF;
  RETURN app.team_portal_sync(p_sub_account_id, auth.uid(), true);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.team_portal_contact(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.team_portal_contact(uuid) TO authenticated;
--> statement-breakpoint

-- Eager links: a client-account membership (or its permissions) changing re-checks that person there. An agency-wide
-- membership re-checks only the accounts where they already have a portal contact (others are linked when they open
-- the portal).
CREATE FUNCTION app.team_sync_membership(p_membership_id uuid, p_user_id uuid, p_agency_id uuid, p_sub_account_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  IF p_sub_account_id IS NOT NULL THEN
    PERFORM app.team_portal_sync(p_sub_account_id, p_user_id, true);
  ELSE
    FOR r IN SELECT c.sub_account_id FROM public.contacts c JOIN public.sub_accounts s ON s.id = c.sub_account_id
             WHERE c.team_user_id = p_user_id AND s.agency_id = p_agency_id LOOP
      PERFORM app.team_portal_sync(r.sub_account_id, p_user_id, false);
    END LOOP;
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.team_sync_membership(uuid, uuid, uuid, uuid) FROM public;
--> statement-breakpoint

CREATE FUNCTION app.on_membership_team_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM app.team_sync_membership(OLD.id, OLD.user_id, OLD.agency_id, OLD.sub_account_id);
  ELSE
    PERFORM app.team_sync_membership(NEW.id, NEW.user_id, NEW.agency_id, NEW.sub_account_id);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_membership_team_sync() FROM public;
--> statement-breakpoint
CREATE TRIGGER team_portal_sync AFTER INSERT OR UPDATE OF role_id, status, sub_account_id OR DELETE ON public.memberships
FOR EACH ROW EXECUTE FUNCTION app.on_membership_team_sync();
--> statement-breakpoint

CREATE FUNCTION app.on_membership_override_team_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE m record;
BEGIN
  SELECT id, user_id, agency_id, sub_account_id INTO m FROM public.memberships
  WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.membership_id ELSE NEW.membership_id END;
  IF FOUND THEN PERFORM app.team_sync_membership(m.id, m.user_id, m.agency_id, m.sub_account_id); END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_membership_override_team_sync() FROM public;
--> statement-breakpoint
CREATE TRIGGER team_portal_sync AFTER INSERT OR UPDATE OR DELETE ON public.membership_overrides
FOR EACH ROW EXECUTE FUNCTION app.on_membership_override_team_sync();
--> statement-breakpoint

CREATE FUNCTION app.on_role_permission_team_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE m record; v_role uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.role_id ELSE NEW.role_id END;
BEGIN
  -- System roles change only with the permissions catalog (its seed deletes and re-adds every row); custom roles are
  -- edited by people in Settings → Roles.
  IF EXISTS (SELECT 1 FROM public.roles r WHERE r.id = v_role AND r.is_system) THEN RETURN NULL; END IF;
  FOR m IN SELECT id, user_id, agency_id, sub_account_id FROM public.memberships WHERE role_id = v_role LOOP
    PERFORM app.team_sync_membership(m.id, m.user_id, m.agency_id, m.sub_account_id);
  END LOOP;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_role_permission_team_sync() FROM public;
--> statement-breakpoint
CREATE TRIGGER team_portal_sync_insert AFTER INSERT ON public.role_permissions
FOR EACH ROW WHEN (NEW.permission_key IN ('courses.view', 'community.view')) EXECUTE FUNCTION app.on_role_permission_team_sync();
--> statement-breakpoint
CREATE TRIGGER team_portal_sync_delete AFTER DELETE ON public.role_permissions
FOR EACH ROW WHEN (OLD.permission_key IN ('courses.view', 'community.view')) EXECUTE FUNCTION app.on_role_permission_team_sync();
--> statement-breakpoint

-- New courses and new groups come with the team's access ("course_group" runs first, so a new course's group exists).
CREATE FUNCTION app.on_course_team_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  SELECT c.agency_id, c.sub_account_id, NEW.id, c.id, 'team' FROM public.contacts c
  WHERE c.sub_account_id = NEW.sub_account_id AND c.team_user_id IS NOT NULL
  ON CONFLICT (course_id, contact_id) DO NOTHING;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_course_team_access() FROM public;
--> statement-breakpoint
CREATE TRIGGER team_course_access AFTER INSERT ON public.courses FOR EACH ROW EXECUTE FUNCTION app.on_course_team_access();
--> statement-breakpoint

CREATE FUNCTION app.on_community_team_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
  SELECT c.agency_id, c.sub_account_id, NEW.id, c.id, 'team' FROM public.contacts c
  WHERE c.sub_account_id = NEW.sub_account_id AND c.team_user_id IS NOT NULL
  ON CONFLICT (community_id, contact_id) DO NOTHING;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_community_team_access() FROM public;
--> statement-breakpoint
CREATE TRIGGER team_community_access AFTER INSERT ON public.communities FOR EACH ROW WHEN (NEW.course_id IS NULL)
EXECUTE FUNCTION app.on_community_team_access();
--> statement-breakpoint

-- ── Team access never starts automations ──────────────────────────────────────────────────────────────────────────

-- 0335's, skipping the team's access.
CREATE OR REPLACE FUNCTION app.on_course_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.source = 'team' THEN RETURN NULL; END IF;
  PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id,
    CASE WHEN NEW.status = 'active' THEN 'course_access_granted' ELSE 'course_access_removed' END, NEW.course_id::text, NULL);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.on_course_opened() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.source = 'team' THEN RETURN NULL; END IF;
  PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'course_started', NEW.course_id::text, NULL);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.on_community_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.source = 'team' THEN RETURN NULL; END IF;
  PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id,
    CASE WHEN NEW.status = 'active' THEN 'community_access_granted' ELSE 'community_access_removed' END, NEW.community_id::text, NULL);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.on_lesson_done() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_course uuid; v_contact uuid;
BEGIN
  SELECT l.course_id INTO v_course FROM public.course_lessons l WHERE l.id = NEW.lesson_id;
  SELECT e.contact_id INTO v_contact FROM public.course_enrollments e WHERE e.id = NEW.enrollment_id AND e.source <> 'team';
  IF v_course IS NULL OR v_contact IS NULL THEN RETURN NULL; END IF;
  PERFORM app.enroll_contact(NEW.sub_account_id, v_contact, 'lesson_completed', v_course::text, NULL);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.on_lesson_completed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_module uuid; v_course uuid; v_contact uuid; v_left int; v_number int;
BEGIN
  SELECT l.module_id, l.course_id INTO v_module, v_course FROM public.course_lessons l WHERE l.id = NEW.lesson_id;
  IF v_module IS NULL THEN RETURN NULL; END IF;
  SELECT e.contact_id INTO v_contact FROM public.course_enrollments e WHERE e.id = NEW.enrollment_id AND e.source <> 'team';
  IF v_contact IS NULL THEN RETURN NULL; END IF;
  SELECT count(*) INTO v_left FROM public.course_lessons l
  WHERE l.module_id = v_module
    AND NOT EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = NEW.enrollment_id AND p.lesson_id = l.id);
  IF v_left > 0 THEN RETURN NULL; END IF;
  SELECT n INTO v_number FROM (
    SELECT m.id, row_number() OVER (ORDER BY m.position, m.created_at, m.id) AS n FROM public.course_modules m WHERE m.course_id = v_course
  ) x WHERE x.id = v_module;
  PERFORM app.enroll_contact(NEW.sub_account_id, v_contact, 'module_completed', v_course::text || ':' || coalesce(v_number, 0)::text, NULL);
  IF NOT EXISTS (SELECT 1 FROM public.course_lessons l WHERE l.course_id = v_course
                 AND NOT EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = NEW.enrollment_id AND p.lesson_id = l.id)) THEN
    PERFORM app.enroll_contact(NEW.sub_account_id, v_contact, 'course_completed', v_course::text, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.on_quiz_submitted() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record;
BEGIN
  SELECT ce.contact_id, ce.course_id INTO e FROM public.course_enrollments ce WHERE ce.id = NEW.enrollment_id AND ce.source <> 'team';
  IF FOUND THEN
    PERFORM app.enroll_contact(NEW.sub_account_id, e.contact_id, 'quiz_submitted',
      e.course_id::text || ':' || CASE WHEN NEW.passed THEN 'passed' ELSE 'failed' END || ':' || NEW.score, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
-- "Signed in to the student portal" automations aren't for the team.
CREATE OR REPLACE FUNCTION app.student_signed_in(p_sub_account_id uuid, p_contact_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = p_sub_account_id AND c.team_user_id IS NULL) THEN RETURN; END IF;
  PERFORM app.enroll_contact(p_sub_account_id, p_contact_id, 'portal_login', NULL, NULL);
END; $$;
--> statement-breakpoint
-- A team contact made by app.team_portal_sync isn't a new contact for "Contact created", and the "Team" tag it gets or
-- loses isn't a tag change for automations. Everything else as 0312.
CREATE OR REPLACE FUNCTION app.on_contact_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t text; v_team boolean;
BEGIN
  IF coalesce(current_setting('app.merging', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  v_team := NEW.team_user_id IS NOT NULL OR (TG_OP = 'UPDATE' AND OLD.team_user_id IS NOT NULL);
  IF TG_OP = 'INSERT' AND NEW.team_user_id IS NULL THEN
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'contact_created', NULL, NULL);
  END IF;
  FOR t IN SELECT unnest(NEW.tags) EXCEPT SELECT unnest(CASE WHEN TG_OP = 'UPDATE' THEN OLD.tags ELSE '{}'::text[] END) LOOP
    CONTINUE WHEN v_team AND t = 'Team';
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'tag_added', NULL, t);
  END LOOP;
  IF TG_OP = 'UPDATE' THEN
    FOR t IN SELECT unnest(OLD.tags) EXCEPT SELECT unnest(NEW.tags) LOOP
      CONTINUE WHEN v_team AND t = 'Team';
      PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'tag_removed', NULL, t);
    END LOOP;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint

-- ── Team access alongside the other kinds ─────────────────────────────────────────────────────────────────────────

-- 0187's: a team enrollment in a bundle doesn't hand out bundle copies (the team already has every course).
CREATE OR REPLACE FUNCTION app.on_bundle_enrollment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_course uuid;
BEGIN
  IF NEW.source = 'team' THEN RETURN NULL; END IF;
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
-- 0148's: a course's group membership that comes from a team enrollment is the team's too, so it ends with it and
-- starts no "Community access granted" automation.
CREATE OR REPLACE FUNCTION app.sync_course_group_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE g record;
BEGIN
  SELECT id, agency_id, sub_account_id INTO g FROM public.communities WHERE course_id = NEW.course_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NEW.status = 'active' THEN
    INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
    VALUES (g.agency_id, g.sub_account_id, g.id, NEW.contact_id, CASE WHEN NEW.source = 'team' THEN 'team' ELSE 'course' END)
    ON CONFLICT (community_id, contact_id) DO UPDATE SET status = 'active' WHERE public.community_members.status <> 'active';
  ELSE
    UPDATE public.community_members SET status = 'removed'
    WHERE community_id = g.id AND contact_id = NEW.contact_id AND status = 'active' AND source <> 'manual';
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
-- 0187's: a payment or automation for a course the team contact has as the team makes it their own (so it stays when
-- their team access ends), as it does for a bundle's copy.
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
    source = CASE WHEN public.course_enrollments.source IN ('bundle', 'team') THEN EXCLUDED.source ELSE public.course_enrollments.source END
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- ── Team contacts don't count as members ──────────────────────────────────────────────────────────────────────────

-- Whether a contact has portal access other than the team's (a course, the main community or a group they bought,
-- were given or added to). Team contacts without it stay out of the leaderboard and announcement emails.
CREATE FUNCTION app.has_member_access(p_sub_account_id uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
                 WHERE e.contact_id = p_contact_id AND e.sub_account_id = p_sub_account_id AND e.status = 'active' AND e.source <> 'team' AND co.status = 'published')
      OR EXISTS (SELECT 1 FROM public.community_members m JOIN public.communities cm ON cm.id = m.community_id
                 WHERE m.contact_id = p_contact_id AND m.sub_account_id = p_sub_account_id AND m.status = 'active' AND m.source <> 'team' AND cm.status = 'published'
                   AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published')));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.has_member_access(uuid, uuid) FROM public;
--> statement-breakpoint
-- The portal's members (0148's: the directory, the leaderboard, the main community's announcement emails), without
-- the team's own access: a team member is one only with access of their own.
CREATE OR REPLACE FUNCTION app.portal_members(p_sub_account_id uuid) RETURNS TABLE (contact_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT e.contact_id FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
  WHERE e.sub_account_id = p_sub_account_id AND e.status = 'active' AND e.source <> 'team' AND co.status = 'published'
  UNION
  SELECT m.contact_id FROM public.community_members m JOIN public.communities x ON x.id = m.community_id
  WHERE m.sub_account_id = p_sub_account_id AND m.status = 'active' AND m.source <> 'team' AND x.status = 'published'
    AND (x.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = x.course_id AND gc.status = 'published'));
$$;
--> statement-breakpoint
-- 0152's, without team contacts unless they're also members in their own right.
CREATE OR REPLACE FUNCTION app.community_audience(p_community_id uuid) RETURNS TABLE (contact_id uuid, email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, lower(c.email) FROM public.communities cm
  JOIN public.contacts c ON c.sub_account_id = cm.sub_account_id
  WHERE cm.id = p_community_id AND cm.status = 'published' AND c.email IS NOT NULL AND c.unsubscribed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.member_profiles mp WHERE mp.contact_id = c.id AND NOT mp.notify_announcements)
    AND (c.team_user_id IS NULL OR app.has_member_access(cm.sub_account_id, c.id))
    AND CASE WHEN cm.kind = 'general' THEN c.id IN (SELECT pm.contact_id FROM app.portal_members(cm.sub_account_id) pm)
      ELSE EXISTS (SELECT 1 FROM public.community_members m WHERE m.community_id = cm.id AND m.contact_id = c.id AND m.status = 'active'
                     AND (c.team_user_id IS NULL OR m.source <> 'team'))
        OR EXISTS (SELECT 1 FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
                   WHERE e.course_id = cm.course_id AND e.contact_id = c.id AND e.status = 'active' AND e.source <> 'team' AND co.status = 'published') END;
$$;
--> statement-breakpoint
-- 0150's: members come from app.portal_members (above), so team access isn't ranked or counted; a team member
-- looking still sees their own points.
CREATE OR REPLACE FUNCTION app.student_leaderboard(p_sub_account_id uuid, p_contact_id uuid, p_period text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_since timestamptz := CASE p_period WHEN '7d' THEN now() - interval '7 days' WHEN '30d' THEN now() - interval '30 days' ELSE '-infinity'::timestamptz END;
  v jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  WITH m AS (SELECT pm.contact_id FROM app.portal_members(p_sub_account_id) pm),
  alltime AS (SELECT m.contact_id, coalesce(p.points, 0) AS pts FROM m LEFT JOIN app.community_points(p_sub_account_id, '-infinity') p ON p.contact_id = m.contact_id),
  period AS (SELECT m.contact_id, coalesce(p.points, 0) AS pts FROM m LEFT JOIN app.community_points(p_sub_account_id, v_since) p ON p.contact_id = m.contact_id),
  ranked AS (SELECT r.contact_id, r.pts, a.pts AS total, rank() OVER (ORDER BY r.pts DESC) AS rk FROM period r JOIN alltime a ON a.contact_id = r.contact_id),
  mine AS (SELECT coalesce((SELECT p.points FROM app.community_points(p_sub_account_id, '-infinity') p WHERE p.contact_id = p_contact_id), 0) AS total,
                  coalesce((SELECT p.points FROM app.community_points(p_sub_account_id, v_since) p WHERE p.contact_id = p_contact_id), 0) AS pts)
  SELECT jsonb_build_object(
    'period', CASE WHEN p_period IN ('7d', '30d') THEN p_period ELSE 'all' END,
    'members', (SELECT count(*) FROM m),
    'top', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', t.contact_id, 'name', app.member_display_name(t.contact_id), 'points', t.pts,
        'level', app.community_level(t.total), 'rank', t.rk, 'me', t.contact_id = p_contact_id) ORDER BY t.rk, t.contact_id)
      FROM (SELECT * FROM ranked WHERE pts > 0 ORDER BY pts DESC, contact_id LIMIT 20) t), '[]'::jsonb),
    'me', (SELECT jsonb_build_object('points', mine.total, 'level', app.community_level(mine.total), 'period_points', mine.pts,
        'rank', CASE WHEN r.pts > 0 THEN r.rk END) FROM mine LEFT JOIN ranked r ON r.contact_id = p_contact_id),
    'levels', (SELECT jsonb_agg(jsonb_build_object('level', l, 'members', (SELECT count(*) FROM alltime a WHERE app.community_level(a.pts) = l)) ORDER BY l)
      FROM generate_series(1, 9) l)
  ) INTO v;
  RETURN v;
END; $$;
--> statement-breakpoint

-- ── Profiles made only for the team aren't customers ──────────────────────────────────────────────────────────────

-- A contact made by app.team_portal_sync (source 'team', still linked) doesn't count against the plan's contact limit
-- (0300's agency_usage) and isn't sent broadcasts (0378's start_broadcast). A contact that was there before and was
-- linked by email keeps counting and receiving as it did.
CREATE OR REPLACE FUNCTION app.agency_usage(p_agency_id uuid, p_since timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE result jsonb;
BEGIN
  IF NOT (app.is_agency_member(p_agency_id) OR app.has_sub_account_in_agency(p_agency_id) OR app.is_platform_admin()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'plan', (SELECT plan FROM public.agencies WHERE id = p_agency_id),
    'sub_accounts', (SELECT count(*) FROM public.sub_accounts WHERE agency_id = p_agency_id AND deleted_at IS NULL),
    -- Profiles made only for the team's portal access (0926) don't count.
    'contacts', (SELECT count(*) FROM public.contacts WHERE agency_id = p_agency_id AND NOT (team_user_id IS NOT NULL AND source IS NOT DISTINCT FROM 'team')),
    'seats', (SELECT count(*) FROM (
                SELECT user_id FROM public.agency_members WHERE agency_id = p_agency_id
                UNION SELECT user_id FROM public.sub_account_members WHERE agency_id = p_agency_id) u),
    'pending_invites', (SELECT count(*) FROM public.invitations
                        WHERE agency_id = p_agency_id AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()),
    'metered', coalesce((SELECT jsonb_object_agg(meter, total) FROM (
                SELECT meter, sum(quantity) AS total FROM public.usage_events
                WHERE agency_id = p_agency_id AND occurred_at >= p_since GROUP BY meter) m), '{}'::jsonb)
  ) INTO result;
  RETURN result;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.start_broadcast(p_broadcast_id uuid, p_origin text, p_scheduled_at timestamp with time zone, p_contact_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  b record;
  v_tags text[];
  v_exclude text[];
  v_count int;
  v_ab jsonb;
  v_test int;
  v_split boolean := false;
BEGIN
  SELECT * INTO b FROM public.broadcasts WHERE id = p_broadcast_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can_manage_sub_account(b.sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF b.status NOT IN ('draft', 'scheduled') THEN RAISE EXCEPTION 'already sent' USING ERRCODE = '22023'; END IF;
  IF b.channel = 'email' AND (length(trim(b.subject)) = 0 OR length(trim(b.body)) = 0) THEN RAISE EXCEPTION 'subject and body required' USING ERRCODE = '22023'; END IF;
  IF b.channel = 'whatsapp' AND coalesce(b.template ->> 'name', '') = '' THEN RAISE EXCEPTION 'template required' USING ERRCODE = '22023'; END IF;
  IF p_contact_ids IS NOT NULL AND cardinality(p_contact_ids) > 200000 THEN RAISE EXCEPTION 'too many contacts' USING ERRCODE = '22023'; END IF;
  v_tags := ARRAY(SELECT lower(jsonb_array_elements_text(coalesce(b.audience -> 'tags', '[]'::jsonb))));
  v_exclude := ARRAY(SELECT lower(jsonb_array_elements_text(coalesce(b.audience -> 'excludeTags', '[]'::jsonb))));
  DELETE FROM public.broadcast_recipients WHERE broadcast_id = b.id;
  INSERT INTO public.broadcast_recipients (agency_id, sub_account_id, broadcast_id, contact_id, email)
  SELECT b.agency_id, b.sub_account_id, b.id, c.id, CASE WHEN b.channel = 'email' THEN lower(c.email) ELSE c.phone END
  FROM public.contacts c
  WHERE c.sub_account_id = b.sub_account_id
    AND (p_contact_ids IS NULL OR c.id = ANY (p_contact_ids))
    AND CASE WHEN b.channel = 'email' THEN c.email IS NOT NULL AND c.unsubscribed_at IS NULL
             ELSE length(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')) >= 8 END
    AND (cardinality(v_tags) = 0 OR EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = ANY (v_tags)))
    AND NOT EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = ANY (v_exclude))
    -- Profiles made only for the team's portal access (0926) aren't an audience.
    AND NOT (c.team_user_id IS NOT NULL AND c.source IS NOT DISTINCT FROM 'team')
  ON CONFLICT (broadcast_id, contact_id) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  -- A/B test: a random testPercent of the recipients get A or B (half each); the rest wait ('held') for the winner.
  v_ab := CASE WHEN b.channel = 'email' THEN b.ab_test END;
  IF v_ab IS NOT NULL AND v_count >= 2 THEN
    v_test := least(v_count, greatest(2, v_count * least(greatest(coalesce((v_ab ->> 'testPercent')::int, 20), 10), 100) / 100));
    WITH ranked AS (SELECT r.id, row_number() OVER (ORDER BY random()) AS n FROM public.broadcast_recipients r WHERE r.broadcast_id = b.id)
    UPDATE public.broadcast_recipients r SET
      variant = CASE WHEN ranked.n <= v_test THEN CASE WHEN ranked.n % 2 = 1 THEN 'a' ELSE 'b' END END,
      status = CASE WHEN ranked.n <= v_test THEN 'queued' ELSE 'held' END
    FROM ranked WHERE r.id = ranked.id;
    v_split := true;
  END IF;
  UPDATE public.broadcasts SET
    status = CASE WHEN p_scheduled_at IS NOT NULL AND p_scheduled_at > now() THEN 'scheduled' ELSE 'sending' END,
    scheduled_at = p_scheduled_at, origin = left(p_origin, 200), recipients = v_count, sent_count = 0, failed_count = 0,
    started_at = CASE WHEN p_scheduled_at IS NOT NULL AND p_scheduled_at > now() THEN NULL ELSE now() END,
    ab_winner = NULL,
    ab_decide_at = CASE WHEN v_split AND (p_scheduled_at IS NULL OR p_scheduled_at <= now()) THEN now() + make_interval(hours => app.broadcast_ab_wait_hours(v_ab)) END
  WHERE id = b.id;
  RETURN v_count;
END; $function$;
--> statement-breakpoint

-- ── Backfill: today's client-account members with Courses or Community ───────────────────────────────────────────
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT m.sub_account_id, m.user_id FROM public.memberships m
           JOIN public.sub_accounts s ON s.id = m.sub_account_id AND s.deleted_at IS NULL
           WHERE m.sub_account_id IS NOT NULL AND m.status = 'active' LOOP
    PERFORM app.team_portal_sync(r.sub_account_id, r.user_id, true);
  END LOOP;
END $$;
