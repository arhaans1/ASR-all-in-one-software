-- Team Chat's "My team" (docs/COMM-HUB.md "My team") is for client accounts only. An internal workspace
-- (sub_accounts.kind 'internal') is the agency's own, so nobody on it has an Agency / My team split: every My team check,
-- list, function, push and ping goes through this one. Chats made while an account was a client one are kept, unread by
-- anyone, and are back if it becomes a client account again. As in 1516, plus the kind; CREATE OR REPLACE keeps its rights.
CREATE OR REPLACE FUNCTION app.comm_account_member(p_sub_account uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.memberships m
      JOIN public.roles r ON r.id = m.role_id AND r.level = 'sub_account'
      JOIN public.sub_accounts s ON s.id = m.sub_account_id AND s.deleted_at IS NULL AND s.kind <> 'internal'
      WHERE m.sub_account_id = p_sub_account AND m.user_id = p_user AND m.status = 'active')
    AND NOT app.comm_team_member_on(p_sub_account, p_user);
$$;
