ALTER TABLE "notification_preferences" ADD COLUMN "sound" boolean;--> statement-breakpoint
-- The push tick also gets each alert's type and whether the person wants that type's own sound (docs/PUSH.md "Sales and payments").
DROP FUNCTION app.push_due(integer);
--> statement-breakpoint
CREATE FUNCTION app.push_due(p_limit integer)
 RETURNS TABLE(kind text, user_id uuid, title text, body text, link text, tag text, subs jsonb, type text, sound boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_limit int := greatest(1, least(coalesce(p_limit, 100), 500));
BEGIN
  RETURN QUERY
  WITH claimed AS (
    UPDATE public.team_notifications n SET pushed_at = now()
    WHERE n.id IN (
      SELECT x.id FROM public.team_notifications x
      WHERE x.pushed_at IS NULL AND x.kind <> 'conversation_message' AND x.created_at > now() - interval '1 hour'
      ORDER BY x.created_at
      LIMIT v_limit
      FOR UPDATE SKIP LOCKED)
    RETURNING n.*)
  SELECT 'alert'::text, c.user_id, c.title, c.body, c.link, ('alert-' || c.id)::text,
    app.push_targets(c.user_id), c.type, p.sound
  FROM claimed c
  LEFT JOIN public.notification_preferences p ON p.user_id = c.user_id AND p.type = c.type
  WHERE app.has_push_target(c.user_id);

  RETURN QUERY SELECT m.*, NULL::text, NULL::boolean FROM app.conversation_push_claim(v_limit) m;

  -- Old alerts nobody will be pushed (no device then) leave the partial index.
  UPDATE public.team_notifications SET pushed_at = now() WHERE pushed_at IS NULL AND created_at <= now() - interval '1 hour';
END; $function$;

--> statement-breakpoint
REVOKE ALL ON FUNCTION app.push_due(integer) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.push_due(integer) TO app_service;
