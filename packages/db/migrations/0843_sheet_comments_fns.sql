-- Sheet comments (docs/SHEETS.md "Comments"): RLS, triggers and alerts for @mentions, new comments and replies. Same
-- rules as doc comments (0803_doc_comments_fns.sql); alerts reuse the doc_mention / doc_comment kinds.

ALTER TABLE public.sheet_comments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.sheet_comments FROM anon;
--> statement-breakpoint
CREATE POLICY sheet_comments_select ON public.sheet_comments FOR SELECT TO authenticated
  USING (app.can(sub_account_id, 'docs.view'));
--> statement-breakpoint
-- Anyone who can view the sheet comments, as themselves, unless it's in the bin.
CREATE POLICY sheet_comments_insert ON public.sheet_comments FOR INSERT TO authenticated
  WITH CHECK (
    app.can(sub_account_id, 'docs.view') AND created_by = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.sheets s WHERE s.id = sheet_id AND s.sub_account_id = sheet_comments.sub_account_id AND s.archived_at IS NULL));
--> statement-breakpoint
-- Resolving and reopening is open to everyone who can comment; app.sheet_comments_before_write keeps the rest to the
-- writer (text) and to editors (moving a thread's cell).
CREATE POLICY sheet_comments_update ON public.sheet_comments FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'docs.view'))
  WITH CHECK (app.can(sub_account_id, 'docs.view'));
--> statement-breakpoint
CREATE POLICY sheet_comments_delete ON public.sheet_comments FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'docs.view') AND (created_by = (SELECT auth.uid()) OR app.can(sub_account_id, 'docs.delete')));
--> statement-breakpoint
CREATE FUNCTION app.sheet_comments_before_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  p public.sheet_comments;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.parent_id IS NOT NULL THEN
      SELECT * INTO p FROM public.sheet_comments WHERE id = NEW.parent_id;
      IF NOT FOUND OR p.sheet_id <> NEW.sheet_id OR p.sub_account_id <> NEW.sub_account_id OR p.parent_id IS NOT NULL THEN
        RAISE EXCEPTION 'A reply goes under a comment on the same sheet' USING ERRCODE = '22023';
      END IF;
    END IF;
    NEW.resolved_at := NULL;
    NEW.resolved_by := NULL;
    NEW.edited_at := NULL;
    RETURN NEW;
  END IF;
  IF NEW.sheet_id <> OLD.sheet_id OR NEW.sub_account_id <> OLD.sub_account_id OR NEW.agency_id <> OLD.agency_id
     OR NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'A comment stays where it was made' USING ERRCODE = '42501';
  END IF;
  IF (NEW.tab_id IS DISTINCT FROM OLD.tab_id OR NEW.cell IS DISTINCT FROM OLD.cell)
     AND auth.uid() IS NOT NULL AND NOT app.can(NEW.sub_account_id, 'docs.edit') THEN
    RAISE EXCEPTION 'Only people who can edit the sheet move comments' USING ERRCODE = '42501';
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
REVOKE ALL ON FUNCTION app.sheet_comments_before_write() FROM public;
--> statement-breakpoint
CREATE TRIGGER sheet_comments_before_write BEFORE INSERT OR UPDATE ON public.sheet_comments FOR EACH ROW EXECUTE FUNCTION app.sheet_comments_before_write();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.sheet_comments FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.sheet_comments FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- ── Alerts ────────────────────────────────────────────────────────────────────────────────────────────────────────
-- Called as the writer right after they save a comment (packages/core/src/sheet-comments.ts): only their own comment,
-- saved in the last 10 minutes; each person is alerted once per comment. The people @mentioned in it ("doc_mention"),
-- and for a new comment the sheet's creator, for a new reply the others in the thread ("doc_comment"). Only people who
-- work in the account and can open its docs and sheets; never the writer.
CREATE FUNCTION app.notify_sheet_comment(p_comment_id uuid) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c public.sheet_comments;
  r public.sheet_comments;
  s public.sheets;
  v_by text;
  v_link text;
  v_text text;
  v_n int := 0;
  v_m int;
BEGIN
  SELECT * INTO c FROM public.sheet_comments WHERE id = p_comment_id;
  IF NOT FOUND OR c.created_by IS NULL OR c.created_by IS DISTINCT FROM auth.uid()
     OR c.updated_at < now() - interval '10 minutes' OR NOT app.can(c.sub_account_id, 'docs.view') THEN
    RETURN 0;
  END IF;
  SELECT * INTO s FROM public.sheets WHERE id = c.sheet_id;
  IF c.parent_id IS NULL THEN r := c; ELSE SELECT * INTO r FROM public.sheet_comments WHERE id = c.parent_id; END IF;
  v_link := '/s/' || c.sub_account_id || '/sheets/' || c.sheet_id || '?comment=' || r.id || '#comment-' || c.id;
  SELECT coalesce(nullif(p.full_name, ''), p.email, 'A teammate') INTO v_by FROM public.profiles p WHERE p.id = auth.uid();
  v_by := coalesce(v_by, 'A teammate');
  v_text := left('On "' || left(s.title, 120) || '" (' || coalesce(r.cell, '') || '): "' || left(c.body, 300) || CASE WHEN char_length(c.body) > 300 THEN '…' ELSE '' END || '"', 2000);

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
      left(v_by || CASE WHEN c.parent_id IS NULL THEN ' commented on "' ELSE ' replied to a comment on "' END || left(s.title, 120) || '"', 200), v_text, v_link
    FROM (
      SELECT s.created_by AS u WHERE c.parent_id IS NULL
      UNION SELECT r.created_by WHERE c.parent_id IS NOT NULL
      UNION SELECT o.created_by FROM public.sheet_comments o WHERE c.parent_id IS NOT NULL AND o.parent_id = r.id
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
REVOKE ALL ON FUNCTION app.notify_sheet_comment(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.notify_sheet_comment(uuid) TO authenticated;
