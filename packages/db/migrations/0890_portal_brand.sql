-- The student portal shows the client account's own brand (docs/COURSES.md "Portal branding"): its name, its logo
-- (Settings → business logo, else the agency's), its main colour (brand kit, else the agency's) and its own privacy
-- policy and terms links (brand kit, 0889). Signed out too, for the sign-in page and the browser tab. Only app_service.
CREATE FUNCTION app.portal_brand(p_sub_account_id uuid)
RETURNS TABLE (business_name text, logo_url text, primary_color text, privacy_url text, terms_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.name,
         coalesce(
           CASE WHEN btrim(t.logo_url) ~* '^https?://' THEN btrim(t.logo_url) END,
           CASE WHEN btrim(a.branding ->> 'logoUrl') ~* '^https?://' THEN btrim(a.branding ->> 'logoUrl') END),
         coalesce(
           CASE WHEN k.colors[1] ~ '^#[0-9a-f]{6}$' THEN k.colors[1] END,
           CASE WHEN lower(a.branding ->> 'primaryColor') ~ '^#[0-9a-f]{6}$' THEN lower(a.branding ->> 'primaryColor') END),
         k.privacy_url,
         k.terms_url
  FROM public.sub_accounts s
  JOIN public.agencies a ON a.id = s.agency_id
  LEFT JOIN public.tax_profiles t ON t.sub_account_id = s.id
  LEFT JOIN public.brand_kits k ON k.sub_account_id = s.id
  WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_brand(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_brand(uuid) TO app_service;
