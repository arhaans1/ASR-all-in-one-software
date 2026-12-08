-- Images in docs (docs/DOCS.md "Images"): a public Storage bucket "doc-images", one folder per doc
-- ("<sub_account_id>/<doc_id>/<random>.webp"). Images are re-encoded to WebP by the app before upload (which also drops
-- their metadata) and shown by their public link, like the media library's: the random name is what keeps them private.
-- People who can edit the account's docs add them, people who can open them list them, people who can delete docs
-- remove them (with "Delete forever").

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping doc-images bucket';
    RETURN;
  END IF;

  -- Public read, 5 MB per file, WebP only (the app re-encodes every image).
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('doc-images', 'doc-images', true, 5242880, ARRAY['image/webp'])
  ON CONFLICT (id) DO NOTHING;

  CREATE POLICY doc_images_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'doc-images' AND app.can(app.attachment_path_sub(name), 'docs.view'));
  CREATE POLICY doc_images_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'doc-images' AND app.can(app.attachment_path_sub(name), 'docs.edit'));
  CREATE POLICY doc_images_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'doc-images' AND app.can(app.attachment_path_sub(name), 'docs.delete'));
END;
$$;
