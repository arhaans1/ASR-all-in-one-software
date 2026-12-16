-- Accounts the agency manages (sub_accounts.management = 'managed'): only the agency connects Meta and links ad
-- accounts (docs/META_ADS.md "Managed accounts"). The client's own people (owner, admins, members) can't change the
-- account's Meta connection, its linked ad accounts or their settings; the agency's owners and people with "Connect Meta
-- and link ad accounts" (app.can_agency_meta) can. Self-managed accounts keep what they had: their admins, or the agency.
-- Nothing is deleted: a client's existing connection stays and keeps reporting until the agency disconnects it.
CREATE FUNCTION app.can_client_meta(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT app.can_agency_meta(s.agency_id) OR (s.management = 'self' AND app.can_manage_sub_account(s.id))
    FROM public.sub_accounts s WHERE s.id = p_sub_account_id), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.can_client_meta(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_client_meta(uuid) TO authenticated;
--> statement-breakpoint
ALTER POLICY meta_ad_accounts_write ON public.meta_ad_accounts
  USING (app.can_client_meta(sub_account_id)) WITH CHECK (app.can_client_meta(sub_account_id));
--> statement-breakpoint
ALTER POLICY meta_ad_links_write ON public.meta_ad_links
  USING (app.can_client_meta(sub_account_id)) WITH CHECK (app.can_client_meta(sub_account_id));
