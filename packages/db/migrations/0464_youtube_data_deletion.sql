-- Data deletion within 7 days (privacy policy, "Data retention and deletion"; Google API Services User Data Policy).
--
-- 1. YouTube: data obtained through the YouTube API Services goes as soon as YouTube is disconnected or the
--    account is deleted. Deleting a youtube_connections row (Disconnect, or the account archived below) clears
--    every webinar's stored broadcast in that account (ids, ingest address, encrypted stream key), and its Video
--    link when that was the broadcast's link. Archiving a client account or an agency deletes its connections.
-- 2. Deleted (archived) agencies and client accounts are purged for good within 7 days instead of 30: they can be
--    restored for 6 days 23 hours, and the jobs tick (every 15 minutes) removes them right after.

CREATE FUNCTION app.youtube_connection_deleted() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- A client account being hard-deleted takes its webinars with it.
  IF NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = OLD.sub_account_id) THEN RETURN NULL; END IF;
  UPDATE public.webinars w
     SET youtube = NULL,
         video_url = CASE WHEN w.video_url = w.youtube ->> 'watchUrl' THEN NULL ELSE w.video_url END
   WHERE w.sub_account_id = OLD.sub_account_id AND w.youtube IS NOT NULL;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.youtube_connection_deleted() FROM public;
--> statement-breakpoint
CREATE TRIGGER youtube_data_cleanup AFTER DELETE ON public.youtube_connections
  FOR EACH ROW EXECUTE FUNCTION app.youtube_connection_deleted();
--> statement-breakpoint

