-- One-time backfill (docs/FUNNELS.md "Checkout links on the domain"): funnels published before 1436 keep the checkout
-- link they were made with (crm…/pay/<product>), because the move to the funnel's live domain only happens when it's
-- published or its settings are saved. This does the same for funnels that are already live: the funnel's own checkout
-- link (settings.offerLink, still the product's own /pay/<id> link) moves to the funnel's verified live domain, and so
-- do the funnel's own forms' redirects and the offer_link custom value where they still point at the old link. A link
-- someone pointed elsewhere is left alone. Idempotent: run again, it finds nothing to change.
DO $$
DECLARE
  f record;
  v_pid text;
  v_old text;
  v_host text;
  v_new text;
  v_forms uuid[];
BEGIN
  FOR f IN
    SELECT id, sub_account_id, settings, assets FROM public.funnels
    WHERE status = 'published'
      AND settings ->> 'offerProductId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  LOOP
    v_pid := lower(f.settings ->> 'offerProductId');
    v_old := f.settings ->> 'offerLink';
    -- Only the product's own checkout link (no query or fragment), on whatever host it was made.
    CONTINUE WHEN v_old IS NULL OR v_old !~* ('^https?://[^/?#]+/pay/' || v_pid || '/?$');
    v_host := app.funnel_host(f.id);
    CONTINUE WHEN v_host IS NULL OR v_host !~ '^[a-z0-9.-]{1,253}$';
    v_new := 'https://' || v_host || '/pay/' || v_pid;
    CONTINUE WHEN v_new = v_old;

    UPDATE public.funnels SET settings = settings || jsonb_build_object('offerLink', v_new) WHERE id = f.id;

    SELECT coalesce(array_agg(DISTINCT x::uuid), '{}') INTO v_forms FROM (
      SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(f.assets -> 'formIds') = 'array' THEN f.assets -> 'formIds' ELSE '[]' END)
      UNION
      SELECT value FROM jsonb_each_text(CASE WHEN jsonb_typeof(f.assets -> 'forms') = 'object' THEN f.assets -> 'forms' ELSE '{}' END)
    ) ids(x)
    WHERE x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

    UPDATE public.forms SET settings = settings || jsonb_build_object('redirectUrl', v_new)
    WHERE sub_account_id = f.sub_account_id AND id = ANY (v_forms) AND settings ->> 'redirectUrl' = v_old;

    UPDATE public.custom_values SET value = v_new
    WHERE sub_account_id = f.sub_account_id AND key = 'offer_link' AND value = v_old;
  END LOOP;
END $$;
