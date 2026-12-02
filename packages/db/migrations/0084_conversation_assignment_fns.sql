-- Conversation assignment: the assignee must be someone who can work in the sub-account.
CREATE FUNCTION app.check_conversation_assignee() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.assigned_user_id IS NOT NULL AND NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id
     AND NOT app.can_host_for(NEW.sub_account_id, NEW.assigned_user_id) THEN
    RAISE EXCEPTION 'assignee has no access to this account' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.check_conversation_assignee() FROM public;
--> statement-breakpoint
CREATE TRIGGER check_assignee BEFORE INSERT OR UPDATE OF assigned_user_id ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION app.check_conversation_assignee();
