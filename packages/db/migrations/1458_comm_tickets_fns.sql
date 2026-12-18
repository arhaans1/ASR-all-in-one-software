-- Communication Hub Phase B (docs/COMM-HUB.md "Tickets"): a client chat message turned into a ticket by the agency's
-- team. Reads go through RLS (the team sees every ticket of a chat; the client only those posted on the message);
-- writes go through the SECURITY DEFINER functions below, which check the caller first. The ticket's status follows its
-- card on the assignee's My board (or its project task), so it changes wherever the team works on it.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.comm_tickets FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.comm_tickets FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.comm_tickets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_tickets_select ON public.comm_tickets FOR SELECT TO authenticated
  USING (app.comm_can_read_conversation(conversation_id) AND (show_to_client OR app.comm_is_operator(conversation_id)));
--> statement-breakpoint
REVOKE ALL ON public.comm_tickets FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.comm_tickets FROM authenticated;
--> statement-breakpoint

-- A ticket's change pings its chat (ids only), so the card under the message updates live.
CREATE FUNCTION app.comm_on_ticket() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.comm_ping(NEW.conversation_id, (SELECT m.topic_id FROM public.comm_messages m WHERE m.id = NEW.message_id));
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_ticket_changed AFTER INSERT OR UPDATE ON public.comm_tickets FOR EACH ROW EXECUTE FUNCTION app.comm_on_ticket();
--> statement-breakpoint

-- The card moved on someone's My board (To do / Doing / Done): its ticket follows.
CREATE FUNCTION app.comm_ticket_sync_card() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_status text := CASE NEW.status WHEN 'doing' THEN 'in_progress' WHEN 'done' THEN 'done' ELSE 'open' END;
BEGIN
  UPDATE public.comm_tickets SET status = v_status, closed_at = CASE WHEN v_status = 'done' THEN coalesce(closed_at, now()) END
  WHERE (team_task_id = NEW.id OR (NEW.project_task_id IS NOT NULL AND project_task_id = NEW.project_task_id))
    AND status IS DISTINCT FROM v_status;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_ticket_card AFTER UPDATE OF status ON public.team_tasks FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION app.comm_ticket_sync_card();
--> statement-breakpoint

-- Its project task ticked or unticked (on the project board): the ticket is done, or open again.
CREATE FUNCTION app.comm_ticket_sync_task() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.done THEN
    UPDATE public.comm_tickets SET status = 'done', closed_at = coalesce(closed_at, now()) WHERE project_task_id = NEW.id AND status <> 'done';
  ELSE
    UPDATE public.comm_tickets SET status = 'open', closed_at = NULL WHERE project_task_id = NEW.id AND status = 'done';
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_ticket_task AFTER UPDATE OF done ON public.project_tasks FOR EACH ROW
  WHEN (OLD.done IS DISTINCT FROM NEW.done) EXECUTE FUNCTION app.comm_ticket_sync_task();
--> statement-breakpoint

