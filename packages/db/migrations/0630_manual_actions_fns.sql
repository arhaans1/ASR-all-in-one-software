-- Manual actions (docs/AUTOMATIONS-MCP.md "Manual actions"; GHL's Manual Actions): a call, WhatsApp message or email an
-- automation asks the team to do by hand. The automations runner adds them (app.workflow_manual_action, app_service);
-- people with the contacts module see the ones on contacts they can see (and the ones given to them, as tasks), and
-- can only mark them done or skipped, add a note or hand them to someone else. Marking one done or skipped wakes the
-- run at once; a run that stops (finished elsewhere, stopped, contact merged) closes its open actions.

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.manual_actions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.manual_actions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

ALTER TABLE public.manual_actions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.manual_actions FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.manual_actions FROM authenticated;
--> statement-breakpoint
GRANT UPDATE (status, note, assigned_user_id) ON public.manual_actions TO authenticated;
--> statement-breakpoint
CREATE POLICY manual_actions_select ON public.manual_actions FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id));
--> statement-breakpoint
CREATE POLICY manual_actions_update ON public.manual_actions FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id))
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id));
--> statement-breakpoint

-- Only open actions change: done or skipped (recording who and when), a note, a teammate from the account's team.
-- "cancelled" is set only when the run stops (app.manual_actions_close).
CREATE FUNCTION app.manual_action_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.assigned_user_id IS NOT NULL AND NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id
     AND NOT app.is_account_person(NEW.agency_id, NEW.sub_account_id, NEW.assigned_user_id) THEN
    RAISE EXCEPTION 'The person must be on this account''s team' USING ERRCODE = '23514';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status <> 'pending' OR OLD.resumed_at IS NOT NULL THEN
      RAISE EXCEPTION 'This action was already dealt with' USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'cancelled' AND coalesce(current_setting('app.manual_cancel', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Mark it done or skip it' USING ERRCODE = '23514';
    END IF;
    IF NEW.status IN ('done', 'skipped') THEN
      NEW.completed_at := now();
      NEW.completed_by := auth.uid();
    END IF;
  ELSIF OLD.status <> 'pending' AND (NEW.note IS DISTINCT FROM OLD.note OR NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id) THEN
    RAISE EXCEPTION 'This action was already dealt with' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.manual_action_guard() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER manual_action_guard BEFORE UPDATE ON public.manual_actions FOR EACH ROW EXECUTE FUNCTION app.manual_action_guard();
--> statement-breakpoint

-- Done or skipped: the run waiting at that step is due now (the runner picks it up on its next tick).
CREATE FUNCTION app.manual_action_wake() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.workflow_enrollments SET next_run_at = now()
  WHERE id = NEW.enrollment_id AND status = 'active' AND current_step = NEW.step_index AND next_run_at > now();
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.manual_action_wake() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER manual_action_wake AFTER UPDATE OF status ON public.manual_actions FOR EACH ROW
  WHEN (OLD.status = 'pending' AND NEW.status IN ('done', 'skipped') AND NEW.resumed_at IS NULL)
  EXECUTE FUNCTION app.manual_action_wake();
--> statement-breakpoint

-- A run that stops closes its open actions: still to do ones are cancelled (they leave the queue).
CREATE FUNCTION app.manual_actions_close() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM set_config('app.manual_cancel', 'on', true);
  UPDATE public.manual_actions SET status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END, resumed_at = now()
  WHERE enrollment_id = NEW.id AND resumed_at IS NULL;
  PERFORM set_config('app.manual_cancel', '', true);
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.manual_actions_close() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER manual_actions_close AFTER UPDATE OF status ON public.workflow_enrollments FOR EACH ROW
  WHEN (OLD.status = 'active' AND NEW.status <> 'active')
  EXECUTE FUNCTION app.manual_actions_close();
--> statement-breakpoint

-- "Manual action" automation step. The first visit adds the action (given to a teammate, the contact's owner, or
-- nobody) and parks the run at the step; later visits report it: still open (checked again within 6 hours, or at once
-- when someone deals with it), or done / skipped, which closes it (resumed_at) and returns who did it and their note.
-- Returns null when the run isn't active.
CREATE FUNCTION app.workflow_manual_action(p_id uuid, p_step int, p_kind text, p_title text, p_instructions text, p_assignee uuid, p_to_owner boolean, p_detail text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; a record; v_user uuid; v_id uuid; v_by text;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO a FROM public.manual_actions WHERE enrollment_id = p_id AND step_index = p_step AND resumed_at IS NULL FOR UPDATE;
  IF FOUND THEN
    IF a.status IN ('done', 'skipped') THEN
      UPDATE public.manual_actions SET resumed_at = now() WHERE id = a.id;
      SELECT coalesce(nullif(btrim(p.full_name), ''), p.email) INTO v_by FROM public.profiles p WHERE p.id = a.completed_by;
      RETURN jsonb_build_object('status', a.status, 'by', v_by, 'note', a.note);
    END IF;
    UPDATE public.workflow_enrollments SET current_step = p_step, next_run_at = now() + interval '6 hours' WHERE id = p_id;
    RETURN jsonb_build_object('status', 'pending', 'id', a.id);
  END IF;
  IF p_to_owner THEN
    SELECT owner_user_id INTO v_user FROM public.contacts WHERE id = e.contact_id AND sub_account_id = e.sub_account_id;
  ELSE
    v_user := p_assignee;
  END IF;
  IF v_user IS NOT NULL AND NOT app.is_account_person(e.agency_id, e.sub_account_id, v_user) THEN v_user := NULL; END IF;
  INSERT INTO public.manual_actions (agency_id, sub_account_id, workflow_id, enrollment_id, step_index, contact_id, kind, title, instructions, assigned_user_id)
  VALUES (e.agency_id, e.sub_account_id, e.workflow_id, e.id, p_step, e.contact_id,
    CASE WHEN p_kind IN ('call', 'whatsapp', 'email', 'other') THEN p_kind ELSE 'other' END,
    left(coalesce(nullif(btrim(p_title), ''), 'Manual action'), 200), left(coalesce(p_instructions, ''), 5000), v_user)
  RETURNING id INTO v_id;
  UPDATE public.workflow_enrollments SET current_step = p_step, next_run_at = now() + interval '6 hours' WHERE id = p_id;
  INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, step_index, kind, detail)
  VALUES (e.agency_id, e.sub_account_id, e.workflow_id, e.id, e.contact_id, p_step, 'waiting', left(p_detail, 1000));
  RETURN jsonb_build_object('status', 'created', 'id', v_id);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_manual_action(uuid, int, text, text, text, uuid, boolean, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_manual_action(uuid, int, text, text, text, uuid, boolean, text) TO app_service;
