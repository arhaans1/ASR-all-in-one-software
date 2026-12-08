-- Teams UI (docs/HIERARCHY.md "Teams"): a client account's teams, for the "team" data scope, are set on its Team page.
-- Only people who can work in the account (on its own team or the agency's) can be put on one of its teams, like
-- calendar hosts (app.can_host_for).
ALTER POLICY team_members_write ON public.team_members
  USING (app.can(sub_account_id, 'users.manage_users') OR app.platform_sub_access(sub_account_id))
  WITH CHECK ((app.can(sub_account_id, 'users.manage_users') OR app.platform_sub_access(sub_account_id)) AND app.can_host_for(sub_account_id, user_id));
