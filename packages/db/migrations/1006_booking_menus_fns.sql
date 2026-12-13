-- Booking menus (docs/CALENDARS.md "Booking menus"): one public page that lists several of a client account's
-- calendars, each opening its own booking page.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.booking_menus FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.booking_menus FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.booking_menus ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.booking_menus FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.booking_menus TO authenticated;
--> statement-breakpoint
-- Everyone with Calendars sees them; those who manage the account (as for calendars themselves) change them.
CREATE POLICY booking_menus_select ON public.booking_menus FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'calendars'));
--> statement-breakpoint
CREATE POLICY booking_menus_write ON public.booking_menus FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id) AND app.has_module(sub_account_id, 'calendars'))
  WITH CHECK (app.can_manage_sub_account(sub_account_id) AND app.has_module(sub_account_id, 'calendars'));
--> statement-breakpoint
-- The public page: an active menu of a live client account, with its active calendars in the menu's order. Only ids
-- that are the menu's own account's calendars are shown; nothing else about the account or its calendars.
CREATE FUNCTION app.get_public_booking_menu(p_menu_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, name text, description text, business_name text, branding jsonb, calendars jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id, m.sub_account_id, m.name, m.description, s.name,
    (coalesce(a.branding, '{}'::jsonb) - 'logoUrl' - 'logoUrlDark') || jsonb_strip_nulls(jsonb_build_object(
      'logoUrl', CASE WHEN btrim(tp.logo_url) ~* '^https://' THEN btrim(tp.logo_url) END,
      'primaryColor', CASE WHEN bk.colors[1] ~* '^#[0-9a-f]{6}$' THEN bk.colors[1] END)),
    coalesce((
      SELECT jsonb_agg(jsonb_build_object(
          'id', c.id, 'name', c.name, 'description', c.description, 'durationMinutes', c.duration_minutes,
          'durationOptions', CASE WHEN c.seats_per_slot = 1 THEN c.duration_options END, 'location', c.location,
          'kind', c.kind, 'seatsPerSlot', c.seats_per_slot, 'hostName', nullif(btrim(c.host_name), ''),
          'hostPhotoUrl', CASE WHEN btrim(c.host_photo_url) ~* '^https://' THEN btrim(c.host_photo_url) END)
        ORDER BY o.n)
      FROM unnest(m.calendar_ids) WITH ORDINALITY AS o(calendar_id, n)
      JOIN public.calendars c ON c.id = o.calendar_id AND c.sub_account_id = m.sub_account_id AND c.status = 'active'
    ), '[]'::jsonb)
  FROM public.booking_menus m
  JOIN public.sub_accounts s ON s.id = m.sub_account_id AND s.deleted_at IS NULL
  JOIN public.agencies a ON a.id = m.agency_id AND a.deleted_at IS NULL
  LEFT JOIN public.tax_profiles tp ON tp.sub_account_id = m.sub_account_id
  LEFT JOIN public.brand_kits bk ON bk.sub_account_id = m.sub_account_id
  WHERE m.id = p_menu_id AND m.status = 'active';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_public_booking_menu(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_public_booking_menu(uuid) TO anon, authenticated;
