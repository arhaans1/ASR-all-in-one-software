-- Bold, italic, underline and strikethrough in chat messages (docs/COMM-HUB.md "Formatting"). The body stays plain text; where
-- it's formatted is kept next to it. Null (every message until now): plain. Nothing existing is changed.
ALTER TABLE "comm_messages" ADD COLUMN "body_format" jsonb;--> statement-breakpoint
ALTER TABLE "comm_messages" ADD CONSTRAINT "comm_messages_format_check" CHECK ("comm_messages"."body_format" is null or jsonb_typeof("comm_messages"."body_format") = 'array');--> statement-breakpoint
-- Only ranges of the text ({s, e, k}, k one of b, i, u, s), nothing else that was sent. Positions are JavaScript's, where an
-- emoji counts as two: at most twice the characters.
CREATE FUNCTION app.comm_clean_format(p_format jsonb, p_body text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_agg(jsonb_build_object('s', x.s, 'e', x.e, 'k', x.k) ORDER BY x.n)
  FROM (
    SELECT t.n, (t.v->>'s')::int AS s, (t.v->>'e')::int AS e, t.v->>'k' AS k
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_format) = 'array' THEN p_format ELSE '[]'::jsonb END) WITH ORDINALITY AS t(v, n)
    WHERE t.n <= 500 AND t.v->>'s' ~ '^[0-9]{1,5}$' AND t.v->>'e' ~ '^[0-9]{1,5}$' AND t.v->>'k' IN ('b', 'i', 'u', 's')
  ) x
  WHERE x.s < x.e AND x.e <= 2 * length(p_body);
$$;
--> statement-breakpoint
-- A text changed or deleted without saying where it's formatted (an older open page, a delete) is plain: the old places
-- mean nothing in the new text.
CREATE FUNCTION app.comm_format_reset() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.body_format IS NOT DISTINCT FROM OLD.body_format THEN NEW.body_format := NULL; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_messages_format_reset BEFORE UPDATE OF body ON public.comm_messages
FOR EACH ROW WHEN (OLD.body_format IS NOT NULL AND NEW.body IS DISTINCT FROM OLD.body) EXECUTE FUNCTION app.comm_format_reset();
--> statement-breakpoint
-- app.comm_post_message, which decides who may post, and then the formatting of the message it made.
CREATE FUNCTION app.comm_post_formatted(p_topic uuid, p_body text, p_parent uuid, p_also_in_topic boolean, p_mentions uuid[], p_files jsonb, p_reply_to uuid, p_format jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  v_id := app.comm_post_message(p_topic, p_body, p_parent, p_also_in_topic, p_mentions, p_files, p_reply_to);
  UPDATE public.comm_messages SET body_format = app.comm_clean_format(p_format, body) WHERE id = v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- app.comm_edit_message (your own messages only), and then the formatting. A change of formatting alone is an edit too.
CREATE FUNCTION app.comm_edit_formatted(p_message uuid, p_body text, p_format jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.comm_edit_message(p_message, p_body);
  UPDATE public.comm_messages m SET body_format = f.v, edited_at = now()
  FROM (SELECT app.comm_clean_format(p_format, x.body) AS v FROM public.comm_messages x WHERE x.id = p_message) f
  WHERE m.id = p_message AND m.body_format IS DISTINCT FROM f.v;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_clean_format(jsonb, text), app.comm_format_reset(), app.comm_post_formatted(uuid, text, uuid, boolean, uuid[], jsonb, uuid, jsonb),
  app.comm_edit_formatted(uuid, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_post_formatted(uuid, text, uuid, boolean, uuid[], jsonb, uuid, jsonb), app.comm_edit_formatted(uuid, text, jsonb) TO authenticated;
