-- Edit and delete agencies (platform admin) and client accounts (agency, sub_accounts.delete).
-- Deleting archives: deleted_at is set, the place's memberships become 'archived' (so every membership helper
-- stops granting access and nobody can sign in), it is hidden from lists, its public pages, forms, checkouts,
-- calendars, webinars and chat widget stop answering and nothing more is sent from it. It can be restored for
-- 30 days; after that app.purge_archived() (the jobs tick) deletes it for good, with everything in it.

-- Live = neither the client account nor its agency is archived.
CREATE FUNCTION app.sub_account_live(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.sub_accounts s JOIN public.agencies a ON a.id = s.agency_id
    WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL AND a.deleted_at IS NULL);
$$;
--> statement-breakpoint
CREATE FUNCTION app.agency_live(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = p_agency_id AND a.deleted_at IS NULL);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sub_account_live(uuid), app.agency_live(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.sub_account_live(uuid), app.agency_live(uuid) TO authenticated, app_service;
--> statement-breakpoint

-- No one gets (or gets back) active access to an archived place: new memberships are refused and a
-- membership there can't be switched back on until the place is restored.
CREATE FUNCTION app.memberships_not_archived() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status = 'active' AND (NOT app.agency_live(NEW.agency_id)
     OR (NEW.sub_account_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = NEW.sub_account_id AND s.deleted_at IS NOT NULL))) THEN
    RAISE EXCEPTION 'this account was deleted' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.memberships_not_archived() FROM public;
--> statement-breakpoint
CREATE TRIGGER not_archived BEFORE INSERT OR UPDATE OF status ON public.memberships FOR EACH ROW EXECUTE FUNCTION app.memberships_not_archived();
--> statement-breakpoint

-- app.can: nothing is granted in an archived client account (agency-wide staff included).
CREATE OR REPLACE FUNCTION app.can(p_sub_account_id uuid, p_key text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      AND (perm.level = 'agency' OR perm.key = perm.module || '.view' OR EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.module || '.view'))));
$function$;
--> statement-breakpoint

-- Support grants and owner visits don't open archived places.
CREATE OR REPLACE FUNCTION app.platform_access(p_agency_id uuid, p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT app.is_platform_admin() AND app.agency_live(p_agency_id)
    AND (p_sub_account_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.deleted_at IS NOT NULL))
    AND EXISTS (
    SELECT 1 FROM public.support_grants g
    WHERE g.platform_user_id = auth.uid() AND g.agency_id = p_agency_id AND g.revoked_at IS NULL AND g.expires_at > now()
      AND (g.sub_account_id IS NULL OR g.sub_account_id = p_sub_account_id));
$function$;
--> statement-breakpoint

-- ── Agencies (platform admin) ───────────────────────────────────────────────────────

