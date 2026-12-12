-- Support desks (docs/SUPPORT.md "Who answers what"). A client account's people write to their own agency, not to ASR:
-- those threads are on the agency's desk (desk 'agency'), answered by the agency's team in the app and from the
-- agency's support email. Agency people (and the agency team writing about a client account) still write to ASR
-- (desk 'asr'). ASR's support staff never read agency-desk threads: they're between the agency and its client.
-- The help chat: agencies use ASR's assistant (ASR's key, set in the super admin panel); client accounts get a chat
-- only when their agency turns it on, and it runs on the agency's own AI key.

-- ── Who is who ───────────────────────────────────────────────────────────────────────────────────────────────────
-- The agency's team answers its desk: anyone with an active agency-level membership.
CREATE FUNCTION app.support_agency_desk(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.user_id = (SELECT auth.uid()) AND m.status = 'active' AND m.agency_id = p_agency_id AND m.sub_account_id IS NULL);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_agency_desk(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_agency_desk(uuid) TO authenticated;
--> statement-breakpoint
-- Where the signed-in person's new thread goes: a client account's own people → their agency; everyone else → ASR.
CREATE FUNCTION app.support_desk_for(p_agency_id uuid, p_sub_account_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p_sub_account_id IS NOT NULL AND NOT app.support_agency_desk(p_agency_id) THEN 'agency' ELSE 'asr' END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_desk_for(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_desk_for(uuid, uuid) TO authenticated;
--> statement-breakpoint
-- Who may raise a ticket: anyone on the agency team (for the agency or any of its client accounts, to ASR), and a client
-- account's own people (to their agency) unless the agency turned client tickets off.
CREATE OR REPLACE FUNCTION app.support_can_open(p_agency_id uuid, p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p_sub_account_id IS NULL THEN app.support_agency_desk(p_agency_id)
    ELSE EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.agency_id = p_agency_id)
      AND EXISTS (
        SELECT 1 FROM public.memberships m
        WHERE m.user_id = (SELECT auth.uid()) AND m.status = 'active' AND m.agency_id = p_agency_id
          AND (m.sub_account_id IS NULL OR (m.sub_account_id = p_sub_account_id
            AND coalesce((SELECT ss.client_support FROM public.agency_support_settings ss WHERE ss.agency_id = p_agency_id), 'agency') <> 'off')))
  END;
$$;
--> statement-breakpoint
-- Who gets the help chat: agency people (ASR's assistant), and a client account's people when their agency turned the
-- client chat on and didn't leave their account out (the agency's assistant, on the agency's AI key).
CREATE FUNCTION app.support_can_chat(p_agency_id uuid, p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.support_can_open(p_agency_id, p_sub_account_id)
    AND (app.support_desk_for(p_agency_id, p_sub_account_id) = 'asr'
      OR (coalesce((SELECT ss.client_chat FROM public.agency_support_settings ss WHERE ss.agency_id = p_agency_id), false)
        AND NOT EXISTS (SELECT 1 FROM public.support_client_chat_off o WHERE o.sub_account_id = p_sub_account_id)));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_can_chat(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_can_chat(uuid, uuid) TO authenticated;
--> statement-breakpoint

-- ── Row-level security ───────────────────────────────────────────────────────────────────────────────────────────
-- ASR's staff read ASR's desk; the agency's team reads its own desk; the customer side as before.
DROP POLICY support_threads_select ON public.support_threads;
--> statement-breakpoint
CREATE POLICY support_threads_select ON public.support_threads FOR SELECT TO authenticated
  USING ((CASE WHEN desk = 'agency' THEN app.support_agency_desk(agency_id) ELSE app.is_support_staff() END)
    OR app.support_customer_sees(agency_id, sub_account_id, requester_id));
--> statement-breakpoint
-- Notes (internal) are for whoever answers the desk.
DROP POLICY support_messages_select ON public.support_messages;
--> statement-breakpoint
CREATE POLICY support_messages_select ON public.support_messages FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.support_threads t WHERE t.id = thread_id
      AND ((CASE WHEN t.desk = 'agency' THEN app.support_agency_desk(t.agency_id) ELSE app.is_support_staff() END)
        OR (NOT internal AND app.support_customer_sees(t.agency_id, t.sub_account_id, t.requester_id)))));
--> statement-breakpoint

-- ── Customers ────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app.support_open_ticket(p_agency_id uuid, p_sub_account_id uuid, p_subject text, p_body text, p_priority text DEFAULT 'normal', p_channel text DEFAULT 'app')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
  v_subject text := btrim(coalesce(p_subject, ''));
  v_body text := btrim(coalesce(p_body, ''));
  v_desk text;
BEGIN
  IF NOT app.support_can_open(p_agency_id, p_sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF v_subject = '' OR length(v_subject) > 200 THEN RAISE EXCEPTION 'Give the ticket a subject (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF v_body = '' OR length(v_body) > 20000 THEN RAISE EXCEPTION 'Describe the problem (up to 20,000 characters).' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_priority, 'normal') NOT IN ('normal', 'high') OR coalesce(p_channel, 'app') NOT IN ('app', 'mcp') THEN
    RAISE EXCEPTION 'bad ticket options' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.support_threads t WHERE t.requester_id = auth.uid() AND t.created_at > now() - interval '1 hour') >= 10 THEN
    RAISE EXCEPTION 'You''ve raised a lot of tickets in the last hour. Add to an open one, or try again later.' USING ERRCODE = '22023';
  END IF;
  v_desk := app.support_desk_for(p_agency_id, p_sub_account_id);
  INSERT INTO public.support_threads (agency_id, sub_account_id, requester_id, kind, status, priority, subject, channel, last_customer_at, customer_read_at, desk)
  VALUES (p_agency_id, p_sub_account_id, auth.uid(), 'ticket', 'open', coalesce(p_priority, 'normal'), v_subject, coalesce(p_channel, 'app'), now(), now(), v_desk)
  RETURNING id INTO v_id;
  -- emailed_at stays empty: the person gets a copy by email that they can reply to. On the agency's desk,
  -- agency_emailed_at stays empty too: the agency's support email is told.
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, agency_emailed_at)
  VALUES (v_id, 'customer', auth.uid(), v_body, CASE WHEN p_channel = 'mcp' THEN 'mcp' ELSE 'app' END, CASE WHEN v_desk = 'asr' THEN now() END);
  IF v_desk = 'asr' THEN PERFORM app.support_notify(v_id, 'new_ticket', NULL); END IF;
  RETURN v_id;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.support_customer_reply(p_thread_id uuid, p_body text, p_via text DEFAULT 'app') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t public.support_threads;
  v_id uuid;
  v_body text := btrim(coalesce(p_body, ''));
BEGIN
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id FOR UPDATE;
  IF NOT FOUND OR NOT app.support_customer_sees(t.agency_id, t.sub_account_id, t.requester_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF v_body = '' OR length(v_body) > 20000 THEN RAISE EXCEPTION 'Write a reply (up to 20,000 characters).' USING ERRCODE = '22023'; END IF;
  -- The agency is told about replies on its desk, except while only the assistant has a chat.
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, emailed_at, agency_emailed_at)
  VALUES (t.id, 'customer', auth.uid(), v_body, CASE WHEN p_via IN ('mcp', 'chat') THEN p_via ELSE 'app' END, now(),
          CASE WHEN t.desk = 'asr' OR t.status = 'bot' THEN now() END)
  RETURNING id INTO v_id;
  UPDATE public.support_threads
  SET status = CASE WHEN status = 'bot' THEN 'bot' ELSE 'open' END, solved_at = NULL, last_customer_at = now(), customer_read_at = now()
  WHERE id = t.id;
  IF t.status <> 'bot' AND t.desk = 'asr' THEN PERFORM app.support_notify(t.id, 'customer_reply', t.assigned_to); END IF;
  RETURN v_id;
END $$;
--> statement-breakpoint

-- ── ASR staff: their own desk only ───────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app.support_staff_reply(p_thread_id uuid, p_body text, p_internal boolean DEFAULT false, p_status text DEFAULT NULL, p_via text DEFAULT 'app')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t public.support_threads;
  v_id uuid;
  v_body text := btrim(coalesce(p_body, ''));
  v_status text;
BEGIN
  IF NOT app.is_support_staff() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id AND desk = 'asr' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF v_body = '' OR length(v_body) > 20000 THEN RAISE EXCEPTION 'Write a reply (up to 20,000 characters).' USING ERRCODE = '22023'; END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('open', 'pending', 'solved') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, internal, via, emailed_at, agency_emailed_at)
  VALUES (t.id, 'staff', auth.uid(), v_body, coalesce(p_internal, false), CASE WHEN p_via IN ('mcp', 'email') THEN p_via ELSE 'app' END,
          CASE WHEN coalesce(p_internal, false) THEN now() END, now())
  RETURNING id INTO v_id;
  v_status := CASE WHEN coalesce(p_internal, false) THEN coalesce(p_status, t.status) ELSE coalesce(p_status, 'pending') END;
  UPDATE public.support_threads
  SET status = v_status,
      solved_at = CASE WHEN v_status = 'solved' THEN coalesce(solved_at, now()) END,
      last_staff_at = CASE WHEN coalesce(p_internal, false) THEN last_staff_at ELSE now() END,
      staff_read_at = now(),
      assigned_to = CASE WHEN coalesce(p_internal, false) THEN assigned_to ELSE coalesce(assigned_to, auth.uid()) END
  WHERE id = t.id;
  UPDATE public.support_notifications SET read_at = now() WHERE thread_id = t.id AND staff_id = auth.uid() AND read_at IS NULL;
  RETURN v_id;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.support_update_thread(p_thread_id uuid, p_status text DEFAULT NULL, p_priority text DEFAULT NULL, p_assign boolean DEFAULT false, p_assigned_to uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.support_threads;
BEGIN
  IF NOT app.is_support_staff() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id AND desk = 'asr' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('open', 'pending', 'solved') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  IF p_priority IS NOT NULL AND p_priority NOT IN ('normal', 'high') THEN RAISE EXCEPTION 'bad priority' USING ERRCODE = '22023'; END IF;
  IF p_assign AND p_assigned_to IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.platform_admins a WHERE a.user_id = p_assigned_to AND a.role IN ('owner', 'admin', 'support')
  ) THEN RAISE EXCEPTION 'Pick someone from the support team.' USING ERRCODE = '22023'; END IF;
  UPDATE public.support_threads
  SET status = coalesce(p_status, status),
      solved_at = CASE WHEN coalesce(p_status, status) = 'solved' THEN coalesce(solved_at, now()) END,
      priority = coalesce(p_priority, priority),
      assigned_to = CASE WHEN p_assign THEN p_assigned_to ELSE assigned_to END
  WHERE id = t.id;
  IF p_assign AND p_assigned_to IS NOT NULL AND p_assigned_to IS DISTINCT FROM t.assigned_to THEN
    PERFORM app.support_notify(t.id, 'assigned', p_assigned_to);
  END IF;
END $$;
--> statement-breakpoint

-- ── The agency's desk ────────────────────────────────────────────────────────────────────────────────────────────
-- A reply from the agency's team goes to the client by email (emailed_at empty) and leaves the thread waiting on them
-- unless another status is given; the first reply takes an unassigned thread. Notes are for the agency's team only.
CREATE FUNCTION app.support_agency_reply(p_thread_id uuid, p_body text, p_internal boolean DEFAULT false, p_status text DEFAULT NULL, p_via text DEFAULT 'app')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t public.support_threads;
  v_id uuid;
  v_body text := btrim(coalesce(p_body, ''));
  v_status text;
BEGIN
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id AND desk = 'agency' FOR UPDATE;
  IF NOT FOUND OR NOT app.support_agency_desk(t.agency_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF v_body = '' OR length(v_body) > 20000 THEN RAISE EXCEPTION 'Write a reply (up to 20,000 characters).' USING ERRCODE = '22023'; END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('open', 'pending', 'solved') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, internal, via, emailed_at, agency_emailed_at)
  VALUES (t.id, 'staff', auth.uid(), v_body, coalesce(p_internal, false), CASE WHEN p_via IN ('mcp', 'email') THEN p_via ELSE 'app' END,
          CASE WHEN coalesce(p_internal, false) THEN now() END, now())
  RETURNING id INTO v_id;
  v_status := CASE WHEN coalesce(p_internal, false) THEN coalesce(p_status, CASE WHEN t.status = 'bot' THEN 'open' ELSE t.status END) ELSE coalesce(p_status, 'pending') END;
  UPDATE public.support_threads
  SET status = v_status,
      solved_at = CASE WHEN v_status = 'solved' THEN coalesce(solved_at, now()) END,
      last_staff_at = CASE WHEN coalesce(p_internal, false) THEN last_staff_at ELSE now() END,
      staff_read_at = now(),
      assigned_to = CASE WHEN coalesce(p_internal, false) THEN assigned_to ELSE coalesce(assigned_to, auth.uid()) END
  WHERE id = t.id;
  RETURN v_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_agency_reply(uuid, text, boolean, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_agency_reply(uuid, text, boolean, text, text) TO authenticated;
--> statement-breakpoint
-- Status, priority and who on the agency's team has it (p_assign true: p_assigned_to, or nobody when it's null).
CREATE FUNCTION app.support_agency_update(p_thread_id uuid, p_status text DEFAULT NULL, p_priority text DEFAULT NULL, p_assign boolean DEFAULT false, p_assigned_to uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.support_threads;
BEGIN
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id AND desk = 'agency' FOR UPDATE;
  IF NOT FOUND OR NOT app.support_agency_desk(t.agency_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('open', 'pending', 'solved') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  IF p_priority IS NOT NULL AND p_priority NOT IN ('normal', 'high') THEN RAISE EXCEPTION 'bad priority' USING ERRCODE = '22023'; END IF;
  IF p_assign AND p_assigned_to IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.memberships m WHERE m.user_id = p_assigned_to AND m.status = 'active' AND m.agency_id = t.agency_id AND m.sub_account_id IS NULL
  ) THEN RAISE EXCEPTION 'Pick someone from your agency team.' USING ERRCODE = '22023'; END IF;
  UPDATE public.support_threads
  SET status = coalesce(p_status, status),
      solved_at = CASE WHEN coalesce(p_status, status) = 'solved' THEN coalesce(solved_at, now()) END,
      priority = coalesce(p_priority, priority),
      assigned_to = CASE WHEN p_assign THEN p_assigned_to ELSE assigned_to END
  WHERE id = t.id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_agency_update(uuid, text, text, boolean, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_agency_update(uuid, text, text, boolean, uuid) TO authenticated;
--> statement-breakpoint

-- ── Both sides ───────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app.support_mark_read(p_thread_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.support_threads;
BEGIN
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF t.desk = 'asr' AND app.is_support_staff() THEN
    UPDATE public.support_threads SET staff_read_at = now() WHERE id = t.id;
    UPDATE public.support_notifications SET read_at = now() WHERE thread_id = t.id AND staff_id = auth.uid() AND read_at IS NULL;
  ELSIF t.desk = 'agency' AND app.support_agency_desk(t.agency_id) THEN
    UPDATE public.support_threads SET staff_read_at = now() WHERE id = t.id;
  ELSIF app.support_customer_sees(t.agency_id, t.sub_account_id, t.requester_id) THEN
    UPDATE public.support_threads SET customer_read_at = now() WHERE id = t.id;
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.support_thread_people(p_thread_ids uuid[])
RETURNS TABLE (thread_id uuid, requester_name text, requester_email text, agency_name text, sub_account_name text, assigned_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.id, coalesce(nullif(btrim(r.full_name), ''), r.email), r.email, a.name, s.name, coalesce(nullif(btrim(st.full_name), ''), st.email)
  FROM public.support_threads t
  JOIN public.agencies a ON a.id = t.agency_id
  LEFT JOIN public.sub_accounts s ON s.id = t.sub_account_id
  LEFT JOIN public.profiles r ON r.id = t.requester_id
  LEFT JOIN public.profiles st ON st.id = t.assigned_to
  WHERE t.id = ANY (p_thread_ids)
    AND ((CASE WHEN t.desk = 'agency' THEN app.support_agency_desk(t.agency_id) ELSE app.is_support_staff() END)
      OR app.support_customer_sees(t.agency_id, t.sub_account_id, t.requester_id));
$$;
--> statement-breakpoint
-- The agency's team (agency-level people), for assigning its desk's threads.
CREATE FUNCTION app.support_agency_team(p_agency_id uuid) RETURNS TABLE (user_id uuid, name text, email text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.support_agency_desk(p_agency_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
    SELECT p.id, coalesce(nullif(btrim(p.full_name), ''), p.email), p.email
    FROM public.memberships m JOIN public.profiles p ON p.id = m.user_id
    WHERE m.agency_id = p_agency_id AND m.sub_account_id IS NULL AND m.status = 'active'
    ORDER BY 2;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_agency_team(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_agency_team(uuid) TO authenticated;
--> statement-breakpoint

-- ── Chat ─────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app.support_chat_start(p_agency_id uuid, p_sub_account_id uuid, p_body text, p_via text DEFAULT 'chat') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
  v_body text := btrim(coalesce(p_body, ''));
  v_subject text;
BEGIN
  IF NOT app.support_can_chat(p_agency_id, p_sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF v_body = '' OR length(v_body) > 4000 THEN RAISE EXCEPTION 'Ask a question (up to 4,000 characters).' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_via, 'chat') NOT IN ('chat', 'mcp') THEN RAISE EXCEPTION 'bad chat options' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.support_threads t WHERE t.requester_id = auth.uid() AND t.kind = 'chat' AND t.created_at > now() - interval '1 hour') >= 20 THEN
    RAISE EXCEPTION 'You''ve started a lot of chats in the last hour. Carry on in an open one, or try again later.' USING ERRCODE = '22023';
  END IF;
  v_subject := left(btrim(regexp_replace(v_body, '\s+', ' ', 'g')), 120);
  INSERT INTO public.support_threads (agency_id, sub_account_id, requester_id, kind, status, priority, subject, channel, last_customer_at, customer_read_at, desk)
  VALUES (p_agency_id, p_sub_account_id, auth.uid(), 'chat', 'bot', 'normal', v_subject, CASE WHEN p_via = 'mcp' THEN 'mcp' ELSE 'chat' END, now(), now(),
          app.support_desk_for(p_agency_id, p_sub_account_id))
  RETURNING id INTO v_id;
  -- Nobody is emailed while only the assistant answers.
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, emailed_at, agency_emailed_at)
  VALUES (v_id, 'customer', auth.uid(), v_body, coalesce(p_via, 'chat'), now(), now());
  RETURN v_id;
END $$;
--> statement-breakpoint
-- "Talk to a person" / "Raise a ticket": ASR's desk tells ASR's staff; the agency's desk emails the agency.
CREATE OR REPLACE FUNCTION app.support_chat_handoff(p_thread_id uuid, p_ticket boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t public.support_threads;
  v_team text;
BEGIN
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id FOR UPDATE;
  IF NOT FOUND OR NOT app.support_customer_sees(t.agency_id, t.sub_account_id, t.requester_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF t.kind <> 'chat' OR (t.status <> 'bot' AND NOT coalesce(p_ticket, false)) THEN RETURN; END IF;
  v_team := CASE WHEN t.desk = 'agency' THEN (SELECT a.name FROM public.agencies a WHERE a.id = t.agency_id) || '''s support team' ELSE 'the support team' END;
  UPDATE public.support_threads
  SET kind = CASE WHEN coalesce(p_ticket, false) THEN 'ticket' ELSE kind END,
      status = CASE WHEN status IN ('bot', 'solved') THEN 'open' ELSE status END,
      solved_at = NULL, last_customer_at = now(), customer_read_at = now()
  WHERE id = t.id;
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, emailed_at, agency_emailed_at)
  VALUES (t.id, 'system', auth.uid(),
          CASE WHEN coalesce(p_ticket, false)
               THEN 'Turned into a ticket. ' || initcap(left(v_team, 1)) || substr(v_team, 2) || ' will answer here and by email.'
               ELSE 'Passed to ' || v_team || '. They''ll answer here, and by email if you''ve left.' END,
          'chat', now(), now());
  IF coalesce(p_ticket, false) THEN
    UPDATE public.support_messages SET emailed_at = NULL
    WHERE id = (SELECT m.id FROM public.support_messages m WHERE m.thread_id = t.id AND m.author_kind = 'customer' ORDER BY m.created_at LIMIT 1);
  END IF;
  IF t.status = 'bot' THEN
    IF t.desk = 'asr' THEN
      PERFORM app.support_notify(t.id, CASE WHEN coalesce(p_ticket, false) THEN 'new_ticket' ELSE 'handoff' END, NULL);
    ELSE
      -- The agency's email gets the chat's first question with a link to the whole conversation.
      UPDATE public.support_messages SET agency_emailed_at = NULL
      WHERE id = (SELECT m.id FROM public.support_messages m WHERE m.thread_id = t.id AND m.author_kind = 'customer' ORDER BY m.created_at LIMIT 1);
    END IF;
  END IF;
END $$;
--> statement-breakpoint
-- The key the assistant answers a chat with (the server decrypts it): ASR's (super admin → Support → Help chat AI) on
-- ASR's desk, the agency's own AI key on its desk (its routing for writing picks the provider when it has that key).
-- One row per existing thread, with its desk; the key columns are null when there's no key (the server then falls back
-- to its environment's key on ASR's desk only).
CREATE FUNCTION app.support_chat_ai_key(p_thread_id uuid) RETURNS TABLE (desk text, provider text, model text, encrypted_key text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.support_threads;
BEGIN
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF t.desk = 'asr' THEN
    RETURN QUERY SELECT 'asr'::text, p.provider, p.model, p.encrypted_key
      FROM (SELECT 1) one LEFT JOIN public.platform_support_ai p ON p.one_row;
  ELSE
    RETURN QUERY SELECT 'agency'::text, s.provider, s.model, s.encrypted_key
      FROM (SELECT 1) one
      LEFT JOIN LATERAL (
        SELECT k.provider, coalesce(r.model, k.model) AS model, k.encrypted_key
        FROM public.agency_ai_keys k
        JOIN public.agency_support_settings ss ON ss.agency_id = k.agency_id AND ss.client_chat
        LEFT JOIN public.agency_ai_routing r ON r.agency_id = k.agency_id AND r.job_type = 'copy' AND r.provider = k.provider
        WHERE k.agency_id = t.agency_id AND k.provider IN ('anthropic', 'openai', 'openrouter', 'xai')
          AND NOT EXISTS (SELECT 1 FROM public.support_client_chat_off o WHERE o.sub_account_id = t.sub_account_id)
        ORDER BY (r.model IS NULL), array_position(ARRAY['anthropic', 'openai', 'openrouter', 'xai'], k.provider)
        LIMIT 1
      ) s ON true;
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_chat_ai_key(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_chat_ai_key(uuid) TO app_service;
--> statement-breakpoint

-- ── ASR's help chat key (super admin) ────────────────────────────────────────────────────────────────────────────
-- Never readable through the API roles: only the server reads the key (app.support_chat_ai_key), already encrypted.
-- Client accounts left out of the client chat: the agency's team reads the list; white-label managers change it.
ALTER TABLE public.support_client_chat_off ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.support_client_chat_off FROM anon;
--> statement-breakpoint
CREATE POLICY support_client_chat_off_select ON public.support_client_chat_off FOR SELECT TO authenticated
  USING (app.support_agency_desk(agency_id));
--> statement-breakpoint
CREATE POLICY support_client_chat_off_insert ON public.support_client_chat_off FOR INSERT TO authenticated
  WITH CHECK (app.can_agency(agency_id, 'white_label.manage') AND created_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY support_client_chat_off_delete ON public.support_client_chat_off FOR DELETE TO authenticated
  USING (app.can_agency(agency_id, 'white_label.manage'));
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.support_client_chat_off FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.platform_support_ai ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.platform_support_ai FROM anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.platform_support_ai FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.platform_support_ai FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE FUNCTION app.platform_set_support_ai(p_provider text, p_model text, p_encrypted text, p_hint text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = (SELECT auth.uid()) AND a.role IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_provider NOT IN ('anthropic', 'openai', 'xai', 'openrouter') OR length(btrim(coalesce(p_model, ''))) NOT BETWEEN 2 AND 100
     OR length(coalesce(p_encrypted, '')) < 10 OR length(coalesce(p_hint, '')) > 8 THEN
    RAISE EXCEPTION 'invalid' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.platform_support_ai (provider, model, encrypted_key, key_hint, updated_by)
  VALUES (p_provider, btrim(p_model), p_encrypted, coalesce(p_hint, ''), auth.uid())
  ON CONFLICT (one_row) DO UPDATE SET provider = excluded.provider, model = excluded.model, encrypted_key = excluded.encrypted_key,
    key_hint = excluded.key_hint, updated_by = excluded.updated_by;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_set_support_ai(text, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_set_support_ai(text, text, text, text) TO authenticated;
--> statement-breakpoint
-- Change only the model (keeps the key).
CREATE FUNCTION app.platform_set_support_ai_model(p_model text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = (SELECT auth.uid()) AND a.role IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF length(btrim(coalesce(p_model, ''))) NOT BETWEEN 2 AND 100 THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  UPDATE public.platform_support_ai SET model = btrim(p_model), updated_by = auth.uid() WHERE one_row;
  IF NOT FOUND THEN RAISE EXCEPTION 'Add a key first.' USING ERRCODE = '22023'; END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_set_support_ai_model(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_set_support_ai_model(text) TO authenticated;
--> statement-breakpoint
CREATE FUNCTION app.platform_clear_support_ai() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = (SELECT auth.uid()) AND a.role IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.platform_support_ai WHERE one_row;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_clear_support_ai() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_clear_support_ai() TO authenticated;
--> statement-breakpoint
-- What the super admin page shows: provider, model, the key's last characters and when it was changed.
CREATE FUNCTION app.platform_support_ai_info() RETURNS TABLE (provider text, model text, key_hint text, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_support_staff() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT p.provider, p.model, p.key_hint, p.updated_at FROM public.platform_support_ai p;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_support_ai_info() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_support_ai_info() TO authenticated;
--> statement-breakpoint

-- ── Email (the jobs tick and the inbound webhook, role app_service) ──────────────────────────────────────────────
-- As before, plus the thread's desk and the name its emails come from (the agency's on its desk).
DROP FUNCTION app.support_email_claim(int);
--> statement-breakpoint
CREATE FUNCTION app.support_email_claim(p_limit int)
RETURNS TABLE (message_id uuid, thread_id uuid, number bigint, subject text, kind text, body text, author_name text,
               to_email text, to_name text, agency_name text, sub_account_name text, refs text[], desk text, team_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT m.id FROM public.support_messages m
    WHERE m.emailed_at IS NULL AND NOT m.internal AND m.author_kind IN ('staff', 'customer')
    ORDER BY m.created_at
    LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
    FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.support_messages m SET emailed_at = now() FROM due WHERE m.id = due.id
    RETURNING m.id, m.thread_id, m.author_kind, m.author_id, m.body, m.created_at
  )
  SELECT c.id, t.id, t.number, t.subject, CASE WHEN c.author_kind = 'customer' THEN 'opened' ELSE 'reply' END, c.body,
         coalesce(nullif(split_part(btrim(au.full_name), ' ', 1), ''), CASE WHEN t.desk = 'agency' THEN a.name ELSE 'ASR Support' END),
         r.email, coalesce(nullif(btrim(r.full_name), ''), r.email), a.name, s.name,
         coalesce((SELECT array_agg(x.email_message_id ORDER BY x.created_at) FROM public.support_messages x
                   WHERE x.thread_id = t.id AND x.email_message_id IS NOT NULL AND x.created_at < c.created_at), '{}'::text[]),
         t.desk,
         CASE WHEN t.desk = 'agency' THEN a.name || ' Support' ELSE 'ASR Support' END
  FROM claimed c
  JOIN public.support_threads t ON t.id = c.thread_id
  JOIN public.agencies a ON a.id = t.agency_id
  LEFT JOIN public.sub_accounts s ON s.id = t.sub_account_id
  LEFT JOIN public.profiles r ON r.id = t.requester_id
  LEFT JOIN public.profiles au ON au.id = c.author_id
  WHERE r.email IS NOT NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_email_claim(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_email_claim(int) TO app_service;
--> statement-breakpoint
-- The agency's notices by email: a client's new ticket, a chat passed to a person, or a client's reply on the agency's
-- desk. They go to the agency's support email, or to the agency's owners when it hasn't set one (one row each).
CREATE FUNCTION app.support_agency_email_claim(p_limit int)
RETURNS TABLE (message_id uuid, thread_id uuid, number bigint, subject text, kind text, body text, to_email text,
               requester_name text, requester_email text, agency_id uuid, agency_name text, sub_account_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT m.id FROM public.support_messages m
    JOIN public.support_threads t ON t.id = m.thread_id
    WHERE m.agency_emailed_at IS NULL AND m.author_kind = 'customer' AND NOT m.internal AND t.desk = 'agency' AND t.status <> 'bot'
    ORDER BY m.created_at
    LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
    FOR UPDATE OF m SKIP LOCKED
  ), claimed AS (
    UPDATE public.support_messages m SET agency_emailed_at = now() FROM due WHERE m.id = due.id
    RETURNING m.id, m.thread_id, m.body, m.created_at
  )
  SELECT c.id, t.id, t.number, t.subject,
         CASE WHEN EXISTS (SELECT 1 FROM public.support_messages x WHERE x.thread_id = t.id AND x.author_kind = 'customer' AND x.created_at < c.created_at)
              THEN 'reply' WHEN t.channel = 'chat' THEN 'handoff' ELSE 'new' END,
         c.body, rc.email, coalesce(nullif(btrim(r.full_name), ''), r.email), r.email, a.id, a.name, s.name
  FROM claimed c
  JOIN public.support_threads t ON t.id = c.thread_id
  JOIN public.agencies a ON a.id = t.agency_id
  LEFT JOIN public.sub_accounts s ON s.id = t.sub_account_id
  LEFT JOIN public.profiles r ON r.id = t.requester_id
  JOIN LATERAL (
    SELECT ss.support_email AS email FROM public.agency_support_settings ss WHERE ss.agency_id = t.agency_id AND ss.support_email IS NOT NULL
    UNION ALL
    SELECT p.email FROM public.memberships m JOIN public.roles ro ON ro.id = m.role_id JOIN public.profiles p ON p.id = m.user_id
    WHERE m.agency_id = t.agency_id AND m.sub_account_id IS NULL AND m.status = 'active' AND ro.key = 'agency_owner' AND p.email IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.agency_support_settings ss WHERE ss.agency_id = t.agency_id AND ss.support_email IS NOT NULL)
  ) rc ON true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_agency_email_claim(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_agency_email_claim(int) TO app_service;
--> statement-breakpoint
-- A reply received by email. ASR's desk as before. The agency's desk: from the person who raised it → a customer reply
-- (the agency is emailed); from the agency's support email or someone on the agency's team → the agency's reply,
-- emailed on to the client. Anyone else is ignored. Returns customer | staff | duplicate | unknown_thread | unknown_sender.
CREATE OR REPLACE FUNCTION app.support_record_email(p_thread_id uuid, p_from text, p_body text, p_message_id text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t public.support_threads;
  v_from text := lower(btrim(coalesce(p_from, '')));
  v_body text := left(btrim(coalesce(p_body, '')), 20000);
  v_msg text := nullif(left(btrim(coalesce(p_message_id, '')), 300), '');
  v_user uuid;
BEGIN
  IF v_msg IS NOT NULL AND EXISTS (SELECT 1 FROM public.support_messages m WHERE m.email_message_id = v_msg) THEN RETURN 'duplicate'; END IF;
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_thread'; END IF;
  IF v_body = '' THEN v_body := '(empty email)'; END IF;
  SELECT p.id INTO v_user FROM public.profiles p
  WHERE p.id = t.requester_id AND lower(p.email) = v_from
    AND EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p.id AND m.status = 'active' AND m.agency_id = t.agency_id
                  AND (m.sub_account_id IS NULL OR m.sub_account_id = t.sub_account_id));
  IF v_user IS NOT NULL THEN
    INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, email_message_id, emailed_at, agency_emailed_at)
    VALUES (t.id, 'customer', v_user, v_body, 'email', v_msg, now(), CASE WHEN t.desk = 'asr' THEN now() END);
    UPDATE public.support_threads SET status = 'open', solved_at = NULL, last_customer_at = now() WHERE id = t.id;
    IF t.desk = 'asr' THEN PERFORM app.support_notify(t.id, 'customer_reply', t.assigned_to); END IF;
    RETURN 'customer';
  END IF;
  IF t.desk = 'agency' THEN
    -- Someone on the agency's team (by the email they sign in with), else the agency's support email (no author).
    SELECT p.id INTO v_user FROM public.profiles p JOIN public.memberships m ON m.user_id = p.id
    WHERE lower(p.email) = v_from AND m.agency_id = t.agency_id AND m.sub_account_id IS NULL AND m.status = 'active' LIMIT 1;
    IF v_user IS NOT NULL OR EXISTS (SELECT 1 FROM public.agency_support_settings ss WHERE ss.agency_id = t.agency_id AND lower(ss.support_email) = v_from) THEN
      INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, email_message_id, agency_emailed_at)
      VALUES (t.id, 'staff', v_user, v_body, 'email', v_msg, now());
      UPDATE public.support_threads SET status = 'pending', solved_at = NULL, last_staff_at = now(), staff_read_at = now(),
        assigned_to = coalesce(assigned_to, v_user) WHERE id = t.id;
      RETURN 'staff';
    END IF;
    RETURN 'unknown_sender';
  END IF;
  SELECT p.id INTO v_user FROM public.profiles p JOIN public.platform_admins a ON a.user_id = p.id
  WHERE lower(p.email) = v_from AND a.role IN ('owner', 'admin', 'support') LIMIT 1;
  IF v_user IS NOT NULL THEN
    INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, email_message_id, agency_emailed_at)
    VALUES (t.id, 'staff', v_user, v_body, 'email', v_msg, now());
    UPDATE public.support_threads SET status = 'pending', solved_at = NULL, last_staff_at = now(), assigned_to = coalesce(assigned_to, v_user) WHERE id = t.id;
    UPDATE public.support_notifications SET read_at = now() WHERE thread_id = t.id AND staff_id = v_user AND read_at IS NULL;
    RETURN 'staff';
  END IF;
  RETURN 'unknown_sender';
END $$;
--> statement-breakpoint
-- Messages written before desks existed are never sent to an agency.
UPDATE public.support_messages SET agency_emailed_at = created_at WHERE agency_emailed_at IS NULL;