-- The card's notes: where the ticket came from, and (when asked) the message, its thread and its files.
CREATE FUNCTION app.comm_ticket_notes(p_ticket uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  k record;
  m record;
  v text;
  r record;
BEGIN
  SELECT t.*, s.name AS client_name INTO k FROM public.comm_tickets t JOIN public.sub_accounts s ON s.id = t.sub_account_id WHERE t.id = p_ticket;
  IF NOT FOUND THEN RETURN ''; END IF;
  SELECT x.id, x.topic_id, x.parent_id, x.body, x.author_user_id, tp.name AS topic_name INTO m
  FROM public.comm_messages x JOIN public.comm_topics tp ON tp.id = x.topic_id WHERE x.id = k.message_id;
  v := 'Ticket #TK-' || k.number || ' from ' || k.client_name || '''s chat' || CASE WHEN m.topic_name IS NOT NULL THEN ' (#' || m.topic_name || ')' ELSE '' END || '.'
    || E'\nView chat message: /agency/' || k.agency_id || '/chat?c=' || k.sub_account_id
    || CASE WHEN m.id IS NOT NULL THEN '&topic=' || m.topic_id || CASE WHEN m.parent_id IS NOT NULL THEN '&thread=' || m.parent_id ELSE '' END || '&m=' || m.id ELSE '' END;
  IF k.include_context AND m.id IS NOT NULL THEN
    v := v || E'\n\n' || app.comm_person_name(m.author_user_id) || ': ' || m.body;
    FOR r IN SELECT x.body, x.author_user_id FROM public.comm_messages x
      WHERE x.parent_id = coalesce(m.parent_id, m.id) AND x.id <> m.id AND x.kind = 'user' AND x.deleted_at IS NULL ORDER BY x.created_at LIMIT 50 LOOP
      v := v || E'\n  ↳ ' || app.comm_person_name(r.author_user_id) || ': ' || r.body;
    END LOOP;
    FOR r IN SELECT a.file_name FROM public.comm_attachments a WHERE a.message_id = m.id AND a.removed_at IS NULL ORDER BY a.created_at LOOP
      v := v || E'\n📎 ' || r.file_name || ' (in the client''s Library, Chat Uploads / # ' || m.topic_name || ')';
    END LOOP;
  END IF;
  RETURN left(v, 5000);
END; $$;
--> statement-breakpoint

-- Turns a client chat message into a ticket (the agency's team only). With a project, the caller first added the team
-- task as themselves (RLS: the Projects module, team side) and passes it here; it is renamed "#TK-<n> <title>" and its
-- assignee's card gets the notes. Without one, a card goes straight on the assignee's My board (anyone in the agency may
-- put a card on a colleague's board). Returns the ticket's id.
CREATE FUNCTION app.comm_create_ticket(p_message uuid, p_title text, p_priority text, p_project_task uuid, p_assignee uuid,
  p_show_to_client boolean, p_include_context boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  m record;
  pt record;
  v_title text := app.comm_clean_name(p_title, 200);
  v_number int;
  v_id uuid;
  v_card uuid;
  v_project uuid;
  v_task uuid;
BEGIN
  SELECT x.id, x.conversation_id, x.kind, x.deleted_at, c.kind AS ckind, c.agency_id, c.sub_account_id INTO m
  FROM public.comm_messages x JOIN public.comm_conversations c ON c.id = x.conversation_id WHERE x.id = p_message;
  IF NOT FOUND OR v_uid IS NULL OR NOT app.comm_can_post(m.conversation_id) OR NOT app.comm_is_operator(m.conversation_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF m.ckind <> 'client' THEN RAISE EXCEPTION 'tickets are for client chats' USING ERRCODE = '22023'; END IF;
  IF m.kind <> 'user' OR m.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'that message can''t become a ticket' USING ERRCODE = '22023'; END IF;
  IF v_title IS NULL OR v_title = '' THEN RAISE EXCEPTION 'give the ticket a title' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_priority, '') NOT IN ('low', 'medium', 'high', 'urgent') THEN RAISE EXCEPTION 'pick a priority' USING ERRCODE = '22023'; END IF;
  IF p_assignee IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.agency_members a WHERE a.agency_id = m.agency_id AND a.user_id = p_assignee) THEN
    RAISE EXCEPTION 'pick someone on the agency team' USING ERRCODE = '22023';
  END IF;
  IF p_project_task IS NOT NULL THEN
    SELECT t.id, t.project_id, t.sub_account_id, t.assignee_id, t.owner INTO pt FROM public.project_tasks t WHERE t.id = p_project_task;
    IF NOT FOUND OR pt.sub_account_id <> m.sub_account_id OR pt.owner <> 'team'
      OR NOT (app.has_module(pt.sub_account_id, 'projects') AND app.project_team_side(pt.sub_account_id)) THEN
      RAISE EXCEPTION 'that project task isn''t this client''s' USING ERRCODE = '42501';
    END IF;
    IF pt.assignee_id IS DISTINCT FROM p_assignee THEN RAISE EXCEPTION 'the task''s assignee doesn''t match' USING ERRCODE = '22023'; END IF;
    IF EXISTS (SELECT 1 FROM public.comm_tickets k WHERE k.project_task_id = pt.id) THEN RAISE EXCEPTION 'that task already has a ticket' USING ERRCODE = '22023'; END IF;
    v_project := pt.project_id;
    v_task := pt.id;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('comm_ticket:' || m.agency_id::text, 0));
  SELECT coalesce(max(k.number), 1000) + 1 INTO v_number FROM public.comm_tickets k WHERE k.agency_id = m.agency_id;

  INSERT INTO public.comm_tickets (agency_id, sub_account_id, conversation_id, message_id, number, title, priority, project_id, project_task_id,
    assignee_id, show_to_client, include_context, created_by)
  VALUES (m.agency_id, m.sub_account_id, m.conversation_id, m.id, v_number, v_title, p_priority, v_project, v_task,
    p_assignee, coalesce(p_show_to_client, false), coalesce(p_include_context, false), v_uid)
  RETURNING id INTO v_id;

  IF v_task IS NOT NULL THEN
    UPDATE public.project_tasks SET name = left('#TK-' || v_number || ' ' || v_title, 300) WHERE id = v_task;
    UPDATE public.team_tasks SET notes = app.comm_ticket_notes(v_id) WHERE project_task_id = v_task;
  ELSIF p_assignee IS NOT NULL THEN
    INSERT INTO public.team_tasks (agency_id, sub_account_id, board_user_id, title, notes, status, position, created_by)
    VALUES (m.agency_id, m.sub_account_id, p_assignee, left('#TK-' || v_number || ' ' || v_title, 300), app.comm_ticket_notes(v_id), 'todo',
      -floor(extract(epoch FROM now()))::int, v_uid)
    RETURNING id INTO v_card;
    UPDATE public.comm_tickets SET team_task_id = v_card WHERE id = v_id;
  END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- The team changes a ticket's status from the chat or the client's Projects & Tasks tab. Its card (or project task)
-- moves too: a project task is ticked only by its assignee or someone who could tick it on the project board.
CREATE FUNCTION app.comm_set_ticket_status(p_ticket uuid, p_status text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  k record;
  v_card text := CASE p_status WHEN 'in_progress' THEN 'doing' WHEN 'done' THEN 'done' ELSE 'todo' END;
BEGIN
  SELECT * INTO k FROM public.comm_tickets WHERE id = p_ticket;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT app.comm_can_read_conversation(k.conversation_id) OR NOT app.comm_is_operator(k.conversation_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p_status, '') NOT IN ('open', 'in_progress', 'done') THEN RAISE EXCEPTION 'pick a status' USING ERRCODE = '22023'; END IF;
  IF k.project_task_id IS NOT NULL THEN
    IF NOT (EXISTS (SELECT 1 FROM public.project_tasks t WHERE t.id = k.project_task_id AND t.assignee_id = auth.uid())
      OR (app.has_module(k.sub_account_id, 'projects') AND app.project_team_side(k.sub_account_id))) THEN
      RAISE EXCEPTION 'not allowed to change this project task' USING ERRCODE = '42501';
    END IF;
    UPDATE public.project_tasks SET done = (p_status = 'done') WHERE id = k.project_task_id AND done IS DISTINCT FROM (p_status = 'done');
    UPDATE public.team_tasks SET status = v_card, completed_at = CASE WHEN v_card = 'done' THEN coalesce(completed_at, now()) END
    WHERE project_task_id = k.project_task_id AND status IS DISTINCT FROM v_card;
  ELSIF k.team_task_id IS NOT NULL THEN
    UPDATE public.team_tasks SET status = v_card, completed_at = CASE WHEN v_card = 'done' THEN coalesce(completed_at, now()) END
    WHERE id = k.team_task_id AND status IS DISTINCT FROM v_card;
  END IF;
  UPDATE public.comm_tickets SET status = p_status, closed_at = CASE WHEN p_status = 'done' THEN coalesce(closed_at, now()) END
  WHERE id = p_ticket AND status IS DISTINCT FROM p_status;
END; $$;
--> statement-breakpoint

-- ── Grants ───────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION app.comm_on_ticket(), app.comm_ticket_sync_card(), app.comm_ticket_sync_task(), app.comm_ticket_notes(uuid),
  app.comm_create_ticket(uuid, text, text, uuid, uuid, boolean, boolean), app.comm_set_ticket_status(uuid, text)
FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_create_ticket(uuid, text, text, uuid, uuid, boolean, boolean), app.comm_set_ticket_status(uuid, text) TO authenticated;
