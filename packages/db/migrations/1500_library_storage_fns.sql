-- Storage used and limits, and "Import from Google Drive" (docs/R2.md, docs/DRIVE-IMPORT.md): the rules and functions
-- for 1499's columns and tables.

-- ── Previews ────────────────────────────────────────────────────────────────────────────────────────────────────
-- Set by the server once `<path>.preview.webp` is stored. It only says the preview exists; the address always comes from
-- the file's own path, so it can't point anywhere else.
GRANT UPDATE (preview_at) ON public.media_assets TO authenticated;
--> statement-breakpoint
-- ── Storage used and limits ─────────────────────────────────────────────────────────────────────────────────────
-- An account's limit in bytes: its own, else its client plan's, else none (null).
--> statement-breakpoint
CREATE FUNCTION app.storage_limit(p_sub_account_id uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(s.storage_limit_bytes, p.storage_limit_bytes)
  FROM public.sub_accounts s LEFT JOIN public.plans p ON p.id = s.plan_id
  WHERE s.id = p_sub_account_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.storage_limit(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
-- What counts: live Library files and contact files. Deleted (archived) Library files are kept but don't count, so deleting
-- files always makes room.
--> statement-breakpoint
CREATE FUNCTION app.storage_used(p_sub_account_id uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT sum(m.size_bytes) FROM public.media_assets m WHERE m.sub_account_id = p_sub_account_id AND m.deleted_at IS NULL), 0)::bigint
       + coalesce((SELECT sum(c.size_bytes) FROM public.contact_files c WHERE c.sub_account_id = p_sub_account_id), 0)::bigint;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.storage_used(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
CREATE FUNCTION app.storage_size_label(p_bytes bigint) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_bytes >= 1073741824 THEN rtrim(rtrim(to_char(p_bytes / 1073741824.0, 'FM999999990.00'), '0'), '.') || ' GB'
              ELSE greatest(round(p_bytes / 1048576.0), 1)::text || ' MB' END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.storage_size_label(bigint) FROM public, anon, authenticated;
--> statement-breakpoint
-- Refuses a file that would pass the account's limit. Files made by the AI generator are let through (a paid-for picture
-- isn't lost at the last step); they count towards what's used.
--> statement-breakpoint
CREATE FUNCTION app.storage_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_limit bigint;
BEGIN
  IF TG_TABLE_NAME = 'media_assets' THEN
    IF TG_OP = 'UPDATE' AND (OLD.deleted_at IS NULL OR NEW.deleted_at IS NOT NULL) THEN RETURN NEW; END IF;
    IF TG_OP = 'INSERT' AND (NEW.generated OR NEW.deleted_at IS NOT NULL) THEN RETURN NEW; END IF;
  END IF;
  v_limit := app.storage_limit(NEW.sub_account_id);
  IF v_limit IS NULL THEN RETURN NEW; END IF;
  -- One at a time per account, so two uploads finishing together can't both take the last of the room.
  PERFORM pg_advisory_xact_lock(hashtextextended('storage:' || NEW.sub_account_id::text, 0));
  IF app.storage_used(NEW.sub_account_id) + NEW.size_bytes > v_limit THEN
    RAISE EXCEPTION 'this account''s storage limit (%) is reached: delete files you don''t need, or ask your agency for more space', app.storage_size_label(v_limit) USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.storage_guard() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER storage_guard BEFORE INSERT OR UPDATE OF deleted_at ON public.media_assets FOR EACH ROW EXECUTE FUNCTION app.storage_guard();
--> statement-breakpoint
CREATE TRIGGER storage_guard BEFORE INSERT ON public.contact_files FOR EACH ROW EXECUTE FUNCTION app.storage_guard();
--> statement-breakpoint
-- For the Library page and before an upload starts: totals only, for anyone who uses the account's Library or contacts, or
-- its agency.
--> statement-breakpoint
CREATE FUNCTION app.storage_status(p_sub_account_id uuid) RETURNS TABLE (used_bytes bigint, archived_bytes bigint, limit_bytes bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (app.library_can(p_sub_account_id) OR app.has_module(p_sub_account_id, 'contacts')) THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT app.storage_used(p_sub_account_id),
    coalesce((SELECT sum(m.size_bytes) FROM public.media_assets m WHERE m.sub_account_id = p_sub_account_id AND m.deleted_at IS NOT NULL), 0)::bigint,
    app.storage_limit(p_sub_account_id);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.storage_status(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.storage_status(uuid) TO authenticated;
--> statement-breakpoint
-- Every client account of an agency, for Plan & usage (agency-wide people).
--> statement-breakpoint
CREATE FUNCTION app.agency_storage(p_agency_id uuid) RETURNS TABLE (sub_account_id uuid, name text, library_bytes bigint, contact_bytes bigint, archived_bytes bigint, files bigint, own_limit bigint, plan_limit bigint, plan_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_agency_member(p_agency_id) THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT s.id, s.name, coalesce(m.live, 0)::bigint, coalesce(c.bytes, 0)::bigint, coalesce(m.archived, 0)::bigint,
    (coalesce(m.n, 0) + coalesce(c.n, 0))::bigint, s.storage_limit_bytes, p.storage_limit_bytes, p.name
  FROM public.sub_accounts s
  LEFT JOIN public.plans p ON p.id = s.plan_id
  LEFT JOIN LATERAL (
    SELECT sum(a.size_bytes) FILTER (WHERE a.deleted_at IS NULL) AS live, sum(a.size_bytes) FILTER (WHERE a.deleted_at IS NOT NULL) AS archived,
      count(*) FILTER (WHERE a.deleted_at IS NULL) AS n
    FROM public.media_assets a WHERE a.sub_account_id = s.id) m ON true
  LEFT JOIN LATERAL (SELECT sum(f.size_bytes) AS bytes, count(*) AS n FROM public.contact_files f WHERE f.sub_account_id = s.id) c ON true
  WHERE s.agency_id = p_agency_id AND s.deleted_at IS NULL
  ORDER BY s.name;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.agency_storage(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.agency_storage(uuid) TO authenticated;
--> statement-breakpoint
-- The limits themselves: whoever manages the agency's client plans, like the email cap (0221). Null: no limit of its own.
--> statement-breakpoint
CREATE FUNCTION app.set_sub_account_storage_limit(p_sub_account_id uuid, p_bytes bigint) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub_account_id;
  IF v_agency IS NULL OR NOT app.can_agency(v_agency, 'saas_plans.manage') THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  IF p_bytes IS NOT NULL AND p_bytes <= 0 THEN RAISE EXCEPTION 'the storage limit must be more than 0' USING ERRCODE = '22023'; END IF;
  UPDATE public.sub_accounts SET storage_limit_bytes = p_bytes WHERE id = p_sub_account_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_sub_account_storage_limit(uuid, bigint) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_sub_account_storage_limit(uuid, bigint) TO authenticated;
--> statement-breakpoint
CREATE FUNCTION app.set_plan_storage_limit(p_plan_id uuid, p_bytes bigint) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT p.agency_id INTO v_agency FROM public.plans p WHERE p.id = p_plan_id AND p.level = 'sub_account';
  IF v_agency IS NULL OR NOT app.can_agency(v_agency, 'saas_plans.manage') THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  IF p_bytes IS NOT NULL AND p_bytes <= 0 THEN RAISE EXCEPTION 'the storage limit must be more than 0' USING ERRCODE = '22023'; END IF;
  UPDATE public.plans SET storage_limit_bytes = p_bytes WHERE id = p_plan_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_plan_storage_limit(uuid, bigint) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_plan_storage_limit(uuid, bigint) TO authenticated;
--> statement-breakpoint
-- ── Contact files in R2 ─────────────────────────────────────────────────────────────────────────────────────────
-- A contact file's row can go without the app (its contact is deleted): its R2 file is queued for the jobs tick. Files in
-- Supabase Storage keep their own sweep (app.orphan_storage_files).
--> statement-breakpoint
CREATE FUNCTION app.contact_file_trash() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.storage_trash (path) VALUES (OLD.path) ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contact_file_trash() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER contact_file_trash AFTER DELETE ON public.contact_files FOR EACH ROW WHEN (OLD.storage = 'r2') EXECUTE FUNCTION app.contact_file_trash();
--> statement-breakpoint
CREATE FUNCTION app.storage_trash_due(p_limit int DEFAULT 200) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.path FROM public.storage_trash t
  WHERE NOT EXISTS (SELECT 1 FROM public.contact_files f WHERE f.path = t.path)
  ORDER BY t.created_at LIMIT greatest(1, least(p_limit, 1000));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.storage_trash_due(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.storage_trash_due(int) TO app_service;
--> statement-breakpoint
CREATE FUNCTION app.storage_trash_done(p_paths text[]) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  DELETE FROM public.storage_trash WHERE path = ANY (p_paths);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.storage_trash_done(text[]) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.storage_trash_done(text[]) TO app_service;
--> statement-breakpoint
-- ── Google Drive connections ────────────────────────────────────────────────────────────────────────────────────
CREATE POLICY drive_connections_select ON public.drive_connections FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY drive_connections_delete ON public.drive_connections FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
--> statement-breakpoint
-- Everything but the token.
GRANT SELECT (user_id, google_email, last_error, created_at, updated_at), DELETE ON public.drive_connections TO authenticated;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.drive_connections FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- Saves the signed-in person's own connection (the token already sealed by the server).
--> statement-breakpoint
CREATE FUNCTION app.save_drive_connection(p_email text, p_token text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  IF coalesce(p_email, '') = '' OR length(p_email) > 320 OR coalesce(p_token, '') = '' OR length(p_token) > 4000 THEN RAISE EXCEPTION 'bad connection' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.drive_connections (user_id, google_email, refresh_token_encrypted) VALUES (auth.uid(), lower(p_email), p_token)
  ON CONFLICT (user_id) DO UPDATE SET google_email = EXCLUDED.google_email, refresh_token_encrypted = EXCLUDED.refresh_token_encrypted, last_error = NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.save_drive_connection(text, text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.save_drive_connection(text, text) TO authenticated;
--> statement-breakpoint
-- A person's sealed token: the server, for that person's own browsing of Drive, and the worker for a job it holds.
--> statement-breakpoint
CREATE FUNCTION app.drive_token(p_user_id uuid) RETURNS TABLE (google_email text, refresh_token_encrypted text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.google_email, c.refresh_token_encrypted FROM public.drive_connections c WHERE c.user_id = p_user_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_token(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_token(uuid) TO app_service;
--> statement-breakpoint
CREATE FUNCTION app.drive_connection_error(p_user_id uuid, p_error text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.drive_connections SET last_error = left(p_error, 300) WHERE user_id = p_user_id AND last_error IS DISTINCT FROM left(p_error, 300);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_connection_error(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_connection_error(uuid, text) TO app_service;
--> statement-breakpoint
-- ── Drive imports ───────────────────────────────────────────────────────────────────────────────────────────────
-- The agency's own people who use the account's Library. Clients' people don't see imports.
CREATE POLICY drive_import_jobs_select ON public.drive_import_jobs FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) AND app.library_can(sub_account_id));
--> statement-breakpoint
CREATE POLICY drive_import_jobs_insert ON public.drive_import_jobs FOR INSERT TO authenticated
  WITH CHECK (app.is_agency_member(agency_id) AND app.library_can(sub_account_id) AND created_by = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.drive_connections c WHERE c.user_id = (SELECT auth.uid()) AND c.google_email = drive_import_jobs.google_email)
    AND (folder_id IS NULL OR EXISTS (SELECT 1 FROM public.media_folders f WHERE f.id = folder_id AND f.sub_account_id = drive_import_jobs.sub_account_id)));
--> statement-breakpoint
CREATE POLICY drive_import_items_select ON public.drive_import_items FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) AND app.library_can(sub_account_id));
--> statement-breakpoint
GRANT SELECT, INSERT (agency_id, sub_account_id, created_by, google_email, folder_id, sources) ON public.drive_import_jobs TO authenticated;
--> statement-breakpoint
GRANT SELECT ON public.drive_import_items TO authenticated;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.drive_import_jobs FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.drive_import_items FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- Audited when a job starts, changes state or goes, not on every heartbeat; its items (progress, several writes per file)
-- aren't: each copied file's Library row is audited itself.
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE OF status ON public.drive_import_jobs FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- Stops an import: files already copied stay.
--> statement-breakpoint
CREATE FUNCTION app.drive_cancel_import(p_job_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.drive_import_jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM public.drive_import_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR NOT (app.is_agency_member(j.agency_id) AND app.library_can(j.sub_account_id)) THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  IF j.status NOT IN ('queued', 'scanning', 'copying') THEN RETURN; END IF;
  UPDATE public.drive_import_jobs SET status = 'cancelled', finished_at = now(), lease_until = NULL, worker = NULL WHERE id = p_job_id;
  UPDATE public.drive_import_items SET status = 'skipped', reason = 'The import was stopped' WHERE job_id = p_job_id AND status IN ('pending', 'copying');
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_cancel_import(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_cancel_import(uuid) TO authenticated;
--> statement-breakpoint
-- The worker (services/drive-worker, role app_service). Whether the person who started an import may still add files to
-- the account's Library: app.library_can's rule for a given person (their roles, or a live support grant).
--> statement-breakpoint
CREATE FUNCTION app.drive_user_can_add(p_sub_account_id uuid, p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM unnest(ARRAY['media', 'onboarding', 'project_studio', 'funnels', 'conversations', 'automations', 'social', 'meta_ads']) m
                 WHERE app.user_can(p_sub_account_id, p_user_id, m || '.view'))
    OR EXISTS (SELECT 1 FROM public.support_grants g JOIN public.sub_accounts s ON s.agency_id = g.agency_id AND s.id = p_sub_account_id AND s.deleted_at IS NULL
               WHERE g.platform_user_id = p_user_id AND g.revoked_at IS NULL AND g.expires_at > now() AND (g.sub_account_id IS NULL OR g.sub_account_id = s.id)
                 AND EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = p_user_id));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_user_can_add(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
-- The next job to work on: a queued one, or one whose worker stopped (its lease ran out). Files it was in the middle of go
-- back in line, keeping the parts that arrived.
--> statement-breakpoint
CREATE FUNCTION app.drive_claim_job(p_worker text, p_seconds int DEFAULT 120) RETURNS TABLE (id uuid, agency_id uuid, sub_account_id uuid, created_by uuid, folder_id uuid, sources jsonb, status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  SELECT j.id INTO v_id FROM public.drive_import_jobs j
  WHERE j.status = 'queued' OR (j.status IN ('scanning', 'copying') AND (j.lease_until IS NULL OR j.lease_until < now()))
  ORDER BY j.created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF v_id IS NULL THEN RETURN; END IF;
  UPDATE public.drive_import_items i SET status = 'pending' WHERE i.job_id = v_id AND i.status = 'copying';
  RETURN QUERY UPDATE public.drive_import_jobs j
  SET worker = left(p_worker, 100), lease_until = now() + make_interval(secs => p_seconds), started_at = coalesce(j.started_at, now()),
      status = CASE WHEN j.status = 'queued' THEN 'scanning' ELSE j.status END
  WHERE j.id = v_id
  RETURNING j.id, j.agency_id, j.sub_account_id, j.created_by, j.folder_id, j.sources, j.status;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_claim_job(text, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_claim_job(text, int) TO app_service;
--> statement-breakpoint
-- Keeps a job; false once it was stopped or another worker took it.
--> statement-breakpoint
CREATE FUNCTION app.drive_heartbeat(p_job_id uuid, p_worker text, p_seconds int DEFAULT 120) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.drive_import_jobs SET lease_until = now() + make_interval(secs => p_seconds)
  WHERE id = p_job_id AND worker = p_worker AND status IN ('scanning', 'copying');
  RETURN FOUND;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_heartbeat(uuid, text, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_heartbeat(uuid, text, int) TO app_service;
--> statement-breakpoint
-- The job, locked, when this worker still holds it; otherwise an error ends the worker's step.
--> statement-breakpoint
CREATE FUNCTION app.drive_held(p_job_id uuid, p_worker text) RETURNS public.drive_import_jobs
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.drive_import_jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM public.drive_import_jobs WHERE id = p_job_id AND worker = p_worker AND status IN ('scanning', 'copying') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'this import was stopped or taken over' USING ERRCODE = '55000'; END IF;
  RETURN j;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_held(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
-- The Library folder for a Drive folder, made when missing: `p_path` is the folder names from the import's folder down.
-- An existing folder of the same name is used. Names are cut to the Library's rules; past 20 levels files stay in the last.
--> statement-breakpoint
CREATE FUNCTION app.drive_ensure_folder(p_job_id uuid, p_worker text, p_path text[]) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.drive_import_jobs%ROWTYPE; v_parent uuid; v_next uuid; v_name text; v_n int := 0;
BEGIN
  j := app.drive_held(p_job_id, p_worker);
  IF NOT app.drive_user_can_add(j.sub_account_id, j.created_by) THEN RAISE EXCEPTION 'the person who started this import can no longer add files to this Library' USING ERRCODE = '42501'; END IF;
  v_parent := j.folder_id;
  FOREACH v_name IN ARRAY coalesce(p_path, '{}') LOOP
    v_n := v_n + 1;
    EXIT WHEN v_n > 20;
    v_name := btrim(left(btrim(regexp_replace(v_name, '[/[:cntrl:]]+', '-', 'g')), 80));
    IF v_name = '' THEN v_name := 'Folder'; END IF;
    SELECT f.id INTO v_next FROM public.media_folders f WHERE f.sub_account_id = j.sub_account_id AND f.parent_id IS NOT DISTINCT FROM v_parent AND lower(f.name) = lower(v_name);
    IF v_next IS NULL THEN
      INSERT INTO public.media_folders (agency_id, sub_account_id, parent_id, name, created_by) VALUES (j.agency_id, j.sub_account_id, v_parent, v_name, j.created_by)
      ON CONFLICT DO NOTHING RETURNING media_folders.id INTO v_next;
      IF v_next IS NULL THEN
        SELECT f.id INTO v_next FROM public.media_folders f WHERE f.sub_account_id = j.sub_account_id AND f.parent_id IS NOT DISTINCT FROM v_parent AND lower(f.name) = lower(v_name);
      END IF;
    END IF;
    v_parent := v_next;
  END LOOP;
  RETURN v_parent;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_ensure_folder(uuid, text, text[]) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_ensure_folder(uuid, text, text[]) TO app_service;
--> statement-breakpoint
-- Files found in Drive: [{id, name, folder_path, folder_id, mime, version, size, skip}]. `skip`: why it can't be copied.
--> statement-breakpoint
CREATE FUNCTION app.drive_add_items(p_job_id uuid, p_worker text, p_items jsonb) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j public.drive_import_jobs%ROWTYPE; v_n int;
BEGIN
  j := app.drive_held(p_job_id, p_worker);
  INSERT INTO public.drive_import_items (job_id, agency_id, sub_account_id, drive_file_id, name, folder_path, folder_id, drive_mime, version, size_bytes, status, reason)
  SELECT j.id, j.agency_id, j.sub_account_id, i->>'id', left(coalesce(nullif(btrim(i->>'name'), ''), 'File'), 300), left(coalesce(i->>'folder_path', ''), 2000),
    (SELECT f.id FROM public.media_folders f WHERE f.id = (i->>'folder_id')::uuid AND f.sub_account_id = j.sub_account_id),
    left(coalesce(i->>'mime', ''), 200), left(coalesce(i->>'version', ''), 200), (i->>'size')::bigint,
    CASE WHEN i->>'skip' IS NULL THEN 'pending' ELSE 'skipped' END, left(i->>'skip', 500)
  FROM jsonb_array_elements(p_items) i
  ON CONFLICT (job_id, drive_file_id, folder_path) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_add_items(uuid, text, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_add_items(uuid, text, jsonb) TO app_service;
--> statement-breakpoint
CREATE FUNCTION app.drive_scan_done(p_job_id uuid, p_worker text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.drive_held(p_job_id, p_worker);
  UPDATE public.drive_import_jobs SET status = 'copying' WHERE id = p_job_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_scan_done(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_scan_done(uuid, text) TO app_service;
--> statement-breakpoint
-- The next file to copy. One the account already has from an earlier import, unchanged in Drive and still in the Library,
-- is skipped here, so running an import again copies only what's new or changed.
--> statement-breakpoint
CREATE FUNCTION app.drive_next_item(p_job_id uuid, p_worker text) RETURNS SETOF public.drive_import_items
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.drive_import_items%ROWTYPE; v_where text;
BEGIN
  PERFORM app.drive_held(p_job_id, p_worker);
  LOOP
    SELECT * INTO i FROM public.drive_import_items WHERE job_id = p_job_id AND status = 'pending' ORDER BY attempts, created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT coalesce((SELECT f.name FROM public.media_folders f WHERE f.id = m.folder_id), 'Unfiled') INTO v_where
    FROM public.drive_import_items p JOIN public.media_assets m ON m.id = p.media_asset_id AND m.deleted_at IS NULL
    WHERE p.sub_account_id = i.sub_account_id AND p.drive_file_id = i.drive_file_id AND p.status = 'copied' AND p.version = i.version
    LIMIT 1;
    IF NOT FOUND THEN EXIT; END IF;
    UPDATE public.drive_import_items SET status = 'skipped', reason = 'Already in the Library, unchanged (in ' || v_where || ')' WHERE id = i.id;
  END LOOP;
  RETURN QUERY UPDATE public.drive_import_items SET status = 'copying', attempts = attempts + 1, reason = NULL WHERE id = i.id RETURNING *;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_next_item(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_next_item(uuid, text) TO app_service;
--> statement-breakpoint
-- How a file is going: where it's being uploaded and how much arrived.
--> statement-breakpoint
CREATE FUNCTION app.drive_item_progress(p_item_id uuid, p_worker text, p_path text, p_upload_id text, p_bytes bigint, p_size bigint DEFAULT NULL) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.drive_import_items i SET path = p_path, upload_id = p_upload_id, bytes_done = greatest(p_bytes, 0), size_bytes = coalesce(p_size, i.size_bytes)
  FROM public.drive_import_jobs j
  WHERE i.id = p_item_id AND j.id = i.job_id AND j.worker = p_worker AND j.status IN ('scanning', 'copying') AND i.status = 'copying';
  IF NOT FOUND THEN RAISE EXCEPTION 'this import was stopped or taken over' USING ERRCODE = '55000'; END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_item_progress(uuid, text, text, text, bigint, bigint) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_item_progress(uuid, text, text, text, bigint, bigint) TO app_service;
--> statement-breakpoint
-- Whether a file of this size still fits (null: yes; otherwise why not), before the bytes are copied.
--> statement-breakpoint
CREATE FUNCTION app.drive_room(p_job_id uuid, p_bytes bigint) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.drive_user_can_add(j.sub_account_id, j.created_by) THEN 'The person who started this import can no longer add files to this Library'
    WHEN app.storage_limit(j.sub_account_id) < app.storage_used(j.sub_account_id) + p_bytes THEN 'The account''s storage limit (' || app.storage_size_label(app.storage_limit(j.sub_account_id)) || ') is reached' END
  FROM public.drive_import_jobs j WHERE j.id = p_job_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_room(uuid, bigint) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_room(uuid, bigint) TO app_service;
--> statement-breakpoint
-- A copied file: its Library row, in the name of the person who started the import, after checking their rights again.
--> statement-breakpoint
CREATE FUNCTION app.drive_item_copied(p_item_id uuid, p_worker text, p_path text, p_name text, p_mime text, p_bucket text, p_size bigint, p_width int, p_height int) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.drive_import_items%ROWTYPE; j public.drive_import_jobs%ROWTYPE; v_asset uuid;
BEGIN
  SELECT * INTO i FROM public.drive_import_items WHERE id = p_item_id AND status = 'copying';
  IF NOT FOUND THEN RAISE EXCEPTION 'this import was stopped or taken over' USING ERRCODE = '55000'; END IF;
  j := app.drive_held(i.job_id, p_worker);
  IF NOT app.drive_user_can_add(j.sub_account_id, j.created_by) THEN RAISE EXCEPTION 'the person who started this import can no longer add files to this Library' USING ERRCODE = '42501'; END IF;
  IF NOT starts_with(p_path, j.sub_account_id::text || '/') OR position('..' in p_path) > 0 THEN RAISE EXCEPTION 'bad path' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.media_assets (agency_id, sub_account_id, folder, folder_id, name, bucket, storage, path, mime, size_bytes, width, height, created_by)
  VALUES (j.agency_id, j.sub_account_id, 'other', (SELECT f.id FROM public.media_folders f WHERE f.id = coalesce(i.folder_id, j.folder_id)), left(p_name, 200), p_bucket, 'r2', p_path, p_mime, p_size, p_width, p_height, j.created_by)
  RETURNING id INTO v_asset;
  UPDATE public.drive_import_items SET status = 'copied', reason = NULL, media_asset_id = v_asset, size_bytes = p_size, bytes_done = p_size, path = p_path, upload_id = NULL WHERE id = i.id;
  RETURN v_asset;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_item_copied(uuid, text, text, text, text, text, bigint, int, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_item_copied(uuid, text, text, text, text, text, bigint, int, int) TO app_service;
--> statement-breakpoint
-- A file that couldn't be copied: skipped (it never will be), or failed, tried again up to 3 times when `p_retry`.
--> statement-breakpoint
CREATE FUNCTION app.drive_item_stop(p_item_id uuid, p_worker text, p_status text, p_reason text, p_retry boolean DEFAULT false, p_keep_upload boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_status text;
BEGIN
  IF p_status NOT IN ('skipped', 'failed') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  UPDATE public.drive_import_items i
  SET status = CASE WHEN p_status = 'failed' AND p_retry AND i.attempts < 3 THEN 'pending' ELSE p_status END, reason = left(p_reason, 500),
      path = CASE WHEN p_keep_upload THEN i.path END, upload_id = CASE WHEN p_keep_upload THEN i.upload_id END, bytes_done = CASE WHEN p_keep_upload THEN i.bytes_done ELSE 0 END
  FROM public.drive_import_jobs j
  WHERE i.id = p_item_id AND j.id = i.job_id AND j.worker = p_worker AND j.status IN ('scanning', 'copying') AND i.status = 'copying'
  RETURNING i.status INTO v_status;
  RETURN v_status;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_item_stop(uuid, text, text, text, boolean, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_item_stop(uuid, text, text, text, boolean, boolean) TO app_service;
--> statement-breakpoint
CREATE FUNCTION app.drive_finish_job(p_job_id uuid, p_worker text, p_error text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.drive_held(p_job_id, p_worker);
  UPDATE public.drive_import_items SET status = 'failed', reason = coalesce(p_error, reason, 'The import ended before this file') WHERE job_id = p_job_id AND status IN ('pending', 'copying');
  UPDATE public.drive_import_jobs SET status = CASE WHEN p_error IS NULL THEN 'done' ELSE 'failed' END, error = left(p_error, 500), finished_at = now(), lease_until = NULL, worker = NULL WHERE id = p_job_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drive_finish_job(uuid, text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.drive_finish_job(uuid, text, text) TO app_service;
--> statement-breakpoint
-- ── Supabase Storage (without R2) ───────────────────────────────────────────────────────────────────────────────
-- The private buckets also take the new kinds. Anything a browser could run or draw is stored as application/octet-stream
-- (packages/core/src/file-types.ts), so only that, audio and previews are added. Nothing is removed; sizes stay.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping the private buckets'' new types';
    RETURN;
  END IF;
  UPDATE storage.buckets
  SET allowed_mime_types = (SELECT array_agg(DISTINCT m ORDER BY m) FROM unnest(allowed_mime_types || ARRAY['application/octet-stream', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/aac', 'audio/ogg', 'audio/webm', 'image/webp']) AS m)
  WHERE id IN ('library', 'contact-files') AND allowed_mime_types IS NOT NULL;
  UPDATE storage.buckets
  SET allowed_mime_types = (SELECT array_agg(DISTINCT m ORDER BY m) FROM unnest(allowed_mime_types || ARRAY['video/webm', 'video/x-m4v']) AS m)
  WHERE id = 'media' AND allowed_mime_types IS NOT NULL;
END $$;
