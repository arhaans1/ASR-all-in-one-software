-- Files in Storage of agencies and client accounts that no longer exist (purged by app.purge_archived 7 days after
-- deletion) are removed too, so nothing is kept beyond 7 days (privacy policy). Every bucket of the app keeps a
-- place's files under "<client account or agency id>/..."; this lists, a page at a time, the files whose first folder
-- is an id that is neither a client account nor an agency any more. The jobs tick deletes them with the Storage API
-- (deleting rows of storage.objects directly isn't allowed). plpgsql, so it can be created where storage.objects
-- doesn't exist (the test database); it only runs where it does.
CREATE FUNCTION app.orphan_storage_files(p_limit integer) RETURNS TABLE(bucket_id text, name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  SELECT o.bucket_id::text, o.name::text
    FROM storage.objects o
   WHERE o.bucket_id IN ('media', 'library', 'attachments', 'docs', 'doc-images', 'branding')
     AND o.created_at < now() - interval '1 hour'
     AND split_part(o.name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = split_part(o.name, '/', 1)::uuid)
     AND NOT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = split_part(o.name, '/', 1)::uuid)
   ORDER BY o.created_at
   LIMIT least(greatest(coalesce(p_limit, 100), 1), 1000);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.orphan_storage_files(integer) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.orphan_storage_files(integer) TO app_service;
