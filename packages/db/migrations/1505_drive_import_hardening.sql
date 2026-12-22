-- Google Drive imports that a slow or restarting database can't freeze, block or double (docs/DRIVE-IMPORT.md "When
-- something goes wrong"). Only adds: one empty column, two functions, and new bodies for functions of 1502 (same names,
-- arguments, results and rights), so the worker from before this migration keeps working with it.
--
-- Why app.drive_item_copied took 67 to 107 s on Dec 22: every step of the worker locked the import's own
-- drive_import_jobs row FOR UPDATE and kept it until its commit. On a slow database the worker's three connections and
-- its heartbeat queued behind each other on that one row, and the hold couldn't be renewed. Nothing waited on
-- sub_accounts, on the Library's triggers or on the storage limit's lock.
ALTER TABLE "drive_import_jobs" ADD COLUMN "turn_at" timestamp with time zone;
--> statement-breakpoint
-- The job, when this worker still holds it; otherwise an error ends the worker's step. FOR KEY SHARE: steps of one
-- import and its heartbeat no longer wait for each other, while claiming, releasing and stopping an import (FOR UPDATE)
-- still wait for the steps on their way, and steps for them.
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.drive_held(p_job_id uuid, p_worker text) RETURNS public.drive_import_jobs
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.drive_import_jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM public.drive_import_jobs WHERE id = p_job_id AND worker = p_worker AND status IN ('scanning', 'copying') FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'this import was stopped or taken over' USING ERRCODE = '55000'; END IF;
  RETURN j;
END;
$$;
--> statement-breakpoint
-- The next job to work on: a queued one, or one whose worker stopped or let it go. One import per client account at a
-- time, and accounts take turns: the one served longest ago (or never) first. Files a stopped worker was in the middle of
-- go back in line, keeping the parts that arrived. Two workers never choose at the same moment (the second asks again a
-- few seconds later), so they can't both take one account.
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.drive_claim_job(p_worker text, p_seconds int DEFAULT 120) RETURNS TABLE (id uuid, agency_id uuid, sub_account_id uuid, created_by uuid, folder_id uuid, sources jsonb, status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('drive_claim_job', 0)) THEN RETURN; END IF;
  SELECT j.id INTO v_id FROM public.drive_import_jobs j
  WHERE (j.status = 'queued' OR (j.status IN ('scanning', 'copying') AND (j.lease_until IS NULL OR j.lease_until < now())))
    AND NOT EXISTS (SELECT 1 FROM public.drive_import_jobs o WHERE o.sub_account_id = j.sub_account_id AND o.id <> j.id
                      AND o.status IN ('scanning', 'copying') AND o.worker IS NOT NULL AND o.lease_until >= now())
  ORDER BY (SELECT max(o.turn_at) FROM public.drive_import_jobs o WHERE o.sub_account_id = j.sub_account_id) NULLS FIRST, (j.status = 'queued'), j.created_at, j.id
  LIMIT 1 FOR UPDATE OF j SKIP LOCKED;
  IF v_id IS NULL THEN RETURN; END IF;
  UPDATE public.drive_import_items i SET status = 'pending' WHERE i.job_id = v_id AND i.status = 'copying';
  RETURN QUERY UPDATE public.drive_import_jobs j
  SET worker = left(p_worker, 100), lease_until = now() + make_interval(secs => p_seconds), started_at = coalesce(j.started_at, now()), turn_at = now(),
      status = CASE WHEN j.status = 'queued' THEN 'scanning' ELSE j.status END
  WHERE j.id = v_id
  RETURNING j.id, j.agency_id, j.sub_account_id, j.created_by, j.folder_id, j.sources, j.status;
