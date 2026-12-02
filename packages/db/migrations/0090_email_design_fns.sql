-- Designed (HTML) broadcast emails: admins edit the design of drafts like the other content columns.
GRANT UPDATE (design) ON public.broadcasts TO authenticated;
--> statement-breakpoint
-- The runner reads the designs of the broadcasts it is sending (server only).
CREATE FUNCTION app.broadcast_designs(p_ids uuid[]) RETURNS TABLE (id uuid, design jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT b.id, b.design FROM public.broadcasts b WHERE b.id = ANY (p_ids) AND b.design IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.broadcast_designs(uuid[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.broadcast_designs(uuid[]) TO app_service;
