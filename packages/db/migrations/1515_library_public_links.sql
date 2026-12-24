-- Public links to private Library documents (docs/ONBOARDING-REVAMP.md §4 "Public links"): /files/<token>, turned on and
-- off per file. Additive: media_short_links gets a long random token and an on/off switch. Links copied before this stay
-- on, so nothing already sent breaks; now they can be turned off. A document's public link made from here on has no
-- 8-character code.
ALTER TABLE "media_short_links" ALTER COLUMN "code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "media_short_links" ADD COLUMN "token" text DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL;--> statement-breakpoint
ALTER TABLE "media_short_links" ADD COLUMN "enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "media_short_links" ADD CONSTRAINT "media_short_links_token_key" UNIQUE("token");--> statement-breakpoint
ALTER TABLE "media_short_links" ADD CONSTRAINT "media_short_links_token_check" CHECK ("media_short_links"."token" ~ '^[0-9a-f]{32}$');
--> statement-breakpoint
-- Turning a link on or off, by the people who may add files to the account's Library. The code, token and file never change.
GRANT UPDATE (enabled) ON public.media_short_links TO authenticated;
--> statement-breakpoint
CREATE POLICY media_short_links_update ON public.media_short_links FOR UPDATE TO authenticated
  USING (app.library_can(sub_account_id)) WITH CHECK (app.library_can(sub_account_id));
--> statement-breakpoint
-- As in 1412, only while the link is on (the version of the app before this migration still calls it).
CREATE OR REPLACE FUNCTION app.library_short_link(p_code text)
RETURNS TABLE (bucket text, storage text, path text, mime text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.bucket, m.storage, m.path, m.mime, m.name
    FROM public.media_short_links l
    JOIN public.media_assets m ON m.id = l.media_asset_id
    JOIN public.sub_accounts s ON s.id = m.sub_account_id
    JOIN public.agencies a ON a.id = s.agency_id
   WHERE p_code ~ '^[0-9a-z]{8}$' AND l.code = p_code AND l.enabled
     AND m.deleted_at IS NULL AND s.deleted_at IS NULL AND a.deleted_at IS NULL;
$$;
--> statement-breakpoint
-- The file behind a public link's token or a short link's code, for the signed-out /files/<token> and /f/<code> routes:
-- where it's kept, its type, name and size, only while the link is on, the file is live (not archived or deleted) and its
-- client account and agency are too. Nothing about the account or who made it.
CREATE FUNCTION app.library_public_file(p_key text)
RETURNS TABLE (bucket text, storage text, path text, mime text, name text, size_bytes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.bucket, m.storage, m.path, m.mime, m.name, m.size_bytes
    FROM public.media_short_links l
    JOIN public.media_assets m ON m.id = l.media_asset_id
    JOIN public.sub_accounts s ON s.id = m.sub_account_id
    JOIN public.agencies a ON a.id = s.agency_id
   WHERE ((p_key ~ '^[0-9a-f]{32}$' AND l.token = p_key) OR (p_key ~ '^[0-9a-z]{8}$' AND l.code = p_key)) AND l.enabled
     AND m.deleted_at IS NULL AND s.deleted_at IS NULL AND a.deleted_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_public_file(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.library_public_file(text) TO anon, authenticated;
--> statement-breakpoint
-- A newer version of a private document. The two files trade contents: p_file_id keeps its id, folder and links (so its
-- public link, and lessons that offer it, give the new version) and p_new_file_id, just uploaded, keeps the older version
-- under Archived. People can't change a file's path themselves, so this checks the person and does it for them. The name
-- stays unless the new file is of another type.
CREATE FUNCTION app.library_replace_file(p_file_id uuid, p_new_file_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  o public.media_assets; n public.media_assets;
BEGIN
  IF p_file_id = p_new_file_id THEN RAISE EXCEPTION 'that is already the current version of this file' USING ERRCODE = '22023'; END IF;
  PERFORM 1 FROM public.media_assets WHERE id IN (p_file_id, p_new_file_id) ORDER BY id FOR UPDATE;
  SELECT * INTO o FROM public.media_assets WHERE id = p_file_id;
  SELECT * INTO n FROM public.media_assets WHERE id = p_new_file_id;
  IF o.id IS NULL OR n.id IS NULL OR o.sub_account_id <> n.sub_account_id OR app.library_can(o.sub_account_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'that file isn''t in this Library' USING ERRCODE = '42501';
  END IF;
  IF o.deleted_at IS NOT NULL OR n.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'restore the archived file first' USING ERRCODE = '22023'; END IF;
  IF o.bucket <> 'library' OR n.bucket <> 'library' THEN
    RAISE EXCEPTION 'only documents can be replaced, with another document (pictures and videos have an address of their own on pages)' USING ERRCODE = '22023';
  END IF;
  -- The path is unique: the new file steps aside first.
  UPDATE public.media_assets SET path = n.sub_account_id || '/replaced/' || gen_random_uuid() WHERE id = n.id;
  UPDATE public.media_assets
     SET storage = n.storage, path = n.path, mime = n.mime, size_bytes = n.size_bytes, width = n.width, height = n.height,
         preview_at = n.preview_at, name = CASE WHEN n.mime = o.mime THEN o.name ELSE n.name END
   WHERE id = o.id;
  UPDATE public.media_assets
     SET storage = o.storage, path = o.path, mime = o.mime, size_bytes = o.size_bytes, width = o.width, height = o.height,
         preview_at = o.preview_at, name = o.name, folder_id = o.folder_id, deleted_at = now()
   WHERE id = n.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.library_replace_file(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.library_replace_file(uuid, uuid) TO authenticated;
