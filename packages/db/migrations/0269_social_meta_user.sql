ALTER TABLE "social_accounts" ADD COLUMN "meta_user_id" text;--> statement-breakpoint
CREATE INDEX "social_accounts_meta_user_idx" ON "social_accounts" USING btree ("meta_user_id");--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_meta_user_check" CHECK ("social_accounts"."meta_user_id" is null or "social_accounts"."meta_user_id" ~ '^[0-9]{1,40}$');--> statement-breakpoint
-- Meta data deletion / deauthorize callbacks (docs/SOCIAL.md "Data deletion"): the Facebook user who connected an account
-- is saved when connecting (people may write it, never read it), and the server disconnects that user's accounts when
-- Meta reports they removed the app or asked for their data to be deleted.
GRANT UPDATE (meta_user_id) ON public.social_accounts TO authenticated;
--> statement-breakpoint
-- Deletes the accounts (and with them their sealed Page tokens, queued posts, and comment / DM links) that this
-- app-scoped Facebook user connected, in every client account. Returns how many were removed.
CREATE FUNCTION app.social_meta_user_disconnect(p_user_id text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE n int;
BEGIN
  IF p_user_id IS NULL OR p_user_id !~ '^[0-9]{1,40}$' THEN RETURN 0; END IF;
  DELETE FROM public.social_accounts WHERE meta_user_id = p_user_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_meta_user_disconnect(text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.social_meta_user_disconnect(text) TO app_service;
