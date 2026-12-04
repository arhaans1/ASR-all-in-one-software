-- Contact tasks (docs/CONTACTS.md "Tasks"): follow-ups on a contact with a due time and an assignee. People with the
-- contacts module see the tasks of contacts they can see, and the tasks assigned to them; the automations runner
-- adds them with app.workflow_create_task (app_service).

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.contact_tasks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.contact_tasks FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- Whether someone can be given work in a client account: an active member of it, or agency-wide staff.
CREATE FUNCTION app.is_account_person(p_agency_id uuid, p_sub_account_id uuid, p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.memberships m WHERE m.agency_id = p_agency_id AND m.user_id = p_user_id AND m.status = 'active'
    AND (m.sub_account_id = p_sub_account_id OR m.sub_account_id IS NULL));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.is_account_person(uuid, uuid, uuid) FROM public;
--> statement-breakpoint

-- The assignee must be on the account's team; marking a task done records when and by whom (reopening clears it).
CREATE FUNCTION app.contact_task_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.assigned_user_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id)
     AND NOT app.is_account_person(NEW.agency_id, NEW.sub_account_id, NEW.assigned_user_id) THEN
    RAISE EXCEPTION 'The assignee must be on this account''s team' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'done' AND (TG_OP = 'INSERT' OR OLD.status <> 'done') THEN
    NEW.completed_at := now();
    NEW.completed_by := auth.uid();
  ELSIF NEW.status = 'open' THEN
    NEW.completed_at := NULL;
    NEW.completed_by := NULL;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contact_task_guard() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER contact_task_guard BEFORE INSERT OR UPDATE ON public.contact_tasks FOR EACH ROW EXECUTE FUNCTION app.contact_task_guard();
--> statement-breakpoint

ALTER TABLE public.contact_tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_tasks_select ON public.contact_tasks FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id));
--> statement-breakpoint
-- Adding one needs the contact in scope; the creator is the signed-in person.
CREATE POLICY contact_tasks_insert ON public.contact_tasks FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.contact_in_scope(sub_account_id, contact_id) AND created_by = auth.uid());
--> statement-breakpoint
CREATE POLICY contact_tasks_update ON public.contact_tasks FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id))
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id));
--> statement-breakpoint
CREATE POLICY contact_tasks_delete ON public.contact_tasks FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id));
--> statement-breakpoint
REVOKE ALL ON public.contact_tasks FROM anon;
--> statement-breakpoint

