-- Portal address (docs/COURSES.md "Portal address"), Courses & Community Phase 4b.
--
-- portal_settings.slug (0956) gives the member portal an address without the account's id: <app address>/learn/<slug>.
-- Additive: three new functions, nothing changed or dropped.
--
-- app.portal_route: which account a /learn/<slug> or /learn/<id> address belongs to, and its slug, for the proxy (through
-- an edge-cached answer, as for clients' domains) to show the portal at /learn/<slug> and send old /learn/<id> visits
-- there. Public: the same as visiting the address.
CREATE FUNCTION app.portal_route(p_key text) RETURNS TABLE (sub_account_id uuid, slug text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN QUERY SELECT s.id, p.slug FROM public.sub_accounts s LEFT JOIN public.portal_settings p ON p.sub_account_id = s.id
      WHERE s.id = p_key::uuid AND app.sub_account_live(s.id);
  ELSIF p_key ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$' THEN
    RETURN QUERY SELECT p.sub_account_id, p.slug FROM public.portal_settings p
      WHERE p.slug = p_key AND app.sub_account_live(p.sub_account_id);
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_route(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_route(text) TO anon, authenticated, app_service;
--> statement-breakpoint

-- Where an account's member portal lives, for every link to it (sign-in emails, notices, reminders, the team's links, the
-- MCP), in one order: its live portal domain (the portal at the domain's root), else a live site domain with
-- /learn/<slug>, else the agency's own live app domain with /learn/<slug>, else just the path /learn/<slug> for the caller
-- to put after the app's address. <slug> is the account's id while it has none. Null for an unknown or deleted account.
CREATE FUNCTION app.portal_address_of(p_sub_account_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT 'https://' || d.hostname FROM public.domains d
      WHERE d.sub_account_id = s.id AND d.status = 'active' AND d.purpose = 'portal' AND d.hostname ~ '^[a-z0-9.-]+$'
      ORDER BY d.created_at LIMIT 1),
    (SELECT 'https://' || d.hostname FROM public.domains d
      WHERE d.sub_account_id = s.id AND d.status = 'active' AND d.hostname ~ '^[a-z0-9.-]+$'
      ORDER BY d.created_at LIMIT 1) || l.path,
    (SELECT 'https://' || lower(btrim(a.branding ->> 'appDomain')) FROM public.agencies a
      WHERE a.id = s.agency_id AND a.branding ->> 'appDomainStatus' = 'active' AND lower(btrim(a.branding ->> 'appDomain')) ~ '^[a-z0-9.-]+$') || l.path,
    l.path)
  FROM public.sub_accounts s
  LEFT JOIN public.portal_settings p ON p.sub_account_id = s.id
  CROSS JOIN LATERAL (SELECT '/learn/' || coalesce(p.slug, s.id::text) AS path) l
  WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_address_of(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_address_of(uuid) TO app_service;
--> statement-breakpoint

-- The same for a team member with Courses or Community in the account (null otherwise): the Overview's and Domain tab's
-- links, "Send sign-in link", the MCP.
CREATE FUNCTION app.portal_address(p_sub_account_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.portal_address_of(p_sub_account_id)
  WHERE app.has_module(p_sub_account_id, 'courses') OR app.has_module(p_sub_account_id, 'community');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_address(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_address(uuid) TO authenticated;
