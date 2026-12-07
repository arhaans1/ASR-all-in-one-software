ALTER TABLE "team_notifications" DROP CONSTRAINT "team_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_kind_check" CHECK ("team_notifications"."kind" in ('whatsapp_qr_unlinked', 'social_post_failed', 'social_approval_requested', 'social_approval_decided', 'note_mention'));--> statement-breakpoint
-- @mentions in internal notes (docs/CONVERSATIONS.md "Mention a teammate in a note"). Called as the person right after
-- they save a note (packages/core/src/note-mentions.ts): only their own note, saved in the last 10 minutes, announced
-- once. Alerts go to the named people who work in the account and can open its conversations, never the writer.
CREATE FUNCTION app.notify_note_mentions(p_message_id uuid, p_users uuid[]) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m public.messages;
  v_by text;
  v_contact text;
  v_link text;
  v_n int;
BEGIN
  SELECT * INTO m FROM public.messages WHERE id = p_message_id;
  IF NOT FOUND OR m.channel <> 'note' OR m.sent_by IS NULL OR m.sent_by IS DISTINCT FROM auth.uid()
     OR m.created_at < now() - interval '10 minutes' OR NOT app.can(m.sub_account_id, 'conversations.view') THEN
    RETURN 0;
  END IF;
  v_link := '/s/' || m.sub_account_id || '/conversations?c=' || m.conversation_id || '#note-' || m.id;
  IF EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.sub_account_id = m.sub_account_id AND n.kind = 'note_mention' AND n.link = v_link) THEN
    RETURN 0;
  END IF;
  SELECT coalesce(nullif(p.full_name, ''), p.email, 'A teammate') INTO v_by FROM public.profiles p WHERE p.id = auth.uid();
  SELECT coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, c.phone, 'a contact') INTO v_contact
  FROM public.conversations cv JOIN public.contacts c ON c.id = cv.contact_id WHERE cv.id = m.conversation_id;
  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT m.agency_id, m.sub_account_id, x.u, 'note_mention', left(coalesce(v_by, 'A teammate') || ' mentioned you in a note', 200),
    left('About ' || coalesce(v_contact, 'a contact') || ': "' || left(m.body, 300) || CASE WHEN char_length(m.body) > 300 THEN '…' ELSE '' END || '"', 2000),
    v_link
  FROM (SELECT DISTINCT u FROM unnest(coalesce(p_users, '{}'::uuid[])) WITH ORDINALITY t(u, i) WHERE i <= 20 AND u IS NOT NULL) x
  WHERE x.u IS DISTINCT FROM auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.memberships mm
      WHERE mm.user_id = x.u AND mm.agency_id = m.agency_id AND mm.status = 'active'
        AND (mm.sub_account_id IS NULL OR mm.sub_account_id = m.sub_account_id)
        AND app.membership_grants(mm.id, 'conversations.view'));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.notify_note_mentions(uuid, uuid[]) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.notify_note_mentions(uuid, uuid[]) TO authenticated;
