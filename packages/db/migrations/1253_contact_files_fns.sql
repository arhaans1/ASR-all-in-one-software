-- Files on a contact (docs/CONTACTS.md "Files"). Additive: rules for contact_files (1252), a private Storage bucket
-- "contact-files", contact merges keeping the duplicate's files, and the jobs tick's orphan sweep for files no row lists.
-- Same access as the contact's notes and calls: the Contacts module and the person's data scope; adding and removing
-- files also needs contacts.edit.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.contact_files FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.contact_files ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.contact_files FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON public.contact_files TO authenticated;
--> statement-breakpoint
CREATE POLICY contact_files_select ON public.contact_files FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.contact_in_scope(sub_account_id, contact_id));
--> statement-breakpoint
-- Added in the person's own name, only into the contact's own folder of the account.
CREATE POLICY contact_files_insert ON public.contact_files FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit')
    AND app.contact_in_scope(sub_account_id, contact_id) AND uploaded_by = (select auth.uid())
    AND starts_with(path, sub_account_id::text || '/' || contact_id::text || '/') AND position('..' in path) = 0);
--> statement-breakpoint
CREATE POLICY contact_files_delete ON public.contact_files FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit') AND app.contact_in_scope(sub_account_id, contact_id));
--> statement-breakpoint
-- The contact a contact-files path belongs to ("<sub_account_id>/<contact_id>/..."), if it is one of that account's.
CREATE FUNCTION app.contact_file_path_contact(p_name text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id FROM public.contacts c
   WHERE split_part(p_name, '/', 2) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND c.id = split_part(p_name, '/', 2)::uuid
     AND c.sub_account_id = app.attachment_path_sub(p_name)
     AND app.has_module(c.sub_account_id, 'contacts');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contact_file_path_contact(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.contact_file_path_contact(text) TO authenticated;
--> statement-breakpoint
-- Whether the person can see a contact_files row for this path (their own RLS: invoker). Files stay where they were
-- uploaded when contacts are merged, so reads follow the row, not the folder.
CREATE FUNCTION app.contact_file_listed(p_name text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.contact_files f WHERE f.path = p_name);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contact_file_listed(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.contact_file_listed(text) TO authenticated;
--> statement-breakpoint
-- Private, 25 MB a file, the same types as Conversations' attachments (no HTML, SVG or scripts). The team uploads
-- straight from the browser to a one-time address made with their own session (insert rule below), and the app
-- records the file with the size and type Storage reports. Reads go through short-lived signed links: files a person's
-- own read of contact_files lists, or files in the folder of a contact they can see (to check an upload before it's
-- recorded). Removing a file needs contacts.edit on its contact's folder; a merged contact's leftovers are swept.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping contact-files bucket';
    RETURN;
  END IF;

  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('contact-files', 'contact-files', false, 26214400, ARRAY[
    'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic',
    'application/pdf', 'text/plain', 'text/csv',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip', 'audio/mpeg', 'audio/ogg', 'video/mp4'])
  ON CONFLICT (id) DO NOTHING;

  CREATE POLICY contact_files_objects_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'contact-files' AND (app.contact_file_listed(name)
      OR (app.contact_file_path_contact(name) IS NOT NULL AND app.has_module(app.attachment_path_sub(name), 'contacts')
        AND app.contact_in_scope(app.attachment_path_sub(name), app.contact_file_path_contact(name)))));
  CREATE POLICY contact_files_objects_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'contact-files' AND app.contact_file_path_contact(name) IS NOT NULL
      AND app.has_module(app.attachment_path_sub(name), 'contacts') AND app.can(app.attachment_path_sub(name), 'contacts.edit')
      AND app.contact_in_scope(app.attachment_path_sub(name), app.contact_file_path_contact(name)));
  CREATE POLICY contact_files_objects_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'contact-files' AND app.contact_file_path_contact(name) IS NOT NULL AND app.has_module(app.attachment_path_sub(name), 'contacts')
      AND app.can(app.attachment_path_sub(name), 'contacts.edit')
      AND app.contact_in_scope(app.attachment_path_sub(name), app.contact_file_path_contact(name)));
END;
$$;
--> statement-breakpoint
-- 1203's, plus contact files that no contact_files row lists (an upload never recorded, a deleted contact or account),
-- a day after they were stored. Only app_service.
CREATE OR REPLACE FUNCTION app.orphan_storage_files(p_limit integer) RETURNS TABLE(bucket_id text, name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  SELECT q.bucket_id, q.name FROM (
    (SELECT o.bucket_id::text AS bucket_id, o.name::text AS name, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id IN ('media', 'library', 'attachments', 'docs', 'doc-images', 'branding')
        AND o.created_at < now() - interval '1 hour'
        AND split_part(o.name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = split_part(o.name, '/', 1)::uuid)
        AND NOT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = split_part(o.name, '/', 1)::uuid))
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'assignment-files'
        AND o.created_at < now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM public.assignment_submissions s WHERE s.files @> jsonb_build_array(jsonb_build_object('path', o.name::text))))
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'form-files'
        AND o.created_at < now() - interval '1 day'
        AND (split_part(o.name, '/', 2) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          OR NOT EXISTS (SELECT 1 FROM public.form_submissions s
                          WHERE s.form_id = split_part(o.name, '/', 2)::uuid
                            AND (s.answers @> jsonb_build_array(jsonb_build_object('file', jsonb_build_object('path', o.name::text)))
                              OR s.answers @> jsonb_build_array(jsonb_build_object('files', jsonb_build_array(jsonb_build_object('path', o.name::text))))))))
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'contact-files'
        AND o.created_at < now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM public.contact_files f WHERE f.path = o.name::text))
  ) q
  ORDER BY q.created_at
  LIMIT least(greatest(coalesce(p_limit, 100), 1), 1000);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.orphan_storage_files(integer) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.orphan_storage_files(integer) TO app_service;
--> statement-breakpoint
-- A merge moves the duplicate's files to the kept contact too (1154's, plus contact_files). Their Storage paths stay
-- in the duplicate's folder; reads go by the row, which now belongs to the kept contact.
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
  UPDATE public.contact_calls SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.contact_files SET contact_id = k.id WHERE contact_id = m.id;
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
  UPDATE public.social_identities SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.social_comments SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.social_leads SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.billing_documents SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.lesson_comments SET author_contact_id = k.id WHERE author_contact_id = m.id;
  UPDATE public.reputation_requests SET contact_id = k.id WHERE contact_id = m.id;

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
  UPDATE public.community_comment_likes l SET contact_id = k.id WHERE l.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_comment_likes x WHERE x.comment_id = l.comment_id AND x.contact_id = k.id);
  DELETE FROM public.community_comment_likes WHERE contact_id = m.id;
  UPDATE public.community_post_follows f SET contact_id = k.id WHERE f.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_post_follows x WHERE x.post_id = f.post_id AND x.contact_id = k.id);
  DELETE FROM public.community_post_follows WHERE contact_id = m.id;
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
  UPDATE public.custom_object_record_contacts l SET contact_id = k.id WHERE l.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.custom_object_record_contacts x WHERE x.record_id = l.record_id AND x.contact_id = k.id);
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
    dnd_channels = ARRAY(SELECT DISTINCT x FROM unnest(k.dnd_channels || m.dnd_channels) x ORDER BY x),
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
