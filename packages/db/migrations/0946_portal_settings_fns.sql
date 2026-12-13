-- Portal branding (docs/COURSES.md "Portal branding"), Courses & Community Phase 3.
--
-- portal_settings (0945) holds a client account's own look for its member portal. Read with Courses or Community, written
-- by account admins. app.portal_look returns the look the portal uses, each field falling back to the brand kit, then the
-- agency, as app.portal_brand (0922) does; with nothing set the portal looks as before. Additive: a new table's policies
-- and triggers, and one new function for the server (app_service), called before or after the signed student session.

ALTER TABLE public.portal_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY portal_settings_select ON public.portal_settings FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'courses') OR app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY portal_settings_write ON public.portal_settings FOR ALL TO authenticated
  USING ((app.has_module(sub_account_id, 'courses') OR app.has_module(sub_account_id, 'community')) AND app.can_manage_sub_account(sub_account_id))
  WITH CHECK ((app.has_module(sub_account_id, 'courses') OR app.has_module(sub_account_id, 'community')) AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.portal_settings FROM anon;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.portal_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.portal_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- The portal's look for a client account (null for an unknown or deleted one). p_fallback_only: what it would be with
-- nothing set on the Branding tab (the brand kit and agency only), for the tab's preview.
CREATE FUNCTION app.portal_look(p_sub_account_id uuid, p_fallback_only boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'name', coalesce(nullif(btrim(p.portal_name), ''), nullif(btrim(k.business_name), ''), s.name),
    'tagline', coalesce(nullif(btrim(p.tagline), ''), nullif(btrim(k.tagline), '')),
    'logo_url', coalesce(p.logo_url,
      CASE WHEN btrim(t.logo_url) ~* '^https?://' THEN btrim(t.logo_url) END,
      CASE WHEN btrim(a.branding ->> 'logoUrl') ~* '^https?://' THEN btrim(a.branding ->> 'logoUrl') END),
    'logo_dark_url', coalesce(p.logo_dark_url, CASE WHEN btrim(t.logo_url_dark) ~* '^https://' THEN btrim(t.logo_url_dark) END),
    'icon_url', p.icon_url,
    'cover_url', p.cover_url,
    'welcome_banner_url', p.welcome_banner_url,
    'login_background_url', p.login_background_url,
    'og_image_url', p.og_image_url,
    'brand_color', coalesce(p.brand_color,
      CASE WHEN k.colors[1] ~ '^#[0-9a-f]{6}$' THEN k.colors[1] END,
      CASE WHEN lower(a.branding ->> 'primaryColor') ~ '^#[0-9a-f]{6}$' THEN lower(a.branding ->> 'primaryColor') END),
    'accent_color', coalesce(p.accent_color, CASE WHEN k.colors[2] ~ '^#[0-9a-f]{6}$' THEN k.colors[2] END),
    'default_theme', coalesce(p.default_theme, 'light'),
    'font', p.font,
    'member_alias', nullif(btrim(p.member_alias), ''),
    'team_alias', nullif(btrim(p.team_alias), ''),
    'welcome_message', nullif(btrim(p.welcome_message), ''),
    'privacy_url', k.privacy_url,
    'terms_url', k.terms_url)
  FROM public.sub_accounts s
  JOIN public.agencies a ON a.id = s.agency_id
  LEFT JOIN public.portal_settings p ON p.sub_account_id = s.id AND NOT p_fallback_only
  LEFT JOIN public.tax_profiles t ON t.sub_account_id = s.id
  LEFT JOIN public.brand_kits k ON k.sub_account_id = s.id
  WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_look(uuid, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_look(uuid, boolean) TO app_service;
