-- Invitations remember a picked role; it goes back to none if the role is deleted without a replacement.
ALTER TABLE public.invitations ADD CONSTRAINT invitations_role_id_fk FOREIGN KEY (role_id) REFERENCES public.roles(id) ON DELETE SET NULL;
--> statement-breakpoint

-- Sub-account role templates (docs/HIERARCHY.md "Sub-account roles"): client accounts keep their own custom roles,
-- agencies can push their client roles to every client account, and invitations can carry a role.

-- Who may change a custom role: the platform owner, the agency's team managers, or (for a client account's own
-- role) someone who manages that account's users and ranks at least as high as the role.
CREATE OR REPLACE FUNCTION app.role_editable(p_role_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND NOT is_system;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN app.is_platform_owner() OR app.can_agency(r.agency_id, 'team.manage')
    OR (r.sub_account_id IS NOT NULL AND app.can(r.sub_account_id, 'users.manage_users') AND r.rank <= app.actor_rank(r.agency_id, r.sub_account_id));
END $function$;
--> statement-breakpoint

-- A role can be given in a membership or invitation in this place (same rules as app.set_membership, plus the
-- client account a sub-account role belongs to).
CREATE OR REPLACE FUNCTION app.role_fits(p_role_id uuid, p_agency_id uuid, p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.roles r WHERE r.id = p_role_id AND r.level <> 'platform'
    AND (r.agency_id IS NULL OR r.agency_id = p_agency_id)
    AND (r.sub_account_id IS NULL OR r.sub_account_id IS NOT DISTINCT FROM p_sub_account_id)
    AND (p_sub_account_id IS NOT NULL OR r.level = 'agency'));
END $function$;
--> statement-breakpoint

-- Every key of a role is one the signed-in user holds in that place (you can't hand out more than you have).
CREATE OR REPLACE FUNCTION app.actor_holds_role(p_role_id uuid, p_agency_id uuid, p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN NOT EXISTS (SELECT 1 FROM public.role_permissions rp WHERE rp.role_id = p_role_id
    AND NOT coalesce(app.actor_holds(p_agency_id, p_sub_account_id, rp.permission_key), false));
END $function$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.update_role(p_role_id uuid, p_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT app.role_editable(p_role_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 60 THEN RAISE EXCEPTION 'name the role' USING ERRCODE = '22023'; END IF;
  UPDATE public.roles SET name = trim(p_name) WHERE id = p_role_id;
END; $function$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.set_role_permission(p_role_id uuid, p_key text, p_on boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r record; p record;
BEGIN
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND NOT is_system;
  IF NOT FOUND OR NOT app.role_editable(p_role_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO p FROM public.permissions WHERE key = p_key;
  IF NOT FOUND OR p.level = 'platform' OR (r.level = 'sub_account' AND p.level <> 'sub_account') THEN RAISE EXCEPTION 'that permission doesn''t fit this role' USING ERRCODE = '22023'; END IF;
  IF NOT p_on THEN
    DELETE FROM public.role_permissions WHERE role_id = p_role_id AND permission_key = p_key;
    RETURN;
  END IF;
  IF p.superadmin_only AND NOT EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = r.agency_id AND k.permission_key = p_key) THEN
    RAISE EXCEPTION 'only the platform owner can switch this on for your agency' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce(app.actor_holds(r.agency_id, r.sub_account_id, p_key), false) THEN RAISE EXCEPTION 'you can''t give a permission you don''t have' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.role_permissions (role_id, permission_key) VALUES (p_role_id, p_key) ON CONFLICT DO NOTHING;
END; $function$;
--> statement-breakpoint

-- A client account's own role, cloned from a system role, one of the agency's client roles or another of its own.
-- It never starts above the creator: rank capped at theirs, and only keys they hold are copied.
CREATE OR REPLACE FUNCTION app.create_sub_account_role(p_sub_account_id uuid, p_name text, p_clone_from uuid, p_data_scope text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE s record; src record; v_id uuid;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id AND deleted_at IS NULL;
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(s.agency_id, 'team.manage') OR app.can(s.id, 'users.manage_users')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO src FROM public.roles WHERE id = p_clone_from AND level = 'sub_account'
    AND (is_system OR (agency_id = s.agency_id AND (sub_account_id IS NULL OR sub_account_id = s.id)));
  IF NOT FOUND THEN RAISE EXCEPTION 'pick a role to start from' USING ERRCODE = '22023'; END IF;
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 60 THEN RAISE EXCEPTION 'name the role' USING ERRCODE = '22023'; END IF;
  IF p_data_scope IS NOT NULL AND p_data_scope NOT IN ('all', 'team', 'assigned') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.roles (level, agency_id, sub_account_id, name, is_system, cloned_from, rank, data_scope)
  VALUES ('sub_account', s.agency_id, s.id, trim(p_name), false, src.id, least(src.rank, app.actor_rank(s.agency_id, s.id)), coalesce(p_data_scope, src.data_scope))
  RETURNING id INTO v_id;
  INSERT INTO public.role_permissions (role_id, permission_key)
  SELECT v_id, rp.permission_key FROM public.role_permissions rp JOIN public.permissions p ON p.key = rp.permission_key
  WHERE rp.role_id = src.id AND p.level = 'sub_account'
    AND (NOT p.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = s.agency_id AND k.permission_key = p.key))
    AND coalesce(app.actor_holds(s.agency_id, s.id, rp.permission_key), false);
  RETURN v_id;
END; $function$;
--> statement-breakpoint

-- Save a custom role in one go: name, the records its holders see, and its full set of keys. Applies to everyone
-- holding it (their data scope follows the role's when it has one). Returns how many people hold it.
CREATE OR REPLACE FUNCTION app.save_role(p_role_id uuid, p_name text, p_data_scope text, p_keys text[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r record; k text; v_n integer;
BEGIN
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND NOT is_system;
  IF NOT FOUND OR NOT app.role_editable(p_role_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 60 THEN RAISE EXCEPTION 'name the role' USING ERRCODE = '22023'; END IF;
  IF p_data_scope IS NOT NULL AND p_data_scope NOT IN ('all', 'team', 'assigned') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF coalesce(array_length(p_keys, 1), 0) > 500 THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  -- Keys being added go through the same checks as app.set_role_permission.
  FOR k IN SELECT DISTINCT x FROM unnest(coalesce(p_keys, '{}')) x
           WHERE NOT EXISTS (SELECT 1 FROM public.role_permissions rp WHERE rp.role_id = p_role_id AND rp.permission_key = x) LOOP
    PERFORM app.set_role_permission(p_role_id, k, true);
  END LOOP;
  DELETE FROM public.role_permissions WHERE role_id = p_role_id AND permission_key <> ALL (coalesce(p_keys, '{}'));
  UPDATE public.roles SET name = trim(p_name), data_scope = p_data_scope WHERE id = p_role_id;
  IF p_data_scope IS NOT NULL THEN
    UPDATE public.memberships SET data_scope = p_data_scope WHERE role_id = p_role_id AND data_scope <> p_data_scope;
  END IF;
  SELECT count(*)::int INTO v_n FROM public.memberships WHERE role_id = p_role_id;
  RETURN v_n;
END; $function$;
--> statement-breakpoint

-- Delete a custom role. Anyone holding it (and pending invitations) moves to p_replacement, which must fit each
-- of their places and not outrank the person deleting.
CREATE OR REPLACE FUNCTION app.delete_role(p_role_id uuid, p_replacement uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r record; rep record;
BEGIN
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND NOT is_system;
  IF NOT FOUND OR NOT app.role_editable(p_role_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.memberships WHERE role_id = p_role_id) OR EXISTS (SELECT 1 FROM public.invitations WHERE role_id = p_role_id AND accepted_at IS NULL AND revoked_at IS NULL) THEN
    IF p_replacement IS NULL THEN RAISE EXCEPTION 'pick a role for the people who hold this one' USING ERRCODE = '23503'; END IF;
    SELECT * INTO rep FROM public.roles WHERE id = p_replacement AND id <> p_role_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'pick a different role to move them to' USING ERRCODE = '22023'; END IF;
    IF EXISTS (SELECT 1 FROM public.memberships m WHERE m.role_id = p_role_id
               AND (NOT app.role_fits(p_replacement, m.agency_id, m.sub_account_id) OR (m.sub_account_id IS NOT NULL AND rep.level <> 'sub_account' AND r.level = 'sub_account')))
       OR EXISTS (SELECT 1 FROM public.invitations i WHERE i.role_id = p_role_id AND i.accepted_at IS NULL AND i.revoked_at IS NULL
               AND (rep.level <> 'sub_account' OR NOT app.role_fits(p_replacement, i.agency_id, i.sub_account_id))) THEN
      RAISE EXCEPTION 'that role can''t be used for everyone who holds this one' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.memberships m WHERE m.role_id = p_role_id AND rep.rank > app.actor_rank(m.agency_id, m.sub_account_id)) THEN
      RAISE EXCEPTION 'you can''t give a role above your own' USING ERRCODE = '42501';
    END IF;
    IF NOT rep.is_system AND EXISTS (SELECT 1 FROM public.memberships m WHERE m.role_id = p_role_id AND m.sub_account_id IS NOT NULL
                                     AND NOT app.actor_holds_role(p_replacement, m.agency_id, m.sub_account_id)) THEN
      RAISE EXCEPTION 'that role has permissions you don''t have' USING ERRCODE = '42501';
    END IF;
    UPDATE public.memberships SET role_id = p_replacement, data_scope = coalesce(rep.data_scope, data_scope) WHERE role_id = p_role_id;
    UPDATE public.invitations SET role_id = p_replacement, data_scope = coalesce(rep.data_scope, data_scope)
    WHERE role_id = p_role_id AND accepted_at IS NULL AND revoked_at IS NULL;
  END IF;
  DELETE FROM public.roles WHERE id = p_role_id;
END; $function$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.delete_role(p_role_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM app.delete_role(p_role_id, NULL::uuid);
END; $function$;
--> statement-breakpoint

-- Copy one of the agency's client roles into a client account (or bring an existing copy back in line).
CREATE OR REPLACE FUNCTION app.copy_role_to_sub_account(p_role_id uuid, p_sub_account_id uuid, p_overwrite boolean)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r record; v_copy uuid;
BEGIN
  SELECT * INTO r FROM public.roles WHERE id = p_role_id;
  SELECT id INTO v_copy FROM public.roles WHERE pushed_from = p_role_id AND sub_account_id = p_sub_account_id;
  IF v_copy IS NULL THEN
    INSERT INTO public.roles (level, agency_id, sub_account_id, name, is_system, cloned_from, pushed_from, rank, data_scope)
    VALUES ('sub_account', r.agency_id, p_sub_account_id, r.name, false, r.id, r.id, r.rank, r.data_scope)
    RETURNING id INTO v_copy;
    INSERT INTO public.role_permissions (role_id, permission_key) SELECT v_copy, permission_key FROM public.role_permissions WHERE role_id = p_role_id;
    RETURN 'created';
  END IF;
  IF NOT p_overwrite THEN RETURN 'kept'; END IF;
  UPDATE public.roles SET name = r.name, rank = r.rank, data_scope = r.data_scope WHERE id = v_copy;
  DELETE FROM public.role_permissions WHERE role_id = v_copy AND permission_key NOT IN (SELECT permission_key FROM public.role_permissions WHERE role_id = p_role_id);
  INSERT INTO public.role_permissions (role_id, permission_key) SELECT v_copy, permission_key FROM public.role_permissions WHERE role_id = p_role_id ON CONFLICT DO NOTHING;
  IF r.data_scope IS NOT NULL THEN UPDATE public.memberships SET data_scope = r.data_scope WHERE role_id = v_copy AND data_scope <> r.data_scope; END IF;
  RETURN 'updated';
END; $function$;
--> statement-breakpoint

-- The agency makes one of its client roles a default: every client account gets its own copy now, and new client
-- accounts get one when they're created. p_overwrite also brings copies already there back in line.
-- p_on = false only stops adding it to new client accounts (copies stay).
CREATE OR REPLACE FUNCTION app.set_role_default(p_role_id uuid, p_on boolean, p_overwrite boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r record; s record; v text; v_created int := 0; v_updated int := 0;
BEGIN
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND NOT is_system AND sub_account_id IS NULL;
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(r.agency_id, 'team.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF r.level <> 'sub_account' THEN RAISE EXCEPTION 'only client account roles can be pushed to client accounts' USING ERRCODE = '22023'; END IF;
  UPDATE public.roles SET push_default = p_on WHERE id = p_role_id;
  IF NOT p_on THEN RETURN jsonb_build_object('created', 0, 'updated', 0); END IF;
  FOR s IN SELECT id FROM public.sub_accounts WHERE agency_id = r.agency_id AND deleted_at IS NULL LOOP
    v := app.copy_role_to_sub_account(p_role_id, s.id, coalesce(p_overwrite, false));
    IF v = 'created' THEN v_created := v_created + 1; ELSIF v = 'updated' THEN v_updated := v_updated + 1; END IF;
  END LOOP;
  RETURN jsonb_build_object('created', v_created, 'updated', v_updated);
END; $function$;
--> statement-breakpoint

-- New client accounts get the agency's default roles.
CREATE OR REPLACE FUNCTION app.copy_default_roles()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM public.roles WHERE agency_id = NEW.agency_id AND push_default AND sub_account_id IS NULL AND level = 'sub_account' LOOP
    PERFORM app.copy_role_to_sub_account(r.id, NEW.id, false);
  END LOOP;
  RETURN NULL;
END; $function$;
--> statement-breakpoint
CREATE TRIGGER copy_default_roles AFTER INSERT ON public.sub_accounts FOR EACH ROW EXECUTE FUNCTION app.copy_default_roles();
--> statement-breakpoint

-- Memberships: a client account's own role only in that account; giving a custom role in a client account needs
-- every key of it (only when the role changes).
CREATE OR REPLACE FUNCTION app.set_membership(p_membership_id uuid, p_role_id uuid, p_data_scope text, p_status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE m record; r record;
BEGIN
  SELECT * INTO m FROM public.memberships WHERE id = p_membership_id;
  IF NOT FOUND OR NOT coalesce(app.can_manage_membership(p_membership_id), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND (agency_id IS NULL OR agency_id = m.agency_id);
  IF NOT FOUND OR r.level = 'platform' OR (m.sub_account_id IS NULL AND r.level <> 'agency') OR NOT app.role_fits(p_role_id, m.agency_id, m.sub_account_id) THEN
    RAISE EXCEPTION 'that role can''t be used here' USING ERRCODE = '22023';
  END IF;
  IF r.rank > app.actor_rank(m.agency_id, m.sub_account_id) THEN RAISE EXCEPTION 'you can''t give a role above your own' USING ERRCODE = '42501'; END IF;
  IF p_role_id <> m.role_id AND NOT r.is_system AND m.sub_account_id IS NOT NULL AND NOT app.actor_holds_role(p_role_id, m.agency_id, m.sub_account_id) THEN
    RAISE EXCEPTION 'that role has permissions you don''t have' USING ERRCODE = '42501';
  END IF;
  IF p_data_scope NOT IN ('all', 'team', 'assigned') OR p_status NOT IN ('active', 'suspended') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  UPDATE public.memberships SET role_id = p_role_id, data_scope = p_data_scope, status = p_status WHERE id = p_membership_id;
END; $function$;
--> statement-breakpoint

-- Invitations with a role: checked like app.set_membership when the role is set or changed by a person.
CREATE OR REPLACE FUNCTION app.check_invitation_role()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r record;
BEGIN
  IF NEW.role_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.role_id IS NOT DISTINCT FROM OLD.role_id) THEN RETURN NEW; END IF;
  SELECT * INTO r FROM public.roles WHERE id = NEW.role_id;
  IF NEW.sub_account_id IS NULL OR NOT FOUND OR r.level <> 'sub_account' OR NOT app.role_fits(NEW.role_id, NEW.agency_id, NEW.sub_account_id) THEN
    RAISE EXCEPTION 'that role can''t be used here' USING ERRCODE = '22023';
  END IF;
  IF r.rank > app.actor_rank(NEW.agency_id, NEW.sub_account_id) THEN RAISE EXCEPTION 'you can''t give a role above your own' USING ERRCODE = '42501'; END IF;
  IF NOT r.is_system AND NOT app.actor_holds_role(NEW.role_id, NEW.agency_id, NEW.sub_account_id) THEN
    RAISE EXCEPTION 'that role has permissions you don''t have' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END; $function$;
--> statement-breakpoint
CREATE TRIGGER check_role BEFORE INSERT OR UPDATE OF role_id ON public.invitations FOR EACH ROW EXECUTE FUNCTION app.check_invitation_role();
--> statement-breakpoint

-- Accepting an invitation with a role: the membership takes the role (and its records setting); the invitation's
-- modules are the tweaks: modules the role lacks are allowed, the role's modules left unticked are denied.
CREATE OR REPLACE FUNCTION app.accept_invitation(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_email text;
  v_membership uuid;
  inv public.invitations%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO inv FROM public.invitations
   WHERE token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invitation not found' USING ERRCODE = 'P0002';
  END IF;
  IF inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'invitation already used' USING ERRCODE = '22023';
  END IF;
  IF inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'invitation revoked' USING ERRCODE = '22023';
  END IF;
  IF inv.expires_at < now() THEN
    RAISE EXCEPTION 'invitation expired' USING ERRCODE = '22023';
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_user;
  IF lower(coalesce(v_email, '')) <> lower(inv.email) THEN
    RAISE EXCEPTION 'invitation is for a different email' USING ERRCODE = '42501';
  END IF;

  IF inv.sub_account_id IS NULL THEN
    INSERT INTO public.agency_members (agency_id, user_id, role)
    VALUES (inv.agency_id, v_user, inv.agency_role)
    ON CONFLICT (agency_id, user_id) DO UPDATE SET role = EXCLUDED.role;
  ELSE
    INSERT INTO public.sub_account_members (sub_account_id, agency_id, user_id, role, modules)
    VALUES (inv.sub_account_id, inv.agency_id, v_user, inv.sub_account_role, inv.modules)
    ON CONFLICT (sub_account_id, user_id) DO UPDATE SET role = EXCLUDED.role, modules = EXCLUDED.modules;
    IF inv.membership_role IS NOT NULL THEN
      UPDATE public.memberships SET role_id = app.system_role_id(inv.membership_role)
      WHERE user_id = v_user AND sub_account_id = inv.sub_account_id;
    END IF;
    IF inv.role_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.roles r WHERE r.id = inv.role_id AND app.role_fits(r.id, inv.agency_id, inv.sub_account_id)) THEN
      UPDATE public.memberships SET role_id = inv.role_id, data_scope = coalesce(inv.data_scope, data_scope)
      WHERE user_id = v_user AND sub_account_id = inv.sub_account_id
      RETURNING id INTO v_membership;
      IF v_membership IS NOT NULL THEN
        DELETE FROM public.membership_overrides o WHERE o.membership_id = v_membership;
        INSERT INTO public.membership_overrides (membership_id, permission_key, effect)
        SELECT v_membership, p.key, 'allow' FROM public.permissions p
        WHERE p.level = 'sub_account' AND p.module = ANY (inv.modules) AND NOT p.is_sensitive
          AND NOT EXISTS (SELECT 1 FROM public.role_permissions rp WHERE rp.role_id = inv.role_id AND rp.permission_key = p.module || '.view')
        UNION
        SELECT v_membership, rp.permission_key, 'deny' FROM public.role_permissions rp JOIN public.permissions p ON p.key = rp.permission_key
        WHERE rp.role_id = inv.role_id AND p.key = p.module || '.view' AND p.module <> ALL (inv.modules)
          AND p.module NOT IN ('dashboard', 'media', 'settings', 'users') -- not offered as module ticks in the invite
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END IF;

  UPDATE public.invitations SET accepted_at = now(), accepted_by = v_user WHERE id = inv.id;
  RETURN jsonb_build_object('agency_id', inv.agency_id, 'sub_account_id', inv.sub_account_id);
END;
$function$;
--> statement-breakpoint

-- Who sees which roles: system roles, everyone; the agency's roles, its team; the agency's client roles, people on
-- its client accounts; a client account's own roles, people who can open that account.
ALTER POLICY roles_select ON public.roles USING (
  agency_id IS NULL OR app.is_agency_member(agency_id)
  OR (sub_account_id IS NULL AND level = 'sub_account' AND app.has_sub_account_in_agency(agency_id))
  OR (sub_account_id IS NOT NULL AND app.can_access_sub_account(sub_account_id)));
--> statement-breakpoint
ALTER POLICY role_permissions_select ON public.role_permissions USING (
  EXISTS (SELECT 1 FROM public.roles r WHERE r.id = role_permissions.role_id));
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.role_editable(uuid), app.role_fits(uuid, uuid, uuid), app.actor_holds_role(uuid, uuid, uuid),
  app.create_sub_account_role(uuid, text, uuid, text), app.save_role(uuid, text, text, text[]), app.delete_role(uuid, uuid),
  app.copy_role_to_sub_account(uuid, uuid, boolean), app.set_role_default(uuid, boolean, boolean), app.copy_default_roles(), app.check_invitation_role() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.create_sub_account_role(uuid, text, uuid, text), app.save_role(uuid, text, text, text[]), app.delete_role(uuid, uuid),
  app.set_role_default(uuid, boolean, boolean), app.role_editable(uuid) TO authenticated;