-- Name and branding (logo, colour). The URL name (slug) never changes.
CREATE FUNCTION app.update_agency(p_agency_id uuid, p_name text, p_logo_url text, p_primary_color text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text := btrim(coalesce(p_name, '')); v_logo text := nullif(btrim(coalesce(p_logo_url, '')), ''); v_color text := nullif(btrim(coalesce(p_primary_color, '')), '');
BEGIN
  IF NOT app.is_platform_admin() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF length(v_name) < 2 OR length(v_name) > 100 THEN RAISE EXCEPTION 'the agency name must be 2 to 100 characters' USING ERRCODE = '22023'; END IF;
  IF v_logo IS NOT NULL AND (v_logo !~ '^https://' OR length(v_logo) > 2000) THEN RAISE EXCEPTION 'the logo must be an https:// link' USING ERRCODE = '22023'; END IF;
  IF v_color IS NOT NULL AND v_color !~ '^#[0-9a-fA-F]{6}$' THEN RAISE EXCEPTION 'the brand colour must look like #2563eb' USING ERRCODE = '22023'; END IF;
  UPDATE public.agencies SET name = v_name,
    branding = (branding - 'logoUrl' - 'primaryColor')
      || CASE WHEN v_logo IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('logoUrl', v_logo) END
      || CASE WHEN v_color IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('primaryColor', lower(v_color)) END
  WHERE id = p_agency_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'agency not found' USING ERRCODE = 'P0002'; END IF;
END; $$;
--> statement-breakpoint

-- Archive an agency (type its name to confirm): its people lose access straight away, support grants end.
CREATE FUNCTION app.archive_agency(p_agency_id uuid, p_confirm text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.agencies%ROWTYPE;
BEGIN
  IF NOT app.is_platform_admin() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO a FROM public.agencies WHERE id = p_agency_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'agency not found' USING ERRCODE = 'P0002'; END IF;
  IF a.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'this agency is already deleted' USING ERRCODE = '22023'; END IF;
  IF btrim(coalesce(p_confirm, '')) <> btrim(a.name) THEN RAISE EXCEPTION 'type the agency''s name exactly to confirm' USING ERRCODE = '22023'; END IF;
  UPDATE public.agencies SET deleted_at = now(), deleted_by = auth.uid() WHERE id = a.id;
  UPDATE public.memberships SET status = 'archived' WHERE agency_id = a.id AND status = 'active';
  UPDATE public.support_grants SET revoked_at = now() WHERE agency_id = a.id AND revoked_at IS NULL AND expires_at > now();
END; $$;
--> statement-breakpoint

CREATE FUNCTION app.restore_agency(p_agency_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.agencies%ROWTYPE;
BEGIN
  IF NOT app.is_platform_admin() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO a FROM public.agencies WHERE id = p_agency_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'agency not found' USING ERRCODE = 'P0002'; END IF;
  IF a.deleted_at IS NULL THEN RAISE EXCEPTION 'this agency isn''t deleted' USING ERRCODE = '22023'; END IF;
  IF a.deleted_at < now() - interval '30 days' THEN RAISE EXCEPTION 'it was deleted more than 30 days ago and can no longer be restored' USING ERRCODE = '22023'; END IF;
  UPDATE public.agencies SET deleted_at = NULL, deleted_by = NULL WHERE id = a.id;
  -- Client accounts deleted on their own stay deleted (restore them from the agency's client accounts).
  UPDATE public.memberships m SET status = 'active' WHERE m.agency_id = a.id AND m.status = 'archived'
    AND (m.sub_account_id IS NULL OR EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = m.sub_account_id AND s.deleted_at IS NULL));
END; $$;
--> statement-breakpoint

-- Platform listing: archived agencies too, with when (and by whom) they were deleted.
DROP FUNCTION app.platform_agencies();
--> statement-breakpoint
CREATE FUNCTION app.platform_agencies()
 RETURNS TABLE(id uuid, name text, slug text, plan text, created_at timestamp with time zone, sub_accounts integer, members integer, deleted_at timestamp with time zone, branding jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT app.is_platform_admin() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT a.id, a.name, a.slug, a.plan, a.created_at,
    (SELECT count(*)::int FROM public.sub_accounts s WHERE s.agency_id = a.id AND s.deleted_at IS NULL),
    (SELECT count(*)::int FROM public.agency_members m WHERE m.agency_id = a.id),
    a.deleted_at,
    jsonb_strip_nulls(jsonb_build_object('logoUrl', a.branding ->> 'logoUrl', 'primaryColor', a.branding ->> 'primaryColor'))
  FROM public.agencies a ORDER BY a.deleted_at IS NOT NULL, a.name;
END; $function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_agencies() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_agencies() TO authenticated;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.platform_agency_sub_accounts(p_agency_id uuid)
 RETURNS TABLE(id uuid, name text, kind text, created_at timestamp with time zone, visiting boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT s.id, s.name, s.kind, s.created_at, app.platform_access(s.agency_id, s.id)
  FROM public.sub_accounts s WHERE s.agency_id = p_agency_id AND s.deleted_at IS NULL ORDER BY s.name;
END; $function$;
--> statement-breakpoint

-- ── Client accounts ─────────────────────────────────────────────────────────────────

-- Agency staff holding the agency-level key, or the platform owner on an open visit.
CREATE FUNCTION app.can_agency_on(p_agency_id uuid, p_sub_account_id uuid, p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.can_agency(p_agency_id, p_key) OR (app.is_platform_owner() AND app.platform_access(p_agency_id, p_sub_account_id));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.can_agency_on(uuid, uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_agency_on(uuid, uuid, text) TO authenticated;
--> statement-breakpoint

-- An internal workspace selling client plans: live client accounts paid through it, or active plan products.
CREATE FUNCTION app.workspace_sells_plans(p_sub_account_id uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.products p WHERE p.sub_account_id = p_sub_account_id AND p.saas_plan_id IS NOT NULL AND p.status = 'active')
    THEN greatest(1, live.n) ELSE live.n END
  FROM (SELECT count(*)::int AS n FROM public.sub_accounts c
        JOIN public.subscriptions x ON x.id = c.billing_subscription_id
        JOIN public.products p ON p.id = x.product_id
        WHERE p.sub_account_id = p_sub_account_id AND c.deleted_at IS NULL
          AND (c.billing_paused_at IS NULL OR c.billing_paused_at > now())) live;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workspace_sells_plans(uuid) FROM public;
--> statement-breakpoint

-- Name and time zone need settings.edit in the account; changing the kind needs sub_accounts.create at the agency.
CREATE FUNCTION app.update_sub_account(p_sub_account_id uuid, p_name text, p_timezone text, p_kind text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sub_accounts%ROWTYPE; v_name text := btrim(coalesce(p_name, '')); v_kind text;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR s.deleted_at IS NOT NULL OR NOT app.agency_live(s.agency_id) THEN RAISE EXCEPTION 'client account not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT (app.can(s.id, 'settings.edit') OR app.platform_sub_access(s.id)) THEN
    RAISE EXCEPTION 'you don''t have permission to change this account''s settings' USING ERRCODE = '42501';
  END IF;
  IF length(v_name) < 2 OR length(v_name) > 100 THEN RAISE EXCEPTION 'the name must be 2 to 100 characters' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = p_timezone) THEN
    RAISE EXCEPTION 'unknown time zone (use a name like Asia/Kolkata)' USING ERRCODE = '22023';
  END IF;
  v_kind := coalesce(nullif(p_kind, ''), s.kind);
  IF v_kind <> s.kind THEN
    IF v_kind NOT IN ('client', 'internal') THEN RAISE EXCEPTION 'unknown kind' USING ERRCODE = '22023'; END IF;
    IF NOT app.can_agency_on(s.agency_id, s.id, 'sub_accounts.create') THEN
      RAISE EXCEPTION 'only agency staff who can create client accounts can change whether it''s a client or your own workspace' USING ERRCODE = '42501';
    END IF;
    IF v_kind = 'client' AND app.workspace_sells_plans(s.id) > 0 THEN
      RAISE EXCEPTION 'this workspace sells client plans, so it has to stay your own workspace' USING ERRCODE = '22023';
    END IF;
    IF v_kind = 'internal' AND s.billing_subscription_id IS NOT NULL THEN
      RAISE EXCEPTION 'this account is paid for by a client plan subscription, so it has to stay a client account' USING ERRCODE = '22023';
    END IF;
  END IF;
  UPDATE public.sub_accounts SET name = v_name, timezone = p_timezone, kind = v_kind,
    billing_paused_at = CASE WHEN v_kind = 'internal' THEN NULL ELSE billing_paused_at END,
    billing_pause_reason = CASE WHEN v_kind = 'internal' THEN NULL ELSE billing_pause_reason END
  WHERE id = s.id;
END; $$;
--> statement-breakpoint

-- Archive a client account (type its name to confirm). Blocked for a workspace that sells client plans.
CREATE FUNCTION app.archive_sub_account(p_sub_account_id uuid, p_confirm text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sub_accounts%ROWTYPE; v_live integer;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can_agency_on(s.agency_id, s.id, 'sub_accounts.delete') THEN
    RAISE EXCEPTION 'you don''t have permission to delete client accounts' USING ERRCODE = '42501';
  END IF;
  IF s.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'this account is already deleted' USING ERRCODE = '22023'; END IF;
  IF btrim(coalesce(p_confirm, '')) <> btrim(s.name) THEN RAISE EXCEPTION 'type the account''s name exactly to confirm' USING ERRCODE = '22023'; END IF;
  IF s.kind = 'internal' THEN
    v_live := app.workspace_sells_plans(s.id);
    IF v_live > 0 THEN
      RAISE EXCEPTION 'this workspace sells client plans (% live). Archive its client-plan products in Payments and end the subscriptions of the client accounts they pay for first', v_live USING ERRCODE = '22023';
    END IF;
  END IF;
  UPDATE public.sub_accounts SET deleted_at = now(), deleted_by = auth.uid() WHERE id = s.id;
  UPDATE public.memberships SET status = 'archived' WHERE sub_account_id = s.id AND status = 'active';
  UPDATE public.support_grants SET revoked_at = now() WHERE sub_account_id = s.id AND revoked_at IS NULL AND expires_at > now();
END; $$;
--> statement-breakpoint

CREATE FUNCTION app.restore_sub_account(p_sub_account_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sub_accounts%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can_agency_on(s.agency_id, NULL, 'sub_accounts.delete') THEN
    RAISE EXCEPTION 'you don''t have permission to restore client accounts' USING ERRCODE = '42501';
  END IF;
  IF s.deleted_at IS NULL THEN RAISE EXCEPTION 'this account isn''t deleted' USING ERRCODE = '22023'; END IF;
  IF NOT app.agency_live(s.agency_id) THEN RAISE EXCEPTION 'restore the agency first' USING ERRCODE = '22023'; END IF;
  IF s.deleted_at < now() - interval '30 days' THEN RAISE EXCEPTION 'it was deleted more than 30 days ago and can no longer be restored' USING ERRCODE = '22023'; END IF;
  UPDATE public.sub_accounts SET deleted_at = NULL, deleted_by = NULL WHERE id = s.id;
  UPDATE public.memberships SET status = 'active' WHERE sub_account_id = s.id AND status = 'archived';
END; $$;
--> statement-breakpoint

-- Agency members: the archived client accounts they can still restore.
CREATE FUNCTION app.archived_sub_accounts(p_agency_id uuid)
 RETURNS TABLE(id uuid, name text, kind text, deleted_at timestamp with time zone, purge_at timestamp with time zone)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, s.name, s.kind, s.deleted_at, s.deleted_at + interval '30 days'
  FROM public.sub_accounts s
  WHERE s.agency_id = p_agency_id AND s.deleted_at IS NOT NULL AND app.can_agency_on(p_agency_id, NULL, 'sub_accounts.delete')
  ORDER BY s.deleted_at DESC;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.update_agency(uuid, text, text, text), app.archive_agency(uuid, text), app.restore_agency(uuid),
  app.update_sub_account(uuid, text, text, text), app.archive_sub_account(uuid, text), app.restore_sub_account(uuid),
  app.archived_sub_accounts(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.update_agency(uuid, text, text, text), app.archive_agency(uuid, text), app.restore_agency(uuid),
  app.update_sub_account(uuid, text, text, text), app.archive_sub_account(uuid, text), app.restore_sub_account(uuid),
  app.archived_sub_accounts(uuid) TO authenticated;
--> statement-breakpoint

-- Plan limits count live client accounts only.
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
    'contacts', (SELECT count(*) FROM public.contacts WHERE agency_id = p_agency_id),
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

-- ── Purge (jobs tick, app_service) ──────────────────────────────────────────────────

-- Hard-deletes client accounts and agencies archived more than 30 days ago, with everything in them, a few
-- per run. Their audit trail goes too; one 'purge' row records that it happened.
CREATE FUNCTION app.purge_archived() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT s.id, s.agency_id FROM public.sub_accounts s WHERE s.deleted_at < now() - interval '30 days' ORDER BY s.deleted_at LIMIT 10 LOOP
    BEGIN
      DELETE FROM public.opportunities WHERE sub_account_id = r.id;
      DELETE FROM public.sub_accounts WHERE id = r.id;
      DELETE FROM public.audit_log WHERE sub_account_id = r.id;
      INSERT INTO public.audit_log (agency_id, action, entity_type, entity_id) VALUES (r.agency_id, 'purge', 'sub_accounts', r.id);
      n := n + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'purge of client account % failed: %', r.id, SQLERRM;
    END;
  END LOOP;
  FOR r IN SELECT a.id FROM public.agencies a WHERE a.deleted_at < now() - interval '30 days' ORDER BY a.deleted_at LIMIT 3 LOOP
    BEGIN
      DELETE FROM public.opportunities WHERE agency_id = r.id;
      DELETE FROM public.memberships WHERE agency_id = r.id;
      DELETE FROM public.agencies WHERE id = r.id;
      DELETE FROM public.audit_log WHERE agency_id = r.id;
      INSERT INTO public.audit_log (action, entity_type, entity_id) VALUES ('purge', 'agencies', r.id);
      n := n + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'purge of agency % failed: %', r.id, SQLERRM;
    END;
  END LOOP;
  RETURN n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.purge_archived() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.purge_archived() TO app_service;
--> statement-breakpoint

-- ── Public reads and senders stop for archived accounts ─────────────────────────────

CREATE OR REPLACE FUNCTION app.get_published_page(p_sub_account_id uuid, p_slug text)
 RETURNS TABLE(id uuid, title text, content jsonb, published_at timestamp with time zone, sub_account_name text, branding jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT p.id, p.title, p.published_content, p.published_at, s.name, a.branding
  FROM public.pages p
  JOIN public.sub_accounts s ON s.id = p.sub_account_id AND s.deleted_at IS NULL
  JOIN public.agencies a ON a.id = p.agency_id AND a.deleted_at IS NULL
  WHERE p.sub_account_id = p_sub_account_id AND p.slug = p_slug AND p.published_content IS NOT NULL;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.resolve_domain(p_hostname text)
 RETURNS TABLE(sub_account_id uuid, home_slug text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT d.sub_account_id, p.slug
  FROM public.domains d
  LEFT JOIN public.pages p ON p.id = d.home_page_id
  WHERE d.hostname = lower(p_hostname) AND app.sub_account_live(d.sub_account_id);
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.get_public_form(p_form_id uuid)
 RETURNS TABLE(id uuid, sub_account_id uuid, name text, fields jsonb, settings jsonb, status text, business_name text, branding jsonb, custom_defs jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT f.id, f.sub_account_id, f.name, f.fields, f.settings, f.status, s.name, a.branding,
    coalesce((
      SELECT jsonb_agg(jsonb_build_object('key', d.key, 'label', d.label, 'type', d.type, 'options', d.options, 'placeholder', d.placeholder))
      FROM public.custom_field_definitions d
      WHERE d.sub_account_id = f.sub_account_id AND d.object = 'contact' AND NOT d.read_only
        AND d.key IN (SELECT x->>'customFieldKey' FROM jsonb_array_elements(f.fields) x WHERE nullif(x->>'customFieldKey', '') IS NOT NULL)
    ), '[]'::jsonb)
  FROM public.forms f
  JOIN public.sub_accounts s ON s.id = f.sub_account_id AND s.deleted_at IS NULL
  JOIN public.agencies a ON a.id = f.agency_id AND a.deleted_at IS NULL
  WHERE f.id = p_form_id;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.get_checkout(p_product_id uuid)
 RETURNS TABLE(id uuid, agency_id uuid, sub_account_id uuid, name text, description text, amount integer, currency text, provider text, status text, success_message text, redirect_url text, business_name text, branding jsonb, public_key text, encrypted_secret text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT p.id, p.agency_id, p.sub_account_id, p.name, p.description, p.amount, p.currency, p.provider, p.status,
    p.success_message, p.redirect_url, s.name, a.branding, pa.public_key, pa.encrypted_secret
  FROM public.products p
  JOIN public.sub_accounts s ON s.id = p.sub_account_id AND s.deleted_at IS NULL
  JOIN public.agencies a ON a.id = p.agency_id AND a.deleted_at IS NULL
  LEFT JOIN public.payment_accounts pa ON pa.sub_account_id = p.sub_account_id AND pa.provider = p.provider
  WHERE p.id = p_product_id;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.get_public_calendar(p_calendar_id uuid)
 RETURNS TABLE(id uuid, sub_account_id uuid, name text, description text, duration_minutes integer, slot_interval_minutes integer, buffer_minutes integer, min_notice_minutes integer, max_days_ahead integer, timezone text, weekly_hours jsonb, blocked_dates text[], location text, confirmation_message text, status text, business_name text, branding jsonb, kind text, members jsonb, date_hours jsonb, booking_questions jsonb, seats_per_slot integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT c.id, c.sub_account_id, c.name, c.description, c.duration_minutes, c.slot_interval_minutes, c.buffer_minutes,
    c.min_notice_minutes, c.max_days_ahead, c.timezone, c.weekly_hours, c.blocked_dates, c.location,
    c.confirmation_message, c.status, s.name, a.branding, c.kind,
    CASE WHEN c.kind = 'round_robin' THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'weeklyHours', coalesce(m.weekly_hours, c.weekly_hours)) ORDER BY m.priority, m.id)
      FROM public.calendar_members m WHERE m.calendar_id = c.id), '[]'::jsonb) ELSE '[]'::jsonb END,
    c.date_hours, c.booking_questions, c.seats_per_slot
  FROM public.calendars c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id AND s.deleted_at IS NULL
  JOIN public.agencies a ON a.id = c.agency_id AND a.deleted_at IS NULL
  WHERE c.id = p_calendar_id;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.get_public_webinar(p_webinar_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object('id', w.id, 'sub_account_id', w.sub_account_id, 'title', w.title, 'description', w.description, 'kind', w.kind,
    'status', w.status, 'duration_minutes', w.duration_minutes, 'timezone', w.timezone, 'starts_at', w.starts_at, 'daily_times', to_jsonb(w.daily_times),
    'schedule', w.schedule, 'has_password', w.password_hash IS NOT NULL, 'host', w.room -> 'hostName', 'replay_hours', w.replay_hours,
    'business_name', s.name, 'branding', a.branding)
  FROM public.webinars w
  JOIN public.sub_accounts s ON s.id = w.sub_account_id AND s.deleted_at IS NULL
  JOIN public.agencies a ON a.id = w.agency_id AND a.deleted_at IS NULL
  WHERE w.id = p_webinar_id;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.chat_widget(p_channel_id uuid)
 RETURNS TABLE(title text, greeting text, color text, ask_phone boolean, business text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT left(coalesce(nullif(m.settings ->> 'title', ''), 'Chat with us'), 60),
    left(coalesce(m.settings ->> 'greeting', ''), 300),
    CASE WHEN (m.settings ->> 'color') ~ '^#[0-9a-fA-F]{6}$' THEN m.settings ->> 'color' ELSE '#2563eb' END,
    coalesce((m.settings ->> 'askPhone')::boolean, false),
    s.name
  FROM public.messaging_channels m JOIN public.sub_accounts s ON s.id = m.sub_account_id
  WHERE m.id = p_channel_id AND m.kind = 'chat' AND coalesce((m.settings ->> 'enabled')::boolean, true) AND s.status = 'active'
    AND app.sub_account_live(s.id);
$function$;
--> statement-breakpoint

-- Asked before every send: nothing goes out from an archived account.
CREATE OR REPLACE FUNCTION app.message_dnd(p_message_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT coalesce((
    SELECT NOT app.sub_account_live(m.sub_account_id) OR coalesce(app.dnd_channel(m.channel) = ANY (c.dnd_channels), false)
    FROM public.messages m
    JOIN public.conversations v ON v.id = m.conversation_id
    JOIN public.contacts c ON c.id = v.contact_id
    WHERE m.id = p_message_id
  ), false);
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.claim_broadcast_batch(p_limit integer)
 RETURNS TABLE(id uuid, broadcast_id uuid, agency_id uuid, sub_account_id uuid, contact_id uuid, email text, subject text, body text, origin text, plan text, contact jsonb, location_name text, custom_values jsonb, channel text, template jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.broadcasts SET status = 'sending', started_at = now() WHERE status = 'scheduled' AND scheduled_at <= now();
  RETURN QUERY
  WITH due AS (
    SELECT r.id FROM public.broadcast_recipients r
    JOIN public.broadcasts b ON b.id = r.broadcast_id AND b.status = 'sending'
    JOIN public.sub_accounts s0 ON s0.id = b.sub_account_id AND s0.deleted_at IS NULL
    JOIN public.agencies a0 ON a0.id = b.agency_id AND a0.deleted_at IS NULL
    WHERE r.status = 'queued' OR (r.status = 'sending' AND r.updated_at < now() - interval '10 minutes')
    ORDER BY b.started_at, r.id
    LIMIT least(greatest(p_limit, 1), 500)
    FOR UPDATE OF r SKIP LOCKED
  ), claimed AS (
    UPDATE public.broadcast_recipients r SET status = 'sending' FROM due WHERE r.id = due.id RETURNING r.*
  )
  SELECT cl.id, cl.broadcast_id, cl.agency_id, cl.sub_account_id, cl.contact_id, cl.email, b.subject, b.body, b.origin, a.plan,
    jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'phone', c.phone,
      'company_name', c.company_name, 'custom_fields', c.custom_fields, 'unsubscribed', c.unsubscribed_at IS NOT NULL,
      'dnd', to_jsonb(c.dnd_channels)),
    s.name,
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = cl.sub_account_id), '{}'::jsonb),
    b.channel, b.template
  FROM claimed cl
  JOIN public.broadcasts b ON b.id = cl.broadcast_id
  JOIN public.agencies a ON a.id = cl.agency_id
  JOIN public.sub_accounts s ON s.id = cl.sub_account_id
  JOIN public.contacts c ON c.id = cl.contact_id;
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.claim_due_enrollments(p_limit integer)
 RETURNS TABLE(id uuid, agency_id uuid, sub_account_id uuid, workflow_id uuid, contact_id uuid, current_step integer, steps jsonb, plan text, contact jsonb, location_name text, custom_values jsonb)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH due AS (
    SELECT e.id FROM public.workflow_enrollments e
    JOIN public.workflows w ON w.id = e.workflow_id AND w.status = 'active'
    JOIN public.sub_accounts s0 ON s0.id = e.sub_account_id AND s0.deleted_at IS NULL
    JOIN public.agencies a0 ON a0.id = e.agency_id AND a0.deleted_at IS NULL
    WHERE e.status = 'active' AND e.next_run_at <= now()
    ORDER BY e.next_run_at
    LIMIT least(greatest(p_limit, 1), 200)
    FOR UPDATE OF e SKIP LOCKED
  ), leased AS (
    UPDATE public.workflow_enrollments e SET next_run_at = now() + interval '5 minutes'
    FROM due WHERE e.id = due.id
    RETURNING e.*
  )
  SELECT l.id, l.agency_id, l.sub_account_id, l.workflow_id, l.contact_id, l.current_step, w.steps, a.plan,
    jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'phone', c.phone,
      'company_name', c.company_name, 'tags', to_jsonb(c.tags), 'custom_fields', c.custom_fields, 'unsubscribed', c.unsubscribed_at IS NOT NULL, 'dnd', to_jsonb(c.dnd_channels)),
    s.name,
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = l.sub_account_id), '{}'::jsonb)
  FROM leased l
  JOIN public.sub_accounts s ON s.id = l.sub_account_id
  JOIN public.workflows w ON w.id = l.workflow_id
  JOIN public.agencies a ON a.id = l.agency_id
  JOIN public.contacts c ON c.id = l.contact_id;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.messages_scheduled_due(p_limit integer)
 RETURNS TABLE(id uuid, agency_id uuid, sub_account_id uuid, channel text, subject text, body text, template jsonb, email text, phone text, last_inbound_whatsapp_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT m.id FROM public.messages m
    JOIN public.sub_accounts s0 ON s0.id = m.sub_account_id AND s0.deleted_at IS NULL
    JOIN public.agencies a0 ON a0.id = m.agency_id AND a0.deleted_at IS NULL
    WHERE m.status = 'scheduled' AND m.scheduled_for <= now()
    ORDER BY m.scheduled_for
    LIMIT least(greatest(p_limit, 1), 200)
    FOR UPDATE OF m SKIP LOCKED
  ), claimed AS (
    UPDATE public.messages m SET status = 'queued', created_at = now() FROM due WHERE m.id = due.id RETURNING m.*
  ), touched AS (
    UPDATE public.conversations c SET last_message_at = now(),
      last_message_preview = left(regexp_replace(coalesce(cl.subject || ': ', '') || cl.body, '\s+', ' ', 'g'), 140)
    FROM claimed cl WHERE c.id = cl.conversation_id
    RETURNING c.id
  ), used AS (
    INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
    SELECT cl.agency_id, cl.sub_account_id, CASE WHEN cl.channel = 'email' THEN 'email' ELSE 'whatsapp' END, 1,
      jsonb_build_object('message_id', cl.id, 'scheduled', true)
    FROM claimed cl
    RETURNING 1
  )
  SELECT cl.id, cl.agency_id, cl.sub_account_id, cl.channel, cl.subject, cl.body, cl.template, ct.email, ct.phone, v.last_inbound_whatsapp_at
  FROM claimed cl
  JOIN public.conversations v ON v.id = cl.conversation_id
  JOIN public.contacts ct ON ct.id = v.contact_id;
END; $function$;
