-- My board ↔ project tasks (docs/ONBOARDING-REVAMP.md "My board"). A team task of a project that's assigned to someone
-- is a card on that person's board, one card per task (team_tasks.project_task_id, unique since 1422). The database keeps
-- the card in step with the task, whoever changes it (the project board, MCP, a template):
--   assigned            → a card in the assignee's To do
--   reassigned          → the card moves to the new person's To do (or Done, if the task is done)
--   ticked / unticked   → the card goes to Done / back to To do
--   renamed             → the card's title follows
--   unassigned, made a client task, or deleted → the card goes (a card already in Done stays, unlinked, as history)
-- The other way (a card dragged into or out of Done ticks or unticks its task) goes through app.board_set_project_task,
-- called by the app; nothing here writes project_tasks from team_tasks, so the two never loop.
CREATE FUNCTION app.sync_project_task_card() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_want boolean;
  v_status text;
  v_top int := -floor(extract(epoch FROM now()))::int; -- newest at the top, as createTeamTask does
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- BEFORE DELETE: the foreign key would unlink the card first. A card in Done stays as history.
    DELETE FROM public.team_tasks WHERE project_task_id = OLD.id AND status <> 'done';
    RETURN OLD;
  END IF;

  v_want := NEW.owner = 'team' AND NEW.assignee_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.agency_members m WHERE m.agency_id = NEW.agency_id AND m.user_id = NEW.assignee_id);
  SELECT * INTO c FROM public.team_tasks WHERE project_task_id = NEW.id;

  IF NOT v_want THEN
    IF c.id IS NOT NULL THEN
      IF c.status = 'done' THEN
        UPDATE public.team_tasks SET project_task_id = NULL WHERE id = c.id;
      ELSE
        DELETE FROM public.team_tasks WHERE id = c.id;
      END IF;
    END IF;
    RETURN NULL;
  END IF;

  IF c.id IS NULL THEN
    IF NOT NEW.done THEN
      INSERT INTO public.team_tasks (agency_id, sub_account_id, board_user_id, title, status, position, project_task_id, created_by)
      VALUES (NEW.agency_id, NEW.sub_account_id, NEW.assignee_id, left(NEW.name, 300), 'todo', v_top, NEW.id, coalesce(auth.uid(), NEW.assignee_id));
    END IF;
    RETURN NULL;
  END IF;

  v_status := CASE
    WHEN NEW.done THEN 'done'
    WHEN c.board_user_id <> NEW.assignee_id OR c.status = 'done' THEN 'todo'
    ELSE c.status -- To do or Doing: the board's own
  END;
  UPDATE public.team_tasks SET
      board_user_id = NEW.assignee_id,
      sub_account_id = NEW.sub_account_id,
      title = left(NEW.name, 300),
      status = v_status,
      completed_at = CASE WHEN v_status = 'done' THEN coalesce(c.completed_at, NEW.completed_at, now()) END,
      archived_at = CASE WHEN v_status = 'done' AND c.status = 'done' AND c.board_user_id = NEW.assignee_id THEN c.archived_at END,
      position = CASE WHEN v_status <> c.status OR c.board_user_id <> NEW.assignee_id THEN v_top ELSE c.position END
    WHERE id = c.id
      AND (board_user_id, sub_account_id, title, status) IS DISTINCT FROM (NEW.assignee_id, NEW.sub_account_id, left(NEW.name, 300), v_status);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sync_project_task_card() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER sync_card AFTER INSERT OR UPDATE OF assignee_id, done, name, owner, sub_account_id ON public.project_tasks
  FOR EACH ROW EXECUTE FUNCTION app.sync_project_task_card();
--> statement-breakpoint
CREATE TRIGGER sync_card_delete BEFORE DELETE ON public.project_tasks
  FOR EACH ROW EXECUTE FUNCTION app.sync_project_task_card();
--> statement-breakpoint

-- A card dragged into Done (p_done true) or out of it (false) ticks or unticks its project task. Allowed for the board's
-- owner or an agency owner, when the task is assigned to the person doing it (even without the Projects module in that
-- client account: it's their own task) or they could tick it on the project board (Projects module, team side). The
-- task's own rules still apply (app.project_task_order: a task waiting for another can't be ticked). Returns false for a
-- card that isn't a project task's.
CREATE FUNCTION app.board_set_project_task(p_card_id uuid, p_done boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; t record;
BEGIN
  SELECT * INTO c FROM public.team_tasks WHERE id = p_card_id;
  IF NOT FOUND OR NOT app.is_agency_member(c.agency_id) OR NOT (c.board_user_id = auth.uid() OR app.is_agency_owner(c.agency_id)) THEN
    RAISE EXCEPTION 'card not found' USING ERRCODE = 'P0002';
  END IF;
  IF c.project_task_id IS NULL THEN RETURN false; END IF;
  SELECT id, sub_account_id, assignee_id, done INTO t FROM public.project_tasks WHERE id = c.project_task_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT (t.assignee_id = auth.uid() OR (app.has_module(t.sub_account_id, 'projects') AND app.project_team_side(t.sub_account_id))) THEN
    RAISE EXCEPTION 'not allowed to change this project task' USING ERRCODE = '42501';
  END IF;
  IF t.done IS DISTINCT FROM p_done THEN
    UPDATE public.project_tasks SET done = p_done WHERE id = t.id;
  END IF;
  RETURN true;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.board_set_project_task(uuid, boolean) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.board_set_project_task(uuid, boolean) TO authenticated;
--> statement-breakpoint

-- "Unassign me": the project task goes back to unassigned and its card leaves the board (a card isn't deleted on its
-- own while its task is still assigned). The board's owner or an agency owner.
CREATE FUNCTION app.board_unassign_project_task(p_card_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM public.team_tasks WHERE id = p_card_id;
  IF NOT FOUND OR NOT app.is_agency_member(c.agency_id) OR NOT (c.board_user_id = auth.uid() OR app.is_agency_owner(c.agency_id)) THEN
    RAISE EXCEPTION 'card not found' USING ERRCODE = 'P0002';
  END IF;
  IF c.project_task_id IS NULL THEN RETURN false; END IF;
  UPDATE public.project_tasks SET assignee_id = NULL WHERE id = c.project_task_id AND assignee_id = c.board_user_id;
  RETURN true;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.board_unassign_project_task(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.board_unassign_project_task(uuid) TO authenticated;
--> statement-breakpoint

-- Handing a project task's card to a colleague reassigns the task (sync_card then moves the card); other cards move as
-- before.
CREATE OR REPLACE FUNCTION app.hand_team_task(p_task_id uuid, p_to_user uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t record;
BEGIN
  SELECT * INTO t FROM public.team_tasks WHERE id = p_task_id;
  IF NOT FOUND OR NOT app.is_agency_member(t.agency_id) OR NOT (t.board_user_id = auth.uid() OR app.is_agency_owner(t.agency_id)) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.agency_members m WHERE m.agency_id = t.agency_id AND m.user_id = p_to_user) THEN
    RAISE EXCEPTION 'not an agency member' USING ERRCODE = '42501';
  END IF;
  IF t.project_task_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.project_tasks pt WHERE pt.id = t.project_task_id AND pt.owner = 'team') THEN
    UPDATE public.project_tasks SET assignee_id = p_to_user WHERE id = t.project_task_id;
    RETURN true;
  END IF;
  UPDATE public.team_tasks SET board_user_id = p_to_user, status = 'todo', completed_at = NULL, archived_at = NULL WHERE id = p_task_id;
  RETURN true;
END; $$;
