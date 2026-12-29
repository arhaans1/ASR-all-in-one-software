-- As it was (1531), but only people on the client account's own team (sub_account_members) are told about its contacts'
-- messages. Before, an agency owner or admin who isn't on that team still got them when they were a lead's owner or
-- assignee (someone who adds a contact owns it). The trigger and app.conversation_push_claim both ask this function;
-- the agency's own alerts (Client Hub, tickets, onboarding) don't use it.
CREATE OR REPLACE FUNCTION app.conversation_alert_recipients(p_conversation uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT DISTINCT m.user_id
  FROM public.conversations cv
  JOIN public.sub_accounts s ON s.id = cv.sub_account_id AND s.status = 'active' AND s.deleted_at IS NULL
  JOIN public.agencies ag ON ag.id = s.agency_id AND ag.deleted_at IS NULL AND (ag.billing_paused_at IS NULL OR ag.billing_paused_at > now())
  CROSS JOIN LATERAL (SELECT array_append(coalesce(app.contact_users(cv.contact_id), '{}'::uuid[]), cv.assigned_user_id) AS ids) assigned
  JOIN public.memberships m ON m.agency_id = s.agency_id AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = s.id)
  JOIN public.roles r ON r.id = m.role_id
  WHERE cv.id = p_conversation
    AND (m.user_id = ANY (assigned.ids) OR (m.sub_account_id = s.id AND r.key = 'sub_owner' AND m.data_scope = 'all'))
    -- On this very account's team: agency-wide access, or an agency role here, isn't enough.
    AND EXISTS (SELECT 1 FROM public.sub_account_members sm WHERE sm.sub_account_id = s.id AND sm.user_id = m.user_id)
    -- The client's own people: not while the account is paused, or locked for onboarding.
    AND (m.sub_account_id IS NULL OR (coalesce(s.billing_paused_at > now(), true)
      AND NOT (s.onboarding_lock = 'locked' AND s.kind = 'client' AND s.management = 'managed')))
    AND app.key_features_enabled(s.id, 'conversations.view', 'conversations')
    AND app.membership_grants(m.id, 'conversations.view')
    AND NOT app.client_hidden_from(s.id, m.user_id);
$$;
