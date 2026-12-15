-- Meta's site_source_name (fb, ig, msg, an: which Meta app the ad was shown in) is a touch key, like placement
-- (docs/FORMS.md "Tracking"). The catalog matches packages/core/src/tracking-fields.ts (a test compares them); every
-- client account gets the two new fields ("Site source", "First site source"), and the later fields move down one place.
CREATE OR REPLACE FUNCTION app.tracking_field_catalog()
 RETURNS TABLE(key text, label text, type public.custom_field_type, rule text, pos integer)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $$
  SELECT k, l, t::public.custom_field_type, r, p FROM (VALUES
    ('utm_source', 'UTM source', 'text', 'touch', 0),
    ('utm_medium', 'UTM medium', 'text', 'touch', 1),
    ('utm_campaign', 'UTM campaign', 'text', 'touch', 2),
    ('utm_content', 'UTM content', 'text', 'touch', 3),
    ('utm_term', 'UTM term', 'text', 'touch', 4),
    ('utm_id', 'UTM id', 'text', 'touch', 5),
    ('utm_campaign_id', 'Campaign id', 'text', 'touch', 6),
    ('utm_adset', 'Ad set', 'text', 'touch', 7),
    ('utm_adset_id', 'Ad set id', 'text', 'touch', 8),
    ('utm_ad', 'Ad', 'text', 'touch', 9),
    ('utm_ad_id', 'Ad id', 'text', 'touch', 10),
    ('placement', 'Placement', 'text', 'touch', 11),
    ('site_source_name', 'Site source', 'text', 'touch', 12),
    ('device', 'Device', 'text', 'touch', 13),
    ('fbclid', 'Facebook click id (fbclid)', 'text', 'touch', 14),
    ('gclid', 'Google click id (gclid)', 'text', 'touch', 15),
    ('msclkid', 'Microsoft click id (msclkid)', 'text', 'touch', 16),
    ('fbc', 'Meta click cookie (fbc)', 'text', 'latest', 17),
    ('fbp', 'Meta browser cookie (fbp)', 'text', 'latest', 18),
    ('landing_page_url', 'Landing page', 'url', 'once', 19),
    ('event_source_url', 'Last page', 'url', 'latest', 20),
    ('initial_referrer', 'First referrer', 'url', 'once', 21),
    ('visitor_id', 'Visitor id', 'text', 'latest', 22),
    ('session_id', 'Session id', 'text', 'latest', 23),
    ('user_agent', 'Browser (user agent)', 'text', 'latest', 24),
    ('ip_address', 'IP address', 'text', 'latest', 25),
    ('event_id', 'Last event id', 'text', 'latest', 26),
    ('first_utm_source', 'First UTM source', 'text', 'once', 27),
    ('first_utm_medium', 'First UTM medium', 'text', 'once', 28),
    ('first_utm_campaign', 'First UTM campaign', 'text', 'once', 29),
    ('first_utm_content', 'First UTM content', 'text', 'once', 30),
    ('first_utm_term', 'First UTM term', 'text', 'once', 31),
    ('first_utm_id', 'First UTM id', 'text', 'once', 32),
    ('first_utm_campaign_id', 'First campaign id', 'text', 'once', 33),
    ('first_utm_adset', 'First ad set', 'text', 'once', 34),
    ('first_utm_adset_id', 'First ad set id', 'text', 'once', 35),
    ('first_utm_ad', 'First ad', 'text', 'once', 36),
    ('first_utm_ad_id', 'First ad id', 'text', 'once', 37),
    ('first_placement', 'First placement', 'text', 'once', 38),
    ('first_site_source_name', 'First site source', 'text', 'once', 39),
    ('first_device', 'First device', 'text', 'once', 40),
    ('first_fbclid', 'First Facebook click id (fbclid)', 'text', 'once', 41),
    ('first_gclid', 'First Google click id (gclid)', 'text', 'once', 42),
    ('first_msclkid', 'First Microsoft click id (msclkid)', 'text', 'once', 43),
    ('first_visitor_id', 'First visitor id', 'text', 'once', 44)
  ) x(k, l, t, r, p);
$$;
--> statement-breakpoint
SELECT app.seed_tracking_fields(id) FROM public.sub_accounts;