-- Archiving a client account or an agency deletes its YouTube data straight away (it isn't kept for the restore window).
CREATE FUNCTION app.archived_youtube_cleanup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'agencies' THEN
    DELETE FROM public.youtube_connections WHERE agency_id = NEW.id;
    UPDATE public.webinars w
       SET youtube = NULL,
           video_url = CASE WHEN w.video_url = w.youtube ->> 'watchUrl' THEN NULL ELSE w.video_url END
     WHERE w.agency_id = NEW.id AND w.youtube IS NOT NULL;
  ELSE
    DELETE FROM public.youtube_connections WHERE sub_account_id = NEW.id;
    UPDATE public.webinars w
       SET youtube = NULL,
           video_url = CASE WHEN w.video_url = w.youtube ->> 'watchUrl' THEN NULL ELSE w.video_url END
     WHERE w.sub_account_id = NEW.id AND w.youtube IS NOT NULL;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.archived_youtube_cleanup() FROM public;
--> statement-breakpoint
CREATE TRIGGER archived_youtube_cleanup AFTER UPDATE OF deleted_at ON public.sub_accounts
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.archived_youtube_cleanup();
--> statement-breakpoint
CREATE TRIGGER archived_youtube_cleanup AFTER UPDATE OF deleted_at ON public.agencies
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.archived_youtube_cleanup();
--> statement-breakpoint

-- Anything already archived when this runs loses its YouTube data now.
DELETE FROM public.youtube_connections c
 WHERE EXISTS (SELECT 1 FROM public.sub_accounts s JOIN public.agencies a ON a.id = s.agency_id
                WHERE s.id = c.sub_account_id AND (s.deleted_at IS NOT NULL OR a.deleted_at IS NOT NULL));
--> statement-breakpoint
UPDATE public.webinars w
   SET youtube = NULL,
       video_url = CASE WHEN w.video_url = w.youtube ->> 'watchUrl' THEN NULL ELSE w.video_url END
 WHERE w.youtube IS NOT NULL
   AND EXISTS (SELECT 1 FROM public.sub_accounts s JOIN public.agencies a ON a.id = s.agency_id
                WHERE s.id = w.sub_account_id AND (s.deleted_at IS NOT NULL OR a.deleted_at IS NOT NULL));
--> statement-breakpoint

-- ── Restore window and purge: 7 days ────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION app.restore_agency(p_agency_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.agencies%ROWTYPE;
BEGIN
  IF NOT app.is_platform_admin() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO a FROM public.agencies WHERE id = p_agency_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'agency not found' USING ERRCODE = 'P0002'; END IF;
  IF a.deleted_at IS NULL THEN RAISE EXCEPTION 'this agency isn''t deleted' USING ERRCODE = '22023'; END IF;
  IF a.deleted_at < now() - interval '6 days 23 hours' THEN RAISE EXCEPTION 'it was deleted 7 days ago and can no longer be restored' USING ERRCODE = '22023'; END IF;
  UPDATE public.agencies SET deleted_at = NULL, deleted_by = NULL WHERE id = a.id;
  -- Client accounts deleted on their own stay deleted (restore them from the agency's client accounts).
  UPDATE public.memberships m SET status = 'active' WHERE m.agency_id = a.id AND m.status = 'archived'
    AND (m.sub_account_id IS NULL OR EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = m.sub_account_id AND s.deleted_at IS NULL));
END; $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.restore_sub_account(p_sub_account_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sub_accounts%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can_agency_on(s.agency_id, NULL, 'sub_accounts.delete') THEN
    RAISE EXCEPTION 'you don''t have permission to restore client accounts' USING ERRCODE = '42501';
  END IF;
  IF s.deleted_at IS NULL THEN RAISE EXCEPTION 'this account isn''t deleted' USING ERRCODE = '22023'; END IF;
  IF NOT app.agency_live(s.agency_id) THEN RAISE EXCEPTION 'restore the agency first' USING ERRCODE = '22023'; END IF;
  IF s.deleted_at < now() - interval '6 days 23 hours' THEN RAISE EXCEPTION 'it was deleted 7 days ago and can no longer be restored' USING ERRCODE = '22023'; END IF;
  UPDATE public.sub_accounts SET deleted_at = NULL, deleted_by = NULL WHERE id = s.id;
  UPDATE public.memberships SET status = 'active' WHERE sub_account_id = s.id AND status = 'archived';
END; $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.archived_sub_accounts(p_agency_id uuid)
 RETURNS TABLE(id uuid, name text, kind text, deleted_at timestamp with time zone, purge_at timestamp with time zone)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, s.name, s.kind, s.deleted_at, s.deleted_at + interval '6 days 23 hours'
  FROM public.sub_accounts s
  WHERE s.agency_id = p_agency_id AND s.deleted_at IS NOT NULL AND app.can_agency_on(p_agency_id, NULL, 'sub_accounts.delete')
  ORDER BY s.deleted_at DESC;
$$;
--> statement-breakpoint

-- Hard-deletes client accounts and agencies archived 7 days ago, with everything in them, a few per run.
-- Their audit trail goes too; one 'purge' row records that it happened.
CREATE OR REPLACE FUNCTION app.purge_archived() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT s.id, s.agency_id FROM public.sub_accounts s WHERE s.deleted_at < now() - interval '6 days 23 hours' ORDER BY s.deleted_at LIMIT 10 LOOP
    BEGIN
      DELETE FROM public.opportunities WHERE sub_account_id = r.id;
      DELETE FROM public.sub_accounts WHERE id = r.id;
      DELETE FROM public.audit_log WHERE sub_account_id = r.id;
      INSERT INTO public.audit_log (agency_id, action, entity_type, entity_id) VALUES (r.agency_id, 'purge', 'sub_accounts', r.id);
      n := n + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'purge of client account % failed: %', r.id, SQLERRM;
    END;
  END LOOP;
  FOR r IN SELECT a.id FROM public.agencies a WHERE a.deleted_at < now() - interval '6 days 23 hours' ORDER BY a.deleted_at LIMIT 3 LOOP
    BEGIN
      DELETE FROM public.opportunities WHERE agency_id = r.id;
      DELETE FROM public.memberships WHERE agency_id = r.id;
      DELETE FROM public.agencies WHERE id = r.id;
      DELETE FROM public.audit_log WHERE agency_id = r.id;
      INSERT INTO public.audit_log (action, entity_type, entity_id) VALUES ('purge', 'agencies', r.id);
      n := n + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'purge of agency % failed: %', r.id, SQLERRM;
    END;
  END LOOP;
  RETURN n;
END; $$;
