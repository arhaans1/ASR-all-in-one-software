-- Doc comments (docs/DOCS.md "Comments"): RLS, triggers, saving comment highlights for people who can only view a doc,
-- and alerts for @mentions, new comments and replies.

-- ── "Last edited" ignores comment highlights ─────────────────────────────────────────────────────────────────────
-- A comment's highlight is a mark in the doc (<span data-comment="<thread id>">). Adding or removing one changes the
-- doc's HTML but not its text, so it isn't an edit: edited_at and updated_by stay as they were.
CREATE FUNCTION app.doc_strip_comment_marks(p_html text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
  SELECT regexp_replace(p_html, '<span data-comment="[0-9a-f-]{36}">|</span>', '', 'g')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.doc_strip_comment_marks(text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.doc_strip_comment_marks(text) TO authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.docs_before_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.updated_by := coalesce(auth.uid(), NEW.created_by);
    NEW.edited_at := now();
    IF NEW.archived_at IS NOT NULL AND auth.uid() IS NOT NULL AND NOT app.can(NEW.sub_account_id, 'docs.delete') THEN
      RAISE EXCEPTION 'Only people who can delete docs can bin them' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.sub_account_id <> OLD.sub_account_id OR NEW.agency_id <> OLD.agency_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'A doc keeps its account and creator' USING ERRCODE = '42501';
  END IF;
  IF NEW.archived_at IS DISTINCT FROM OLD.archived_at AND auth.uid() IS NOT NULL AND NOT app.can(NEW.sub_account_id, 'docs.delete') THEN
    RAISE EXCEPTION 'Only people who can delete docs can bin or restore them' USING ERRCODE = '42501';
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title
     OR (NEW.html IS DISTINCT FROM OLD.html AND app.doc_strip_comment_marks(NEW.html) IS DISTINCT FROM app.doc_strip_comment_marks(OLD.html)) THEN
    NEW.edited_at := now();
    NEW.updated_by := coalesce(auth.uid(), OLD.updated_by);
  ELSE
    NEW.edited_at := OLD.edited_at;
    NEW.updated_by := OLD.updated_by;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Docs made before this migration: last edited when last changed.
ALTER TABLE public.docs DISABLE TRIGGER USER;
--> statement-breakpoint
UPDATE public.docs SET edited_at = updated_at;
--> statement-breakpoint
ALTER TABLE public.docs ENABLE TRIGGER USER;
--> statement-breakpoint

-- ── Comments ──────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.doc_comments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.doc_comments FROM anon;
--> statement-breakpoint
CREATE POLICY doc_comments_select ON public.doc_comments FOR SELECT TO authenticated
  USING (app.can(sub_account_id, 'docs.view'));
--> statement-breakpoint
-- Anyone who can view the doc comments, as themselves, unless the doc's comments are off or it's in the bin.
CREATE POLICY doc_comments_insert ON public.doc_comments FOR INSERT TO authenticated
  WITH CHECK (
    app.can(sub_account_id, 'docs.view') AND created_by = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.docs d WHERE d.id = doc_id AND d.sub_account_id = doc_comments.sub_account_id AND d.allow_comments AND d.archived_at IS NULL));
--> statement-breakpoint
-- Resolving and reopening is open to everyone who can comment; app.doc_comments_before_write keeps the rest to the writer.
CREATE POLICY doc_comments_update ON public.doc_comments FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'docs.view'))
  WITH CHECK (app.can(sub_account_id, 'docs.view'));
