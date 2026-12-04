-- Amazon SES tenants per client account (AWS_SES_TENANTS=on). Each client account sends through its own
-- SES tenant, so AWS watches its reputation separately and can pause one account without touching the
-- others. The server creates the tenant on first send and associates the identity and configuration set
-- that send uses; these remember what is already associated so it only calls SES when something is new.

-- What the server already set up for this account (server only).
CREATE FUNCTION app.email_tenant_state(p_sub_account_id uuid) RETURNS TABLE (tenant text, resources text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT e.ses_tenant, e.ses_tenant_resources FROM public.email_settings e WHERE e.sub_account_id = p_sub_account_id;
$$;
--> statement-breakpoint

-- Records the tenant and newly associated resources (added to the ones already there). A null tenant
-- forgets everything, so the next send sets the tenant up again (after SES refused it).
CREATE FUNCTION app.email_tenant_record(p_sub_account_id uuid, p_tenant text, p_resources text[]) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.email_settings e SET
    ses_tenant = p_tenant,
    ses_tenant_resources = CASE
      WHEN p_tenant IS NULL THEN '{}'::text[]
      WHEN e.ses_tenant IS DISTINCT FROM p_tenant THEN ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_resources, '{}')) x WHERE x <> '' ORDER BY 1)
      ELSE ARRAY(SELECT DISTINCT x FROM unnest(e.ses_tenant_resources || coalesce(p_resources, '{}')) x WHERE x <> '' ORDER BY 1)
    END
  WHERE e.sub_account_id = p_sub_account_id;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.email_tenant_state(uuid), app.email_tenant_record(uuid, text, text[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.email_tenant_state(uuid), app.email_tenant_record(uuid, text, text[]) TO app_service;
