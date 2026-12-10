-- Page version history, docs/FUNNELS.md "Version history". Versions are written only by the trigger on pages
-- below (as the page's own change, so nobody inserts or edits them directly); anyone who can open the account's
-- pages can read them. They're a ledger of the pages table's changes (which is audited), so only removals by people
-- are audited here, not the trigger's own pruning.

ALTER TABLE public.page_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.page_versions FOR EACH ROW
  WHEN (coalesce(current_setting('app.pruning', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
REVOKE ALL ON public.page_versions FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.page_versions FROM authenticated;
--> statement-breakpoint
CREATE POLICY page_versions_select ON public.page_versions FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint

-- After a page's draft or published copy changes: keep the draft as it was before the edit (at most one such version
-- every 10 minutes, so typing doesn't fill the history; always when app.page_version_force is 'on', which restoring
-- sets, as kind 'restore') and every new published copy. The newest 50 per page are kept.
CREATE FUNCTION app.page_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  forced boolean := coalesce(current_setting('app.page_version_force', true), '') = 'on';
  last_at timestamptz;
  pruning text;
BEGIN
  IF OLD.content IS DISTINCT FROM NEW.content THEN
    SELECT max(created_at) INTO last_at FROM public.page_versions WHERE page_id = NEW.id AND kind <> 'publish';
    IF forced OR last_at IS NULL OR last_at < now() - interval '10 minutes' THEN
      INSERT INTO public.page_versions (agency_id, sub_account_id, page_id, title, content, kind, saved_at, created_by)
      VALUES (OLD.agency_id, OLD.sub_account_id, OLD.id, OLD.title, OLD.content, CASE WHEN forced THEN 'restore' ELSE 'save' END, OLD.updated_at, auth.uid());
    END IF;
  END IF;
  IF NEW.published_content IS NOT NULL AND NEW.published_content IS DISTINCT FROM OLD.published_content THEN
    INSERT INTO public.page_versions (agency_id, sub_account_id, page_id, title, content, kind, saved_at, created_by)
    VALUES (NEW.agency_id, NEW.sub_account_id, NEW.id, NEW.title, NEW.published_content, 'publish', now(), auth.uid());
  END IF;
  pruning := coalesce(current_setting('app.pruning', true), '');
  PERFORM set_config('app.pruning', 'on', true);
  DELETE FROM public.page_versions v WHERE v.page_id = NEW.id AND v.id NOT IN (
    SELECT k.id FROM public.page_versions k WHERE k.page_id = NEW.id ORDER BY k.created_at DESC, k.id DESC LIMIT 50
  );
  PERFORM set_config('app.pruning', pruning, true);
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.page_version() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER page_version AFTER UPDATE OF content, published_content ON public.pages FOR EACH ROW
  WHEN (OLD.content IS DISTINCT FROM NEW.content OR OLD.published_content IS DISTINCT FROM NEW.published_content)
  EXECUTE FUNCTION app.page_version();
