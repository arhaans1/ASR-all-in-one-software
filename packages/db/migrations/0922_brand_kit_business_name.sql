-- The student portal's sign-in page and browser tab showed the client account's internal name (12 Dec review, L3).
-- The brand kit now has a "Business name" (up to 120 characters); app.portal_brand uses it, else the account's name.
ALTER TABLE "brand_kits" ADD COLUMN "business_name" text;--> statement-breakpoint
ALTER TABLE "brand_kits" ADD CONSTRAINT "brand_kits_business_name_check" CHECK ("brand_kits"."business_name" is null or char_length("brand_kits"."business_name") between 1 and 120);--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.portal_brand(p_sub_account_id uuid)
RETURNS TABLE (business_name text, logo_url text, primary_color text, privacy_url text, terms_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(nullif(btrim(k.business_name), ''), s.name),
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