--> statement-breakpoint
CREATE POLICY doc_comments_delete ON public.doc_comments FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'docs.view') AND (created_by = (SELECT auth.uid()) OR app.can(sub_account_id, 'docs.delete')));
--> statement-breakpoint
CREATE FUNCTION app.doc_comments_before_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  p public.doc_comments;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.parent_id IS NOT NULL THEN
      SELECT * INTO p FROM public.doc_comments WHERE id = NEW.parent_id;
      IF NOT FOUND OR p.doc_id <> NEW.doc_id OR p.sub_account_id <> NEW.sub_account_id OR p.parent_id IS NOT NULL THEN
        RAISE EXCEPTION 'A reply goes under a comment on the same doc' USING ERRCODE = '22023';
      END IF;
    END IF;
    NEW.resolved_at := NULL;
    NEW.resolved_by := NULL;
    NEW.edited_at := NULL;
    RETURN NEW;
  END IF;
  IF NEW.doc_id <> OLD.doc_id OR NEW.sub_account_id <> OLD.sub_account_id OR NEW.agency_id <> OLD.agency_id
     OR NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at <> OLD.created_at OR NEW.quote IS DISTINCT FROM OLD.quote THEN
    RAISE EXCEPTION 'A comment stays where it was made' USING ERRCODE = '42501';
  END IF;
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.mentions IS DISTINCT FROM OLD.mentions THEN
    IF auth.uid() IS NOT NULL AND OLD.created_by IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Only the writer can edit a comment' USING ERRCODE = '42501';
    END IF;
    IF NEW.body IS DISTINCT FROM OLD.body THEN NEW.edited_at := now(); ELSE NEW.edited_at := OLD.edited_at; END IF;
  ELSE
    NEW.edited_at := OLD.edited_at;
  END IF;
  IF NEW.resolved_at IS DISTINCT FROM OLD.resolved_at THEN
    NEW.resolved_at := CASE WHEN NEW.resolved_at IS NULL THEN NULL ELSE now() END;
    NEW.resolved_by := CASE WHEN NEW.resolved_at IS NULL THEN NULL ELSE auth.uid() END;
  ELSE
    NEW.resolved_by := OLD.resolved_by;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.doc_comments_before_write() FROM public;
--> statement-breakpoint
CREATE TRIGGER doc_comments_before_write BEFORE INSERT OR UPDATE ON public.doc_comments FOR EACH ROW EXECUTE FUNCTION app.doc_comments_before_write();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.doc_comments FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.doc_comments FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- ── Highlights from people who can only view ─────────────────────────────────────────────────────────────────────
-- Commenting on text adds a highlight to the doc. Editors save it with the doc; people with docs.view only save it
-- here: the new HTML must be the doc as it is (same revision) with only comment highlights added or removed.
-- Returns the doc's new revision, or minus the current one when the doc changed since p_base_revision.
CREATE FUNCTION app.doc_save_comment_marks(p_doc_id uuid, p_html text, p_base_revision int) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  d public.docs;
  v_revision int;
BEGIN
  SELECT * INTO d FROM public.docs WHERE id = p_doc_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can(d.sub_account_id, 'docs.view') THEN
    RAISE EXCEPTION 'No doc with that id' USING ERRCODE = '42501';
  END IF;
  IF d.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This doc is in the bin' USING ERRCODE = '42501';
  END IF;
  IF NOT d.allow_comments AND NOT app.can(d.sub_account_id, 'docs.edit') THEN
    RAISE EXCEPTION 'Comments are off for this doc' USING ERRCODE = '42501';
  END IF;
  IF d.revision <> p_base_revision THEN
    RETURN -d.revision;
  END IF;
  IF p_html IS NULL OR app.doc_strip_comment_marks(p_html) IS DISTINCT FROM app.doc_strip_comment_marks(d.html) THEN
    RAISE EXCEPTION 'Only comment highlights can change here' USING ERRCODE = '22023';
  END IF;
  IF p_html = d.html THEN
    RETURN d.revision;
  END IF;
  UPDATE public.docs SET html = p_html, revision = revision + 1 WHERE id = p_doc_id RETURNING revision INTO v_revision;
  RETURN v_revision;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.doc_save_comment_marks(uuid, text, int) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.doc_save_comment_marks(uuid, text, int) TO authenticated;
--> statement-breakpoint

-- ── Alerts ────────────────────────────────────────────────────────────────────────────────────────────────────────
-- Called as the writer right after they save a comment (packages/core/src/doc-comments.ts): only their own comment,
-- saved in the last 10 minutes; each person is alerted once per comment. The people @mentioned in it ("doc_mention"),
-- and for a new comment the doc's creator, for a new reply the others in the thread ("doc_comment"). Only people who
-- work in the account and can open its docs; never the writer.
CREATE FUNCTION app.notify_doc_comment(p_comment_id uuid) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c public.doc_comments;
  r public.doc_comments;
  d public.docs;
  v_by text;
  v_link text;
  v_text text;
  v_n int := 0;
  v_m int;
