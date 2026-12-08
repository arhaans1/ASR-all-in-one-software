-- Support tickets (docs/SUPPORT.md): agencies and client accounts write to ASR's support staff, staff answer from the
-- super admin panel, and both sides can answer by email. Platform records shared with the customer, not tenant data:
-- everything is read through row-level security and written through the checked functions below.

-- ── Staff roles ──────────────────────────────────────────────────────────────────────────────────────────────────
-- platform_admins role changes are recorded too (the trigger used to cover adding and removing only).
DROP TRIGGER audit ON public.platform_admins;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.platform_admins FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- ── Who sees a thread ────────────────────────────────────────────────────────────────────────────────────────────
-- The customer side: the person who raised it while they still work there, the agency's managers (team.manage) for
-- every thread of the agency and its client accounts, and a client account's admins for that account's threads.
CREATE FUNCTION app.support_customer_sees(p_agency_id uuid, p_sub_account_id uuid, p_requester_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.can_agency(p_agency_id, 'team.manage')
    OR (p_sub_account_id IS NOT NULL AND app.is_sub_account_admin(p_sub_account_id))
    OR (p_requester_id = (SELECT auth.uid()) AND EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.user_id = p_requester_id AND m.status = 'active' AND m.agency_id = p_agency_id
        AND (m.sub_account_id IS NULL OR m.sub_account_id = p_sub_account_id)));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_customer_sees(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_customer_sees(uuid, uuid, uuid) TO authenticated;
--> statement-breakpoint
-- Who may raise a ticket: anyone on the agency team (for the agency or any of its client accounts), and a client
-- account's own people unless the agency answers its clients itself (agency_support_settings.client_support = 'off').
CREATE FUNCTION app.support_can_open(p_agency_id uuid, p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p_sub_account_id IS NULL THEN EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.user_id = (SELECT auth.uid()) AND m.status = 'active' AND m.agency_id = p_agency_id AND m.sub_account_id IS NULL)
    ELSE EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.agency_id = p_agency_id)
      AND EXISTS (
        SELECT 1 FROM public.memberships m
        WHERE m.user_id = (SELECT auth.uid()) AND m.status = 'active' AND m.agency_id = p_agency_id
          AND (m.sub_account_id IS NULL OR (m.sub_account_id = p_sub_account_id
            AND coalesce((SELECT ss.client_support FROM public.agency_support_settings ss WHERE ss.agency_id = p_agency_id), 'asr') = 'asr')))
  END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_can_open(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_can_open(uuid, uuid) TO authenticated;
--> statement-breakpoint

-- ── Row-level security ───────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.support_threads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.support_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.support_notifications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.agency_support_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.support_threads, public.support_messages, public.support_notifications, public.agency_support_settings FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.support_threads, public.support_messages, public.support_notifications FROM authenticated;
--> statement-breakpoint
CREATE POLICY support_threads_select ON public.support_threads FOR SELECT TO authenticated
  USING (app.is_support_staff() OR app.support_customer_sees(agency_id, sub_account_id, requester_id));
--> statement-breakpoint
-- Staff notes (internal) are for staff only.
CREATE POLICY support_messages_select ON public.support_messages FOR SELECT TO authenticated
  USING (app.is_support_staff() OR (NOT internal AND EXISTS (
    SELECT 1 FROM public.support_threads t WHERE t.id = thread_id AND app.support_customer_sees(t.agency_id, t.sub_account_id, t.requester_id))));
--> statement-breakpoint
CREATE POLICY support_notifications_select ON public.support_notifications FOR SELECT TO authenticated
  USING (staff_id = (SELECT auth.uid()) AND app.is_support_staff());
--> statement-breakpoint
CREATE POLICY agency_support_settings_select ON public.agency_support_settings FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) OR app.is_support_staff());
--> statement-breakpoint
CREATE POLICY agency_support_settings_insert ON public.agency_support_settings FOR INSERT TO authenticated
  WITH CHECK (app.can_agency(agency_id, 'white_label.manage'));