-- "Create task" automation step: a task on the enrollment's contact, given to a teammate or to the contact's owner
-- (p_to_owner). Someone not on the team (or no owner) leaves it unassigned.
CREATE FUNCTION app.workflow_create_task(p_id uuid, p_title text, p_body text, p_due_at timestamptz, p_assignee uuid, p_to_owner boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_user uuid; v_id uuid;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND OR btrim(coalesce(p_title, '')) = '' THEN RETURN NULL; END IF;
  IF p_to_owner THEN
    SELECT owner_user_id INTO v_user FROM public.contacts WHERE id = e.contact_id AND sub_account_id = e.sub_account_id;
  ELSE
    v_user := p_assignee;
  END IF;
  IF v_user IS NOT NULL AND NOT app.is_account_person(e.agency_id, e.sub_account_id, v_user) THEN v_user := NULL; END IF;
  INSERT INTO public.contact_tasks (agency_id, sub_account_id, contact_id, title, body, due_at, assigned_user_id)
  VALUES (e.agency_id, e.sub_account_id, e.contact_id, left(btrim(p_title), 200), left(coalesce(p_body, ''), 5000), p_due_at, v_user)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_create_task(uuid, text, text, timestamptz, uuid, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_create_task(uuid, text, text, timestamptz, uuid, boolean) TO app_service;
--> statement-breakpoint

-- Merging duplicates (0179) moves the merged contact's tasks too (unchanged otherwise).
CREATE OR REPLACE FUNCTION app.merge_contacts(p_keep uuid, p_merge uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.contacts; m public.contacts; kc uuid; mc uuid; v_label text;
BEGIN
  SELECT * INTO k FROM public.contacts WHERE id = p_keep;
  SELECT * INTO m FROM public.contacts WHERE id = p_merge;
  IF k.id IS NULL OR m.id IS NULL OR k.sub_account_id <> m.sub_account_id
    OR NOT app.can(k.sub_account_id, 'contacts.edit') OR NOT app.can(k.sub_account_id, 'contacts.delete')
    OR NOT app.contact_in_scope(k.sub_account_id, k.id) OR NOT app.contact_in_scope(m.sub_account_id, m.id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF k.id = m.id THEN
    RAISE EXCEPTION 'pick two different contacts' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.merging', 'on', true);

  -- Plain links.
  UPDATE public.contact_notes SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.contact_tasks SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.opportunities SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.appointments SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.form_submissions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.orders SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.subscriptions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.workflow_events SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.meta_event_log SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.meta_event_queue SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.trigger_link_clicks SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.webinar_watch_sessions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.community_posts SET author_contact_id = k.id WHERE author_contact_id = m.id;
  UPDATE public.community_comments SET author_contact_id = k.id WHERE author_contact_id = m.id;

  -- Automation runs: a live run of an automation the kept contact is also in is cancelled first.
  UPDATE public.workflow_enrollments e SET status = 'cancelled'
  WHERE e.contact_id = m.id AND e.status = 'active'
    AND EXISTS (SELECT 1 FROM public.workflow_enrollments x WHERE x.workflow_id = e.workflow_id AND x.contact_id = k.id AND x.status = 'active');
  UPDATE public.workflow_enrollments SET contact_id = k.id WHERE contact_id = m.id;

  -- One per contact and thing: move what the kept contact doesn't have; drop the rest.
  UPDATE public.broadcast_recipients r SET contact_id = k.id WHERE r.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.broadcast_recipients x WHERE x.broadcast_id = r.broadcast_id AND x.contact_id = k.id);
  DELETE FROM public.broadcast_recipients WHERE contact_id = m.id;
  UPDATE public.community_likes l SET contact_id = k.id WHERE l.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_likes x WHERE x.post_id = l.post_id AND x.contact_id = k.id);
  DELETE FROM public.community_likes WHERE contact_id = m.id;
  UPDATE public.community_members c SET contact_id = k.id WHERE c.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_members x WHERE x.community_id = c.community_id AND x.contact_id = k.id);
  DELETE FROM public.community_members WHERE contact_id = m.id;
  UPDATE public.course_enrollments c SET contact_id = k.id WHERE c.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.course_enrollments x WHERE x.course_id = c.course_id AND x.contact_id = k.id);
  DELETE FROM public.course_enrollments WHERE contact_id = m.id;
  UPDATE public.webinar_registrations r SET contact_id = k.id WHERE r.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.webinar_registrations x WHERE x.webinar_id = r.webinar_id AND x.session_at IS NOT DISTINCT FROM r.session_at AND x.contact_id = k.id);
  DELETE FROM public.webinar_registrations WHERE contact_id = m.id;
  UPDATE public.contact_assignees a SET contact_id = k.id WHERE a.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.contact_assignees x WHERE x.user_id = a.user_id AND x.contact_id = k.id);
  UPDATE public.member_profiles SET contact_id = k.id WHERE contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.member_profiles x WHERE x.contact_id = k.id);

  -- Conversations: one per contact. Move the duplicate's, or its messages into the kept contact's.
  SELECT id INTO kc FROM public.conversations WHERE contact_id = k.id;
  SELECT id INTO mc FROM public.conversations WHERE contact_id = m.id;
  IF mc IS NOT NULL AND kc IS NULL THEN
    UPDATE public.conversations SET contact_id = k.id WHERE id = mc;
  ELSIF mc IS NOT NULL THEN
    UPDATE public.messages SET conversation_id = kc WHERE conversation_id = mc;
    UPDATE public.conversations c SET
      unread_count = c.unread_count + d.unread_count,
      last_message_at = greatest(c.last_message_at, d.last_message_at),
      last_message_preview = CASE WHEN d.last_message_at > c.last_message_at OR c.last_message_at IS NULL THEN d.last_message_preview ELSE c.last_message_preview END,
      last_inbound_whatsapp_at = greatest(c.last_inbound_whatsapp_at, d.last_inbound_whatsapp_at),
      assigned_user_id = coalesce(c.assigned_user_id, d.assigned_user_id)
    FROM public.conversations d WHERE c.id = kc AND d.id = mc;
  END IF;

  -- Remove the duplicate (frees its email for the kept contact), then fill in the kept contact.
  DELETE FROM public.contacts WHERE id = m.id;
  UPDATE public.contacts SET
    first_name = coalesce(nullif(btrim(k.first_name), ''), m.first_name),
    last_name = coalesce(nullif(btrim(k.last_name), ''), m.last_name),
    email = coalesce(nullif(btrim(k.email), ''), m.email),
    email_status = CASE WHEN nullif(btrim(k.email), '') IS NULL AND m.email IS NOT NULL THEN m.email_status ELSE k.email_status END,
    email_status_at = CASE WHEN nullif(btrim(k.email), '') IS NULL AND m.email IS NOT NULL THEN m.email_status_at ELSE k.email_status_at END,
    phone = coalesce(nullif(btrim(k.phone), ''), m.phone),
    company_name = coalesce(nullif(btrim(k.company_name), ''), m.company_name),
    source = coalesce(nullif(btrim(k.source), ''), m.source),
    owner_user_id = coalesce(k.owner_user_id, m.owner_user_id),
    tags = k.tags || coalesce(array(SELECT t FROM unnest(m.tags) t WHERE NOT t = ANY (k.tags)), '{}'::text[]),
    custom_fields = coalesce(m.custom_fields, '{}'::jsonb) || coalesce(k.custom_fields, '{}'::jsonb),
    unsubscribed_at = CASE WHEN k.unsubscribed_at IS NULL THEN m.unsubscribed_at WHEN m.unsubscribed_at IS NULL THEN k.unsubscribed_at ELSE least(k.unsubscribed_at, m.unsubscribed_at) END,
    created_at = least(k.created_at, m.created_at)
  WHERE id = k.id;

  v_label := coalesce(nullif(btrim(concat_ws(' ', m.first_name, m.last_name)), ''), m.email, m.phone, 'a contact');
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body, author_user_id)
  VALUES (k.agency_id, k.sub_account_id, k.id,
    'Merged with ' || v_label || coalesce(' (' || nullif(concat_ws(', ', CASE WHEN m.email IS NOT NULL AND m.email IS DISTINCT FROM k.email THEN m.email END, CASE WHEN m.phone IS NOT NULL AND m.phone IS DISTINCT FROM k.phone THEN m.phone END), '') || ')', '') || '.',
    auth.uid());
  PERFORM set_config('app.merging', '', true);
  RETURN k.id;
END; $$;