BEGIN
  SELECT * INTO c FROM public.doc_comments WHERE id = p_comment_id;
  IF NOT FOUND OR c.created_by IS NULL OR c.created_by IS DISTINCT FROM auth.uid()
     OR c.updated_at < now() - interval '10 minutes' OR NOT app.can(c.sub_account_id, 'docs.view') THEN
    RETURN 0;
  END IF;
  SELECT * INTO d FROM public.docs WHERE id = c.doc_id;
  IF c.parent_id IS NULL THEN r := c; ELSE SELECT * INTO r FROM public.doc_comments WHERE id = c.parent_id; END IF;
  v_link := '/s/' || c.sub_account_id || '/docs/' || c.doc_id || '?comment=' || r.id || '#comment-' || c.id;
  SELECT coalesce(nullif(p.full_name, ''), p.email, 'A teammate') INTO v_by FROM public.profiles p WHERE p.id = auth.uid();
  v_by := coalesce(v_by, 'A teammate');
  v_text := left('On "' || left(d.title, 120) || '": "' || left(c.body, 300) || CASE WHEN char_length(c.body) > 300 THEN '…' ELSE '' END || '"', 2000);

  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT c.agency_id, c.sub_account_id, x.u, 'doc_mention', left(v_by || ' mentioned you in a comment', 200), v_text, v_link
  FROM (SELECT DISTINCT u FROM unnest(c.mentions) WITH ORDINALITY t(u, i) WHERE i <= 20 AND u IS NOT NULL) x
  WHERE x.u IS DISTINCT FROM auth.uid()
    AND NOT EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.user_id = x.u AND n.sub_account_id = c.sub_account_id AND n.kind = 'doc_mention' AND n.link = v_link)
    AND EXISTS (
      SELECT 1 FROM public.memberships mm
      WHERE mm.user_id = x.u AND mm.agency_id = c.agency_id AND mm.status = 'active'
        AND (mm.sub_account_id IS NULL OR mm.sub_account_id = c.sub_account_id)
        AND app.membership_grants(mm.id, 'docs.view'));
  GET DIAGNOSTICS v_m = ROW_COUNT;
  v_n := v_m;

  IF c.edited_at IS NULL THEN
    INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
    SELECT c.agency_id, c.sub_account_id, x.u, 'doc_comment',
      left(v_by || CASE WHEN c.parent_id IS NULL THEN ' commented on "' ELSE ' replied to a comment on "' END || left(d.title, 120) || '"', 200), v_text, v_link
    FROM (
      SELECT d.created_by AS u WHERE c.parent_id IS NULL
      UNION SELECT r.created_by WHERE c.parent_id IS NOT NULL
      UNION SELECT o.created_by FROM public.doc_comments o WHERE c.parent_id IS NOT NULL AND o.parent_id = r.id
    ) x
    WHERE x.u IS NOT NULL AND x.u IS DISTINCT FROM auth.uid() AND NOT (x.u = ANY (c.mentions))
      AND NOT EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.user_id = x.u AND n.sub_account_id = c.sub_account_id AND n.kind = 'doc_comment' AND n.link = v_link)
      AND EXISTS (
        SELECT 1 FROM public.memberships mm
        WHERE mm.user_id = x.u AND mm.agency_id = c.agency_id AND mm.status = 'active'
          AND (mm.sub_account_id IS NULL OR mm.sub_account_id = c.sub_account_id)
          AND app.membership_grants(mm.id, 'docs.view'));
    GET DIAGNOSTICS v_m = ROW_COUNT;
    v_n := v_n + v_m;
  END IF;
  RETURN v_n;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.notify_doc_comment(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.notify_doc_comment(uuid) TO authenticated;
--> statement-breakpoint
-- Who can be @mentioned on a client account's docs: everyone who works in it (its own team and the agency's) and can
-- open its docs. Names only (client users can't read the agency's team otherwise). For people who can view its docs.
CREATE FUNCTION app.doc_mention_candidates(p_sub_account_id uuid) RETURNS TABLE (user_id uuid, name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.can(p_sub_account_id, 'docs.view') THEN RETURN; END IF;
  RETURN QUERY
  SELECT DISTINCT ON (p.id) p.id, coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1), 'Team member')
  FROM public.memberships mm
  JOIN public.sub_accounts s ON s.id = p_sub_account_id AND s.agency_id = mm.agency_id
  JOIN public.profiles p ON p.id = mm.user_id
  WHERE mm.status = 'active' AND (mm.sub_account_id IS NULL OR mm.sub_account_id = p_sub_account_id)
    AND app.membership_grants(mm.id, 'docs.view')
  ORDER BY p.id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.doc_mention_candidates(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.doc_mention_candidates(uuid) TO authenticated;
