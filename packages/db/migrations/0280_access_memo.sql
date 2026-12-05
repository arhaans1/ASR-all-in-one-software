-- Speed: RLS policies call app.has_module / app.can / app.platform_sub_access / app.data_scope once per row, with the
-- same arguments on every row of a list (about 80 µs per call: a 500-row list spent ~40 ms in these checks alone).
-- They are STABLE, so Postgres already promises they return the same result throughout one statement; this
-- migration remembers each answer for the rest of the statement instead of working it out again per row.
-- No permission changes: the rules themselves move unchanged into *_uncached copies, and the four functions keep
-- their OIDs (so all policies and callers keep pointing at them), signatures, owner, grants, SECURITY DEFINER and
-- search_path. packages/core/test/access-functions.test.ts ("access memo") compares cached and uncached answers for every person, place
-- and key, including after writes inside the same statement or transaction.
--
-- The memo is the transaction-local setting app.access_memo:
--   <statement start as epoch> <auth.uid()>\n<kind> <sub account> <key>=<answer>\n...
-- * It is only used while the first line matches, so it lasts one top-level statement and one signed-in person
--   (withUser's claims, including "Log in as", are part of the key).
-- * Any insert, update, delete or truncate on a table the rules read (the 14 tables below) clears it, row by row
--   and before other AFTER triggers run, so reads later in the same statement (plpgsql functions, triggers) see
--   the change exactly as before.
-- * Keys containing '=' or a newline, and NULL arguments, skip the memo (they could not be stored unambiguously).
-- * It starts again when it passes 4 KB, so statements over many accounts pay little for it.
-- Forging an entry would need set_config() in the same statement, which needs arbitrary SQL; whoever has that can
-- already set request.jwt.claims, so this adds no new trust.
CREATE OR REPLACE FUNCTION app.can_uncached(p_sub_account_id uuid, p_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  WITH perm AS (SELECT p.key, p.module, p.level, p.superadmin_only FROM public.permissions p WHERE p.key = p_key AND p.level IN ('sub_account', 'agency')),
  sa AS (SELECT s.agency_id, coalesce(s.billing_paused_at <= now(), false) AS paused
         FROM public.sub_accounts s JOIN public.agencies ag ON ag.id = s.agency_id AND ag.deleted_at IS NULL
         WHERE s.id = p_sub_account_id AND s.status = 'active' AND s.deleted_at IS NULL),
  ms AS (SELECT m.id FROM public.memberships m JOIN sa ON sa.agency_id = m.agency_id
         WHERE m.user_id = auth.uid() AND m.status = 'active'
           AND (m.sub_account_id IS NULL OR (m.sub_account_id = p_sub_account_id AND NOT sa.paused)))
  SELECT EXISTS (
    SELECT 1 FROM perm, sa
    WHERE (NOT perm.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = sa.agency_id AND k.permission_key = perm.key))
      AND (perm.level = 'agency' OR app.key_features_enabled(p_sub_account_id, perm.key, perm.module))
      AND EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.key))
      AND (perm.level = 'agency' OR perm.key = perm.module || '.view' OR EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.module || '.view')))));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.platform_sub_access_uncached(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (SELECT coalesce((SELECT app.platform_access(s.agency_id, s.id) FROM public.sub_accounts s WHERE s.id = p_sub_account_id), false));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.data_scope_uncached(p_sub_account_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT CASE WHEN bool_or(m.data_scope = 'all') THEN 'all' WHEN bool_or(m.data_scope = 'team') THEN 'team' WHEN bool_or(m.data_scope = 'assigned') THEN 'assigned' END
  FROM public.memberships m JOIN public.sub_accounts s ON s.id = p_sub_account_id AND s.agency_id = m.agency_id
  WHERE m.user_id = auth.uid() AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = p_sub_account_id));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.has_module_uncached(p_sub_account_id uuid, p_module text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT app.can_uncached(p_sub_account_id, p_module || '.view') OR (app.platform_sub_access_uncached(p_sub_account_id) AND app.key_features_enabled(p_sub_account_id, p_module || '.view', p_module)));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.can(p_sub_account_id uuid, p_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_head text;
  v_memo text;
  v_entry text;
  v_pos int;
  v_res boolean;
BEGIN
  IF p_sub_account_id IS NULL OR p_key IS NULL OR strpos(p_key, '=') > 0 OR strpos(p_key, E'\n') > 0 THEN
    RETURN app.can_uncached(p_sub_account_id, p_key);
  END IF;
  v_head := extract(epoch FROM statement_timestamp())::text || ' ' || coalesce(auth.uid()::text, '-') || E'\n';
  v_memo := coalesce(current_setting('app.access_memo', true), '');
  v_entry := E'\nc ' || p_sub_account_id::text || ' ' || p_key || '=';
  IF left(v_memo, length(v_head)) = v_head THEN
    v_pos := strpos(v_memo, v_entry);
    IF v_pos > 0 THEN
      RETURN CASE substr(v_memo, v_pos + length(v_entry), 1) WHEN 't' THEN true WHEN 'f' THEN false END;
    END IF;
    IF length(v_memo) > 4096 THEN
      v_memo := v_head;
    END IF;
  ELSE
    v_memo := v_head;
  END IF;
  v_res := app.can_uncached(p_sub_account_id, p_key);
  PERFORM set_config('app.access_memo', v_memo || substr(v_entry, 2) || CASE WHEN v_res THEN 't' WHEN NOT v_res THEN 'f' ELSE 'n' END || E'\n', true);
  RETURN v_res;
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.platform_sub_access(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_head text;
  v_memo text;
  v_entry text;
  v_pos int;
  v_res boolean;
BEGIN
  IF p_sub_account_id IS NULL THEN
    RETURN app.platform_sub_access_uncached(p_sub_account_id);
  END IF;
  v_head := extract(epoch FROM statement_timestamp())::text || ' ' || coalesce(auth.uid()::text, '-') || E'\n';
  v_memo := coalesce(current_setting('app.access_memo', true), '');
  v_entry := E'\np ' || p_sub_account_id::text || ' ' || '' || '=';
  IF left(v_memo, length(v_head)) = v_head THEN
    v_pos := strpos(v_memo, v_entry);
    IF v_pos > 0 THEN
      RETURN CASE substr(v_memo, v_pos + length(v_entry), 1) WHEN 't' THEN true WHEN 'f' THEN false END;
    END IF;
    IF length(v_memo) > 4096 THEN
      v_memo := v_head;
    END IF;
  ELSE
    v_memo := v_head;
  END IF;
  v_res := app.platform_sub_access_uncached(p_sub_account_id);
  PERFORM set_config('app.access_memo', v_memo || substr(v_entry, 2) || CASE WHEN v_res THEN 't' WHEN NOT v_res THEN 'f' ELSE 'n' END || E'\n', true);
  RETURN v_res;
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.data_scope(p_sub_account_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_head text;
  v_memo text;
  v_entry text;
  v_pos int;
  v_res text;
BEGIN
  IF p_sub_account_id IS NULL THEN
    RETURN app.data_scope_uncached(p_sub_account_id);
  END IF;
  v_head := extract(epoch FROM statement_timestamp())::text || ' ' || coalesce(auth.uid()::text, '-') || E'\n';
  v_memo := coalesce(current_setting('app.access_memo', true), '');
  v_entry := E'\nd ' || p_sub_account_id::text || ' ' || '' || '=';
  IF left(v_memo, length(v_head)) = v_head THEN
    v_pos := strpos(v_memo, v_entry);
    IF v_pos > 0 THEN
      RETURN CASE substr(v_memo, v_pos + length(v_entry), 1) WHEN 'a' THEN 'all' WHEN 't' THEN 'team' WHEN 's' THEN 'assigned' END;
    END IF;
    IF length(v_memo) > 4096 THEN
      v_memo := v_head;
    END IF;
  ELSE
    v_memo := v_head;
  END IF;
  v_res := app.data_scope_uncached(p_sub_account_id);
  PERFORM set_config('app.access_memo', v_memo || substr(v_entry, 2) || CASE v_res WHEN 'all' THEN 'a' WHEN 'team' THEN 't' WHEN 'assigned' THEN 's' ELSE 'n' END || E'\n', true);
  RETURN v_res;
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.has_module(p_sub_account_id uuid, p_module text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_head text;
  v_memo text;
  v_entry text;
  v_pos int;
  v_res boolean;
BEGIN
  IF p_sub_account_id IS NULL OR p_module IS NULL OR strpos(p_module, '=') > 0 OR strpos(p_module, E'\n') > 0 THEN
    RETURN app.has_module_uncached(p_sub_account_id, p_module);
  END IF;
  v_head := extract(epoch FROM statement_timestamp())::text || ' ' || coalesce(auth.uid()::text, '-') || E'\n';
  v_memo := coalesce(current_setting('app.access_memo', true), '');
  v_entry := E'\nm ' || p_sub_account_id::text || ' ' || p_module || '=';
  IF left(v_memo, length(v_head)) = v_head THEN
    v_pos := strpos(v_memo, v_entry);
    IF v_pos > 0 THEN
      RETURN CASE substr(v_memo, v_pos + length(v_entry), 1) WHEN 't' THEN true WHEN 'f' THEN false END;
    END IF;
    IF length(v_memo) > 4096 THEN
      v_memo := v_head;
    END IF;
  ELSE
    v_memo := v_head;
  END IF;
  v_res := app.has_module_uncached(p_sub_account_id, p_module);
  PERFORM set_config('app.access_memo', v_memo || substr(v_entry, 2) || CASE WHEN v_res THEN 't' WHEN NOT v_res THEN 'f' ELSE 'n' END || E'\n', true);
  RETURN v_res;
END
$function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.can_uncached(uuid, text), app.platform_sub_access_uncached(uuid), app.data_scope_uncached(uuid), app.has_module_uncached(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_uncached(uuid, text), app.platform_sub_access_uncached(uuid), app.data_scope_uncached(uuid), app.has_module_uncached(uuid, text) TO authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.reset_access_memo()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM set_config('app.access_memo', '', true);
  RETURN NULL;
END
$function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.reset_access_memo() FROM public;
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.agencies FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.agencies FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.agency_feature_overrides FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.agency_feature_overrides FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.agency_superadmin_keys FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.agency_superadmin_keys FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.features FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.features FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.membership_overrides FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.membership_overrides FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.memberships FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.memberships FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.permissions FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.permissions FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.plan_features FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.plan_features FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.plans FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.plans FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.platform_admins FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.platform_admins FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.role_permissions FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.role_permissions FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.sub_account_features FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.sub_account_features FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.sub_accounts FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.sub_accounts FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.support_grants FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.support_grants FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();

