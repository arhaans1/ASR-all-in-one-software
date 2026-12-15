-- Several member portals (docs/MULTI-PORTAL.md "In the CRM"): a client account's first portal (id = the account's id)
-- can't be archived, so /learn/<account id>, the account's sessions and links always open. Additive: a trigger.
CREATE FUNCTION app.portal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF new.id = new.sub_account_id AND new.status = 'archived' THEN
    RAISE EXCEPTION 'The first community can''t be archived' USING ERRCODE = 'check_violation';
  END IF;
  RETURN new;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_guard() FROM public;
--> statement-breakpoint
CREATE TRIGGER portal_guard BEFORE INSERT OR UPDATE OF status ON public.portals FOR EACH ROW EXECUTE FUNCTION app.portal_guard();
