-- Recurring tasks (docs/CONTACTS.md "Recurring tasks", GHL's recurring tasks): when a repeating task is marked done,
-- the next one is added on the same contact, due one step after the old due time (in the account's time zone, so
-- "every week at 10 am" stays at 10 am), skipping steps already past. next_task_id remembers it, so reopening the
-- task and finishing it again doesn't add a second one. created_by stays empty, like tasks added by automations, so
-- the "Task added" trigger doesn't fire for every repeat; the assignee is kept while they're still on the team.
CREATE FUNCTION app.contact_task_repeat() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_tz text; v_step interval; v_local timestamp; v_next timestamptz; n int := 1; v_id uuid;
BEGIN
  IF NEW.status <> 'done' OR OLD.status = 'done' OR NEW.repeat_every IS NULL OR NEW.repeat_unit IS NULL
     OR NEW.due_at IS NULL OR NEW.next_task_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  SELECT timezone INTO v_tz FROM public.sub_accounts WHERE id = NEW.sub_account_id;
  v_tz := coalesce(v_tz, 'Asia/Kolkata');
  v_step := CASE NEW.repeat_unit
    WHEN 'days' THEN make_interval(days => NEW.repeat_every)
    WHEN 'weeks' THEN make_interval(weeks => NEW.repeat_every)
    WHEN 'months' THEN make_interval(months => NEW.repeat_every)
    ELSE make_interval(years => NEW.repeat_every) END;
  v_local := NEW.due_at AT TIME ZONE v_tz;
  -- Whole steps from the old due time, so a task finished late skips the missed dates but keeps its day and time.
  LOOP
    v_next := (v_local + v_step * n) AT TIME ZONE v_tz;
    EXIT WHEN v_next > now() OR n >= 1000;
    n := n + 1;
  END LOOP;
  INSERT INTO public.contact_tasks (agency_id, sub_account_id, contact_id, title, body, due_at, assigned_user_id, repeat_every, repeat_unit)
  VALUES (NEW.agency_id, NEW.sub_account_id, NEW.contact_id, NEW.title, NEW.body, v_next,
    CASE WHEN NEW.assigned_user_id IS NOT NULL AND app.is_account_person(NEW.agency_id, NEW.sub_account_id, NEW.assigned_user_id) THEN NEW.assigned_user_id END,
    NEW.repeat_every, NEW.repeat_unit)
  RETURNING id INTO v_id;
  NEW.next_task_id := v_id;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contact_task_repeat() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER contact_task_repeat BEFORE UPDATE OF status ON public.contact_tasks FOR EACH ROW EXECUTE FUNCTION app.contact_task_repeat();
