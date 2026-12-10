-- Support chat (docs/SUPPORT.md "Support chat"): the Help button's chat. The assistant answers from the help articles
-- (status 'bot': only the assistant has answered, staff aren't told); "Talk to a person" hands the chat to the support
-- inbox (status 'open', staff notified) and "Raise a ticket" turns it into a ticket (emailed like one).
-- The assistant's answers are written only by the app's server (role app_service), never by the customer.

-- ── Customers ────────────────────────────────────────────────────────────────────────────────────────────────────
-- A new chat with the person's first question. Follow-up questions use app.support_customer_reply(…, 'chat'), which
-- leaves a 'bot' chat with the assistant and tells nobody.
CREATE FUNCTION app.support_chat_start(p_agency_id uuid, p_sub_account_id uuid, p_body text, p_via text DEFAULT 'chat') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
  v_body text := btrim(coalesce(p_body, ''));
  v_subject text;
BEGIN
  IF NOT app.support_can_open(p_agency_id, p_sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF v_body = '' OR length(v_body) > 4000 THEN RAISE EXCEPTION 'Ask a question (up to 4,000 characters).' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_via, 'chat') NOT IN ('chat', 'mcp') THEN RAISE EXCEPTION 'bad chat options' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.support_threads t WHERE t.requester_id = auth.uid() AND t.kind = 'chat' AND t.created_at > now() - interval '1 hour') >= 20 THEN
    RAISE EXCEPTION 'You''ve started a lot of chats in the last hour. Carry on in an open one, or try again later.' USING ERRCODE = '22023';
  END IF;
  -- The subject is the start of the question, on one line.
  v_subject := left(btrim(regexp_replace(v_body, '\s+', ' ', 'g')), 120);
  INSERT INTO public.support_threads (agency_id, sub_account_id, requester_id, kind, status, priority, subject, channel, last_customer_at, customer_read_at)
  VALUES (p_agency_id, p_sub_account_id, auth.uid(), 'chat', 'bot', 'normal', v_subject, CASE WHEN p_via = 'mcp' THEN 'mcp' ELSE 'chat' END, now(), now())
  RETURNING id INTO v_id;
  -- Chat messages aren't emailed back to the person who wrote them (emailed_at set).
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, emailed_at)
  VALUES (v_id, 'customer', auth.uid(), v_body, coalesce(p_via, 'chat'), now());
  RETURN v_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_chat_start(uuid, uuid, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_chat_start(uuid, uuid, text, text) TO authenticated;
--> statement-breakpoint
-- "Talk to a person" (p_ticket false): the chat goes to the support inbox and every staff member is told; staff answer
-- in the chat (and by email). "Raise a ticket" (p_ticket true): the chat becomes a ticket, and the person gets the usual
-- "We've got your request" email for their first question. Nothing happens for a chat already with a person, other
-- than turning it into a ticket when asked.
CREATE FUNCTION app.support_chat_handoff(p_thread_id uuid, p_ticket boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.support_threads;
BEGIN
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id FOR UPDATE;
  IF NOT FOUND OR NOT app.support_customer_sees(t.agency_id, t.sub_account_id, t.requester_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF t.kind <> 'chat' OR (t.status <> 'bot' AND NOT coalesce(p_ticket, false)) THEN RETURN; END IF;
  UPDATE public.support_threads
  SET kind = CASE WHEN coalesce(p_ticket, false) THEN 'ticket' ELSE kind END,
      status = CASE WHEN status IN ('bot', 'solved') THEN 'open' ELSE status END,
      solved_at = NULL, last_customer_at = now(), customer_read_at = now()
  WHERE id = t.id;
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, emailed_at)
  VALUES (t.id, 'system', auth.uid(),
          CASE WHEN coalesce(p_ticket, false)
               THEN 'Turned into a ticket. The support team will answer here and by email.'
               ELSE 'Passed to the support team. They''ll answer here, and by email if you''ve left.' END,
          'chat', now());
  IF coalesce(p_ticket, false) THEN
    UPDATE public.support_messages SET emailed_at = NULL
    WHERE id = (SELECT m.id FROM public.support_messages m WHERE m.thread_id = t.id AND m.author_kind = 'customer' ORDER BY m.created_at LIMIT 1);
  END IF;
  IF t.status = 'bot' THEN PERFORM app.support_notify(t.id, CASE WHEN coalesce(p_ticket, false) THEN 'new_ticket' ELSE 'handoff' END, NULL); END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_chat_handoff(uuid, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_chat_handoff(uuid, boolean) TO authenticated;
--> statement-breakpoint

-- ── The assistant (the app's server, role app_service) ───────────────────────────────────────────────────────────
-- Answers left today for a person: 50 AI answers a day, counted over their chats (the platform pays for them). Answers
-- that only list matching articles (no AI key, or none left) are written with via 'app' and don't count.
CREATE FUNCTION app.support_chat_ai_left(p_user_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT greatest(0, 50 - (
    SELECT count(*)::int FROM public.support_messages m JOIN public.support_threads t ON t.id = m.thread_id
    WHERE t.requester_id = p_user_id AND m.author_kind = 'ai' AND m.via = 'chat' AND m.created_at > now() - interval '1 day'))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_chat_ai_left(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_chat_ai_left(uuid) TO app_service;
--> statement-breakpoint
-- The assistant's answer in a person's own chat, while only the assistant is answering it. Returns 'added', or why
-- not: 'not_found' (not that person's chat), 'not_bot' (a person has it now) or 'limit' (no AI answers left today).
-- p_model false: the answer only lists matching articles (no AI used), so it isn't counted or limited.
CREATE FUNCTION app.support_chat_ai_reply(p_thread_id uuid, p_user_id uuid, p_body text, p_slugs text[] DEFAULT '{}', p_model boolean DEFAULT true) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t public.support_threads;
  v_body text := left(btrim(coalesce(p_body, '')), 20000);
BEGIN
  SELECT * INTO t FROM public.support_threads WHERE id = p_thread_id AND requester_id = p_user_id AND kind = 'chat' FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF t.status <> 'bot' THEN RETURN 'not_bot'; END IF;
  IF v_body = '' THEN RAISE EXCEPTION 'empty answer' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_model, true) AND app.support_chat_ai_left(p_user_id) <= 0 THEN RETURN 'limit'; END IF;
  INSERT INTO public.support_messages (thread_id, author_kind, author_id, body, via, article_slugs, emailed_at)
  VALUES (t.id, 'ai', NULL, v_body, CASE WHEN coalesce(p_model, true) THEN 'chat' ELSE 'app' END,
          coalesce((SELECT array_agg(x.s) FROM (SELECT DISTINCT u.s FROM unnest(p_slugs) AS u(s) WHERE u.s ~ '^[a-z0-9]+(-[a-z0-9]+)*$' LIMIT 6) x), '{}'),
          now());
  UPDATE public.support_threads SET customer_read_at = now() WHERE id = t.id;
  RETURN 'added';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.support_chat_ai_reply(uuid, uuid, text, text[], boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.support_chat_ai_reply(uuid, uuid, text, text[], boolean) TO app_service;