--> statement-breakpoint
CREATE POLICY agency_support_settings_update ON public.agency_support_settings FOR UPDATE TO authenticated
  USING (app.can_agency(agency_id, 'white_label.manage')) WITH CHECK (app.can_agency(agency_id, 'white_label.manage'));
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.support_threads FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.support_threads FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_support_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.agency_support_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- ── Notifications ────────────────────────────────────────────────────────────────────────────────────────────────
-- Tells one staff member (p_staff_id) or every support staff member about a thread, never the person acting, and
-- only once while an earlier notice about the same thread is still unread.
CREATE FUNCTION app.support_notify(p_thread_id uuid, p_kind text, p_staff_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.support_notifications (staff_id, thread_id, kind)
  SELECT a.user_id, p_thread_id, p_kind
  FROM public.platform_admins a
  WHERE a.role IN ('owner', 'admin', 'support')
    AND (p_staff_id IS NULL OR a.user_id = p_staff_id)
    AND a.user_id IS DISTINCT FROM (SELECT auth.uid())
    AND NOT EXISTS (SELECT 1 FROM public.support_notifications n WHERE n.staff_id = a.user_id AND n.thread_id = p_thread_id AND n.read_at IS NULL);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_notify(uuid, text, uuid) FROM public;
--> statement-breakpoint

-- ── Customers ────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION app.support_open_ticket(p_agency_id uuid, p_sub_account_id uuid, p_subject text, p_body text, p_priority text DEFAULT 'normal', p_channel text DEFAULT 'app')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
  v_subject text := btrim(coalesce(p_subject, ''));
  v_body text := btrim(coalesce(p_body, ''));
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
  INSERT INTO public.support_threads (agency_id, sub_account_id, requester_id, kind, status, priority, subject, channel, last_customer_at, customer_read_at)
  VALUES (p_agency_id, p_sub_account_id, auth.uid(), 'ticket', 'open', coalesce(p_priority, 'normal'), v_subject, coalesce(p_channel, 'app'), now(), now())
  RETURNING id INTO v_id;
  -- emailed_at stays empty: the person gets a copy by email that they can reply to.
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via)
  VALUES (v_id, 'customer', auth.uid(), v_body, CASE WHEN p_channel = 'mcp' THEN 'mcp' ELSE 'app' END);
  PERFORM app.support_notify(v_id, 'new_ticket', NULL);
  RETURN v_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_open_ticket(uuid, uuid, text, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_open_ticket(uuid, uuid, text, text, text, text) TO authenticated;
--> statement-breakpoint
-- A customer's reply reopens the thread and tells whoever it's assigned to (or every staff member).
CREATE FUNCTION app.support_customer_reply(p_thread_id uuid, p_body text, p_via text DEFAULT 'app') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t public.support_threads;
  v_id uuid;
  v_body text := btrim(coalesce(p_body, ''));
BEGIN
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id FOR UPDATE;
  IF NOT FOUND OR NOT app.support_customer_sees(t.agency_id, t.sub_account_id, t.requester_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF v_body = '' OR length(v_body) > 20000 THEN RAISE EXCEPTION 'Write a reply (up to 20,000 characters).' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, emailed_at)
  VALUES (t.id, 'customer', auth.uid(), v_body, CASE WHEN p_via IN ('mcp', 'chat') THEN p_via ELSE 'app' END, now())
  RETURNING id INTO v_id;
  UPDATE public.support_threads
  SET status = CASE WHEN status = 'bot' THEN 'bot' ELSE 'open' END, solved_at = NULL, last_customer_at = now(), customer_read_at = now()
  WHERE id = t.id;
  IF t.status <> 'bot' THEN PERFORM app.support_notify(t.id, 'customer_reply', t.assigned_to); END IF;
  RETURN v_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_customer_reply(uuid, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_customer_reply(uuid, text, text) TO authenticated;
--> statement-breakpoint
-- "Mark as solved" from the customer's side (a reply reopens it).
CREATE FUNCTION app.support_customer_solve(p_thread_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.support_threads;
BEGIN
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id FOR UPDATE;
  IF NOT FOUND OR NOT app.support_customer_sees(t.agency_id, t.sub_account_id, t.requester_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  UPDATE public.support_threads SET status = 'solved', solved_at = coalesce(solved_at, now()) WHERE id = t.id;
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, emailed_at)
  VALUES (t.id, 'system', auth.uid(), 'Marked as solved by the customer.', 'app', now());
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_customer_solve(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_customer_solve(uuid) TO authenticated;
--> statement-breakpoint

-- ── Staff ────────────────────────────────────────────────────────────────────────────────────────────────────────
-- A staff reply goes to the customer by email (emailed_at empty) and leaves the thread waiting on them (pending) unless
-- another status is given; the first staff reply takes an unassigned thread. Notes (internal) are never emailed.
CREATE FUNCTION app.support_staff_reply(p_thread_id uuid, p_body text, p_internal boolean DEFAULT false, p_status text DEFAULT NULL, p_via text DEFAULT 'app')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t public.support_threads;
  v_id uuid;
  v_body text := btrim(coalesce(p_body, ''));
  v_status text;
BEGIN
  IF NOT app.is_support_staff() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF v_body = '' OR length(v_body) > 20000 THEN RAISE EXCEPTION 'Write a reply (up to 20,000 characters).' USING ERRCODE = '22023'; END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('open', 'pending', 'solved') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, internal, via, emailed_at)
  VALUES (t.id, 'staff', auth.uid(), v_body, coalesce(p_internal, false), CASE WHEN p_via IN ('mcp', 'email') THEN p_via ELSE 'app' END,
          CASE WHEN coalesce(p_internal, false) THEN now() END)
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
REVOKE ALL ON FUNCTION app.support_staff_reply(uuid, text, boolean, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_staff_reply(uuid, text, boolean, text, text) TO authenticated;
--> statement-breakpoint
-- Status, priority and assignment (p_assign true: p_assigned_to, or nobody when it's null).
CREATE FUNCTION app.support_update_thread(p_thread_id uuid, p_status text DEFAULT NULL, p_priority text DEFAULT NULL, p_assign boolean DEFAULT false, p_assigned_to uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.support_threads;
BEGIN
  IF NOT app.is_support_staff() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id FOR UPDATE;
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
REVOKE ALL ON FUNCTION app.support_update_thread(uuid, text, text, boolean, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_update_thread(uuid, text, text, boolean, uuid) TO authenticated;
--> statement-breakpoint
-- Opening a thread marks it read for that side (and the staff member's notices about it).
CREATE FUNCTION app.support_mark_read(p_thread_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.support_threads;
BEGIN
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF app.is_support_staff() THEN
    UPDATE public.support_threads SET staff_read_at = now() WHERE id = t.id;
    UPDATE public.support_notifications SET read_at = now() WHERE thread_id = t.id AND staff_id = auth.uid() AND read_at IS NULL;
  ELSIF app.support_customer_sees(t.agency_id, t.sub_account_id, t.requester_id) THEN
    UPDATE public.support_threads SET customer_read_at = now() WHERE id = t.id;
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_mark_read(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_mark_read(uuid) TO authenticated;
--> statement-breakpoint
CREATE FUNCTION app.support_mark_notifications_read() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.support_notifications SET read_at = now() WHERE staff_id = (SELECT auth.uid()) AND read_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_mark_notifications_read() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_mark_notifications_read() TO authenticated;
--> statement-breakpoint
-- Names for the threads the caller can see: who raised it, the agency and client account, who it's assigned to.
CREATE FUNCTION app.support_thread_people(p_thread_ids uuid[])
RETURNS TABLE (thread_id uuid, requester_name text, requester_email text, agency_name text, sub_account_name text, assigned_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.id, coalesce(nullif(btrim(r.full_name), ''), r.email), r.email, a.name, s.name, coalesce(nullif(btrim(st.full_name), ''), st.email)
  FROM public.support_threads t
  JOIN public.agencies a ON a.id = t.agency_id
  LEFT JOIN public.sub_accounts s ON s.id = t.sub_account_id
  LEFT JOIN public.profiles r ON r.id = t.requester_id
  LEFT JOIN public.profiles st ON st.id = t.assigned_to
  WHERE t.id = ANY (p_thread_ids)
    AND (app.is_support_staff() OR app.support_customer_sees(t.agency_id, t.sub_account_id, t.requester_id));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_thread_people(uuid[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_thread_people(uuid[]) TO authenticated;
--> statement-breakpoint
-- The support team (owners, admins and support staff), for assigning and for the staff page.
CREATE FUNCTION app.support_staff_list() RETURNS TABLE (user_id uuid, name text, email text, role text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_support_staff() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
    SELECT a.user_id, coalesce(nullif(btrim(p.full_name), ''), p.email), p.email, a.role
    FROM public.platform_admins a JOIN public.profiles p ON p.id = a.user_id
    WHERE a.role IN ('owner', 'admin', 'support')
    ORDER BY 2;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_staff_list() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_staff_list() TO authenticated;
--> statement-breakpoint
-- The platform owner adds people to the support team (role support) or as admins, by the email they signed in with.
-- Owners stay as they are: they're never added, changed or removed here.
CREATE FUNCTION app.platform_set_staff(p_email text, p_role text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_user uuid;
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_role NOT IN ('admin', 'support') THEN RAISE EXCEPTION 'Pick admin or support.' USING ERRCODE = '22023'; END IF;
  SELECT p.id INTO v_user FROM public.profiles p WHERE lower(p.email) = lower(btrim(coalesce(p_email, ''))) AND p.kind = 'staff' LIMIT 1;
  IF v_user IS NULL THEN RAISE EXCEPTION 'No one has signed in with that email yet. Ask them to sign up first.' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = v_user AND a.role = 'owner') THEN
    RAISE EXCEPTION 'Owners can''t be changed here.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.platform_admins (user_id, role) VALUES (v_user, p_role)
  ON CONFLICT (user_id) DO UPDATE SET role = excluded.role;
  RETURN v_user;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_set_staff(text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_set_staff(text, text) TO authenticated;
--> statement-breakpoint
CREATE FUNCTION app.platform_remove_staff(p_user_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = p_user_id AND a.role = 'owner') THEN
    RAISE EXCEPTION 'Owners can''t be removed here.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.platform_admins WHERE user_id = p_user_id;
  -- Their open threads go back to the shared queue.
  UPDATE public.support_threads SET assigned_to = NULL WHERE assigned_to = p_user_id AND status <> 'solved';
  DELETE FROM public.support_notifications WHERE staff_id = p_user_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_remove_staff(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_remove_staff(uuid) TO authenticated;
--> statement-breakpoint

-- ── Email (the jobs tick and the inbound webhook, role app_service) ──────────────────────────────────────────────
-- Messages to email the customer: staff replies, and the copy of a new ticket. Claimed (marked emailed) before they
-- are sent, so two ticks never send one twice; references are the thread's earlier Message-IDs, for threading.
CREATE FUNCTION app.support_email_claim(p_limit int)
RETURNS TABLE (message_id uuid, thread_id uuid, number bigint, subject text, kind text, body text, author_name text,
               to_email text, to_name text, agency_name text, sub_account_name text, refs text[])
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
         coalesce(nullif(split_part(btrim(au.full_name), ' ', 1), ''), 'ASR Support'),
         r.email, coalesce(nullif(btrim(r.full_name), ''), r.email), a.name, s.name,
         coalesce((SELECT array_agg(x.email_message_id ORDER BY x.created_at) FROM public.support_messages x
                   WHERE x.thread_id = t.id AND x.email_message_id IS NOT NULL AND x.created_at < c.created_at), '{}'::text[])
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
CREATE FUNCTION app.support_email_sent(p_message_id uuid, p_email_message_id text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.support_messages SET email_message_id = left(p_email_message_id, 300)
  WHERE id = p_message_id AND email_message_id IS NULL AND p_email_message_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.support_messages x WHERE x.email_message_id = left(p_email_message_id, 300));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_email_sent(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_email_sent(uuid, text) TO app_service;
--> statement-breakpoint
-- Staff notices by email: those still unread two minutes after they were made (someone in the inbox already saw it).
CREATE FUNCTION app.support_staff_email_claim(p_limit int)
RETURNS TABLE (notification_id uuid, kind text, thread_id uuid, number bigint, subject text, to_email text, to_name text,
               requester_name text, agency_name text, sub_account_name text, last_body text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT n.id FROM public.support_notifications n
    WHERE n.emailed_at IS NULL AND n.read_at IS NULL AND n.created_at < now() - interval '2 minutes' AND n.created_at > now() - interval '7 days'
    ORDER BY n.created_at
    LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
    FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.support_notifications n SET emailed_at = now() FROM due WHERE n.id = due.id
    RETURNING n.id, n.kind, n.thread_id, n.staff_id
  )
  SELECT c.id, c.kind, t.id, t.number, t.subject, sp.email, coalesce(nullif(btrim(sp.full_name), ''), sp.email),
         coalesce(nullif(btrim(r.full_name), ''), r.email), a.name, s.name,
         (SELECT x.body FROM public.support_messages x WHERE x.thread_id = t.id AND x.author_kind = 'customer' ORDER BY x.created_at DESC LIMIT 1)
  FROM claimed c
  JOIN public.support_threads t ON t.id = c.thread_id
  JOIN public.profiles sp ON sp.id = c.staff_id
  JOIN public.agencies a ON a.id = t.agency_id
  LEFT JOIN public.sub_accounts s ON s.id = t.sub_account_id
  LEFT JOIN public.profiles r ON r.id = t.requester_id
  WHERE sp.email IS NOT NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_staff_email_claim(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_staff_email_claim(int) TO app_service;
--> statement-breakpoint
-- A reply received by email (the signed Reply-To names the thread). From the person who raised it (while they still
-- work there): a customer reply. From a support staff member: a staff reply, emailed on to the customer. Anyone else
-- is ignored. Returns customer | staff | duplicate | unknown_thread | unknown_sender.
CREATE FUNCTION app.support_record_email(p_thread_id uuid, p_from text, p_body text, p_message_id text) RETURNS text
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
    INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, email_message_id, emailed_at)
    VALUES (t.id, 'customer', v_user, v_body, 'email', v_msg, now());
    UPDATE public.support_threads SET status = 'open', solved_at = NULL, last_customer_at = now() WHERE id = t.id;
    PERFORM app.support_notify(t.id, 'customer_reply', t.assigned_to);
    RETURN 'customer';
  END IF;
  SELECT p.id INTO v_user FROM public.profiles p JOIN public.platform_admins a ON a.user_id = p.id
  WHERE lower(p.email) = v_from AND a.role IN ('owner', 'admin', 'support') LIMIT 1;
  IF v_user IS NOT NULL THEN
    INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, email_message_id)
    VALUES (t.id, 'staff', v_user, v_body, 'email', v_msg);
    UPDATE public.support_threads SET status = 'pending', solved_at = NULL, last_staff_at = now(), assigned_to = coalesce(assigned_to, v_user) WHERE id = t.id;
    UPDATE public.support_notifications SET read_at = now() WHERE thread_id = t.id AND staff_id = v_user AND read_at IS NULL;
    RETURN 'staff';
  END IF;
  RETURN 'unknown_sender';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_record_email(uuid, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_record_email(uuid, text, text, text) TO app_service;
