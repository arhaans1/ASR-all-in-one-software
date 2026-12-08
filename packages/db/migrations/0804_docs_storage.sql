-- Imported Word files kept for download (docs/DOCS.md "Import and export"): a private Storage bucket "docs", one folder
-- per client account ("<sub_account_id>/<random>/<file name>", the path in docs.original_path). People who can open the
-- account's docs can download them, people who can edit docs can add them, people who can delete docs can remove them.
-- Files are opened through short-lived signed links only.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping docs bucket';
    RETURN;
  END IF;

  -- Private, 10 MB per file, Word documents only.
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('docs', 'docs', false, 10485760, ARRAY['application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
  ON CONFLICT (id) DO NOTHING;

  CREATE POLICY docs_files_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'docs' AND app.can(app.attachment_path_sub(name), 'docs.view'));
  CREATE POLICY docs_files_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'docs' AND app.can(app.attachment_path_sub(name), 'docs.edit'));
  CREATE POLICY docs_files_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'docs' AND app.can(app.attachment_path_sub(name), 'docs.delete'));
END;
$$;
