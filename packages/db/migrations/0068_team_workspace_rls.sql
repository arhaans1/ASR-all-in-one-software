-- The agency team's workspace: team-only (clients never see it).

-- Personal boards: the owner of a board and the agency owners see it; anyone in the agency can put a
-- task on a colleague's board (as themselves), without being able to read that board.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.team_tasks FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.team_tasks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.team_tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY team_tasks_select ON public.team_tasks FOR SELECT TO authenticated
  USING ((app.is_agency_member(agency_id) AND (board_user_id = (SELECT auth.uid()) OR app.is_agency_owner(agency_id))) OR app.is_platform_admin());
--> statement-breakpoint
CREATE POLICY team_tasks_insert ON public.team_tasks FOR INSERT TO authenticated
  WITH CHECK (
    app.is_agency_member(agency_id) AND created_by = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.agency_members m WHERE m.agency_id = team_tasks.agency_id AND m.user_id = team_tasks.board_user_id)
  );
--> statement-breakpoint
CREATE POLICY team_tasks_update ON public.team_tasks FOR UPDATE TO authenticated
  USING (app.is_agency_member(agency_id) AND (board_user_id = (SELECT auth.uid()) OR app.is_agency_owner(agency_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.agency_members m WHERE m.agency_id = team_tasks.agency_id AND m.user_id = team_tasks.board_user_id));
--> statement-breakpoint
CREATE POLICY team_tasks_delete ON public.team_tasks FOR DELETE TO authenticated
  USING (app.is_agency_member(agency_id) AND (board_user_id = (SELECT auth.uid()) OR app.is_agency_owner(agency_id)));
--> statement-breakpoint
REVOKE ALL ON public.team_tasks FROM anon;
--> statement-breakpoint

-- Team chat per client account: the agency's members.
CREATE TRIGGER audit AFTER DELETE ON public.team_chat_messages FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.team_chat_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY team_chat_select ON public.team_chat_messages FOR SELECT TO authenticated USING (app.is_agency_member(agency_id) OR app.is_platform_admin());
--> statement-breakpoint
CREATE POLICY team_chat_insert ON public.team_chat_messages FOR INSERT TO authenticated
  WITH CHECK (app.is_agency_member(agency_id) AND author_user_id = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY team_chat_delete ON public.team_chat_messages FOR DELETE TO authenticated
  USING (author_user_id = (SELECT auth.uid()) OR app.is_agency_owner(agency_id));
--> statement-breakpoint
REVOKE ALL ON public.team_chat_messages FROM anon;
--> statement-breakpoint
REVOKE UPDATE ON public.team_chat_messages FROM authenticated;
--> statement-breakpoint

-- Read markers: each person's own.
ALTER TABLE public.team_chat_reads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY team_chat_reads_own ON public.team_chat_reads FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
REVOKE ALL ON public.team_chat_reads FROM anon;
--> statement-breakpoint

-- Quick notes per client account: the agency's members.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.team_notes FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.team_notes FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.team_notes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY team_notes_all ON public.team_notes FOR ALL TO authenticated
  USING (app.is_agency_member(agency_id) OR app.is_platform_admin()) WITH CHECK (app.is_agency_member(agency_id) OR app.is_platform_admin());
--> statement-breakpoint
REVOKE ALL ON public.team_notes FROM anon;
--> statement-breakpoint
-- Handing a task to a colleague moves it off your board (out of your view), which a plain UPDATE
-- under row-level security can't do. Allowed for the board's owner or an agency owner, to a member of the same agency.
CREATE FUNCTION app.hand_team_task(p_task_id uuid, p_to_user uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t record;
BEGIN
  SELECT * INTO t FROM public.team_tasks WHERE id = p_task_id;
  IF NOT FOUND OR NOT app.is_agency_member(t.agency_id) OR NOT (t.board_user_id = auth.uid() OR app.is_agency_owner(t.agency_id)) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.agency_members m WHERE m.agency_id = t.agency_id AND m.user_id = p_to_user) THEN
    RAISE EXCEPTION 'not an agency member' USING ERRCODE = '42501';
  END IF;
  UPDATE public.team_tasks SET board_user_id = p_to_user, status = 'todo', completed_at = NULL WHERE id = p_task_id;
  RETURN true;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.hand_team_task(uuid, uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.hand_team_task(uuid, uuid) TO authenticated;
