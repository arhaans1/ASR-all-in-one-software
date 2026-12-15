-- Short links to Library files (docs/ONBOARDING-REVAMP.md §4 "Short links"). Additive: rules for media_short_links
-- (1411) and the one signed-out read, app.library_short_link, which the public /f/<code> route uses.
-- A person makes a file's code (or gets the one it has) only for a file their own read of media_assets shows, in the
-- account the file is in; nobody changes or removes a code (it goes with the file's row).
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.media_short_links FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.media_short_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.media_short_links FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.media_short_links TO authenticated;
--> statement-breakpoint
-- The same people who see the account's Library files (media_assets_select and media_assets_library_select).
CREATE POLICY media_short_links_select ON public.media_short_links FOR SELECT TO authenticated
  USING (app.media_can(sub_account_id) OR app.library_can(sub_account_id));
--> statement-breakpoint
-- In the person's own name, for a live file their own read of media_assets shows (that read is row-level secured too),
-- with the file's own account.
CREATE POLICY media_short_links_insert ON public.media_short_links FOR INSERT TO authenticated
  WITH CHECK ((app.media_can(sub_account_id) OR app.library_can(sub_account_id)) AND created_by = (select auth.uid())
    AND EXISTS (SELECT 1 FROM public.media_assets m
                 WHERE m.id = media_asset_id AND m.sub_account_id = media_short_links.sub_account_id
                   AND m.agency_id = media_short_links.agency_id AND m.deleted_at IS NULL));
--> statement-breakpoint
-- The file behind a short link, for the signed-out /f/<code> route: where it's kept and its type, only while the file is
-- live (not archived or deleted) and its client account and agency are too. Nothing about the account or who made it.
CREATE FUNCTION app.library_short_link(p_code text)
RETURNS TABLE (bucket text, storage text, path text, mime text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.bucket, m.storage, m.path, m.mime, m.name
    FROM public.media_short_links l
    JOIN public.media_assets m ON m.id = l.media_asset_id
    JOIN public.sub_accounts s ON s.id = m.sub_account_id
    JOIN public.agencies a ON a.id = s.agency_id
   WHERE p_code ~ '^[0-9a-z]{8}$' AND l.code = p_code
     AND m.deleted_at IS NULL AND s.deleted_at IS NULL AND a.deleted_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_short_link(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.library_short_link(text) TO anon, authenticated;