END;
$$;
--> statement-breakpoint
-- Whether another client account has an import that nobody is working on (a long import then gives up its turn).
--> statement-breakpoint
CREATE FUNCTION app.drive_others_waiting(p_job_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.drive_import_jobs j
    WHERE (j.status = 'queued' OR (j.status IN ('scanning', 'copying') AND (j.lease_until IS NULL OR j.lease_until < now())))
      AND j.sub_account_id <> (SELECT me.sub_account_id FROM public.drive_import_jobs me WHERE me.id = p_job_id)
      AND NOT EXISTS (SELECT 1 FROM public.drive_import_jobs o WHERE o.sub_account_id = j.sub_account_id AND o.id <> j.id
                        AND o.status IN ('scanning', 'copying') AND o.worker IS NOT NULL AND o.lease_until >= now()));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_others_waiting(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_others_waiting(uuid) TO app_service;
--> statement-breakpoint
-- Lets a job go before its hold runs out: its turn is over, or an error stopped it (then nobody takes it for `p_wait`
-- seconds). False when this worker didn't hold it any more.
--> statement-breakpoint
CREATE FUNCTION app.drive_release_job(p_job_id uuid, p_worker text, p_wait int DEFAULT 0) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.drive_import_jobs WHERE id = p_job_id AND worker = p_worker AND status IN ('scanning', 'copying') FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.drive_import_items SET status = 'pending' WHERE job_id = p_job_id AND status = 'copying';
  UPDATE public.drive_import_jobs SET worker = NULL, lease_until = CASE WHEN p_wait > 0 THEN now() + make_interval(secs => p_wait) END WHERE id = p_job_id;
  RETURN true;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_release_job(uuid, text, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_release_job(uuid, text, int) TO app_service;
--> statement-breakpoint
-- Keeps a job; false once it was stopped or another worker took it. This and the progress below don't wait for the disk
-- at commit: losing the last one in a crash costs nothing.
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.drive_heartbeat(p_job_id uuid, p_worker text, p_seconds int DEFAULT 120) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM set_config('synchronous_commit', 'off', true);
  UPDATE public.drive_import_jobs SET lease_until = now() + make_interval(secs => p_seconds)
  WHERE id = p_job_id AND worker = p_worker AND status IN ('scanning', 'copying');
  RETURN FOUND;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.drive_item_progress(p_item_id uuid, p_worker text, p_path text, p_upload_id text, p_bytes bigint, p_size bigint DEFAULT NULL) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM set_config('synchronous_commit', 'off', true);
  UPDATE public.drive_import_items i SET path = p_path, upload_id = p_upload_id, bytes_done = greatest(p_bytes, 0), size_bytes = coalesce(p_size, i.size_bytes)
  FROM public.drive_import_jobs j
  WHERE i.id = p_item_id AND j.id = i.job_id AND j.worker = p_worker AND j.status IN ('scanning', 'copying') AND i.status = 'copying';
  IF NOT FOUND THEN RAISE EXCEPTION 'this import was stopped or taken over' USING ERRCODE = '55000'; END IF;
END;
$$;
--> statement-breakpoint
-- Whether a file of this size still fits (null: yes; otherwise why not), before the bytes are copied. What the account
-- stores is only added up when it has a limit.
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.drive_room(p_job_id uuid, p_bytes bigint) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.drive_import_jobs%ROWTYPE; v_limit bigint;
BEGIN
  SELECT * INTO j FROM public.drive_import_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT app.drive_user_can_add(j.sub_account_id, j.created_by) THEN RETURN 'The person who started this import can no longer add files to this Library'; END IF;
  v_limit := app.storage_limit(j.sub_account_id);
  IF v_limit IS NULL THEN RETURN NULL; END IF;
  IF app.storage_used(j.sub_account_id) + p_bytes > v_limit THEN RETURN 'The account''s storage limit (' || app.storage_size_label(v_limit) || ') is reached'; END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- A copied file: its Library row, in the name of the person who started the import, after checking their rights again.
-- Safe to call again: when the answer got lost, the file's row is returned, never a second one. The same file and version
-- that another item of the account recorded meanwhile isn't added again either: this copy goes to the storage trash.
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.drive_item_copied(p_item_id uuid, p_worker text, p_path text, p_name text, p_mime text, p_bucket text, p_size bigint, p_width int, p_height int) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.drive_import_items%ROWTYPE; j public.drive_import_jobs%ROWTYPE; v_asset uuid; v_where text;
BEGIN
  SELECT * INTO i FROM public.drive_import_items WHERE id = p_item_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'this import was stopped or taken over' USING ERRCODE = '55000'; END IF;
  -- Recorded before (also when the import has ended since).
  IF i.status IN ('copied', 'skipped') AND i.media_asset_id IS NOT NULL THEN RETURN i.media_asset_id; END IF;
  j := app.drive_held(i.job_id, p_worker);
  IF NOT starts_with(p_path, j.sub_account_id::text || '/') OR position('..' in p_path) > 0 THEN RAISE EXCEPTION 'bad path' USING ERRCODE = '22023'; END IF;
  -- An earlier call for this file may still be on its way: wait for it, then look again.
  SELECT * INTO i FROM public.drive_import_items WHERE id = p_item_id FOR UPDATE;
  IF i.status IN ('copied', 'skipped') AND i.media_asset_id IS NOT NULL THEN RETURN i.media_asset_id; END IF;
  -- A late call from an earlier try, which was uploading somewhere else, doesn't count. (No path yet: the worker from
  -- before this migration records a Google Doc only here; the new one always says where it uploads first.)
  IF i.status IS DISTINCT FROM 'copying' OR i.path <> p_path THEN RAISE EXCEPTION 'this import was stopped or taken over' USING ERRCODE = '55000'; END IF;
  IF NOT app.drive_user_can_add(j.sub_account_id, j.created_by) THEN RAISE EXCEPTION 'the person who started this import can no longer add files to this Library' USING ERRCODE = '42501'; END IF;

  -- One at a time for the same file in the same account.
  PERFORM pg_advisory_xact_lock(hashtextextended('drive:' || i.sub_account_id::text || ':' || i.drive_file_id || ':' || i.version, 0));
  SELECT m.id, coalesce((SELECT f.name FROM public.media_folders f WHERE f.id = m.folder_id), 'Unfiled') INTO v_asset, v_where
  FROM public.drive_import_items p JOIN public.media_assets m ON m.id = p.media_asset_id AND m.deleted_at IS NULL
  WHERE p.sub_account_id = i.sub_account_id AND p.drive_file_id = i.drive_file_id AND p.status = 'copied' AND p.version = i.version AND p.id <> i.id AND m.path <> p_path
  LIMIT 1;
  IF v_asset IS NOT NULL THEN
    INSERT INTO public.storage_trash (path) VALUES (p_path) ON CONFLICT DO NOTHING;
    UPDATE public.drive_import_items SET status = 'skipped', reason = 'Already in the Library, unchanged (in ' || v_where || ')', media_asset_id = v_asset, path = NULL, upload_id = NULL, bytes_done = 0 WHERE id = i.id;
    RETURN v_asset;
  END IF;

  SELECT m.id INTO v_asset FROM public.media_assets m WHERE m.path = p_path AND m.sub_account_id = j.sub_account_id;
  IF v_asset IS NULL THEN
    INSERT INTO public.media_assets (agency_id, sub_account_id, folder, folder_id, name, bucket, storage, path, mime, size_bytes, width, height, created_by)
    VALUES (j.agency_id, j.sub_account_id, 'other', (SELECT f.id FROM public.media_folders f WHERE f.id = coalesce(i.folder_id, j.folder_id)), left(p_name, 200), p_bucket, 'r2', p_path, p_mime, p_size, p_width, p_height, j.created_by)
    RETURNING id INTO v_asset;
  END IF;
  UPDATE public.drive_import_items SET status = 'copied', reason = NULL, media_asset_id = v_asset, size_bytes = p_size, bytes_done = p_size, path = p_path, upload_id = NULL WHERE id = i.id;
  RETURN v_asset;
END;
$$;
--> statement-breakpoint
-- Never a file that a Library row lists, now that Drive's second copies are queued too.
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.storage_trash_due(p_limit int DEFAULT 200) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.path FROM public.storage_trash t
  WHERE NOT EXISTS (SELECT 1 FROM public.contact_files f WHERE f.path = t.path)
    AND NOT EXISTS (SELECT 1 FROM public.media_assets m WHERE m.path = t.path)
  ORDER BY t.created_at LIMIT greatest(1, least(p_limit, 1000));
$$;
