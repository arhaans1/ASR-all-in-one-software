-- Website chat: office hours, away message and the button's side (docs/CONVERSATIONS.md "Office hours").
-- The widget's look for signed-out visitors now also carries the account's time zone, the office hours, the away
-- message and the side of the page the button sits on. Same rules as before: only while the widget is on and the
-- account is active (and not archived). The return type changes, so the function is dropped and created again.
DROP FUNCTION IF EXISTS app.chat_widget(uuid);
--> statement-breakpoint
CREATE FUNCTION app.chat_widget(p_channel_id uuid)
 RETURNS TABLE(title text, greeting text, color text, ask_phone boolean, business text, time_zone text, hours jsonb, away_message text, button_side text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT left(coalesce(nullif(m.settings ->> 'title', ''), 'Chat with us'), 60),
    left(coalesce(m.settings ->> 'greeting', ''), 300),
    CASE WHEN (m.settings ->> 'color') ~ '^#[0-9a-fA-F]{6}$' THEN m.settings ->> 'color' ELSE '#2563eb' END,
    coalesce((m.settings ->> 'askPhone')::boolean, false),
    s.name,
    coalesce(nullif(s.timezone, ''), 'Asia/Kolkata'),
    CASE WHEN m.settings ? 'hoursDays' THEN jsonb_build_object(
      'on', m.settings ->> 'hoursOn' = 'true',
      'days', coalesce(to_jsonb(string_to_array(nullif(m.settings ->> 'hoursDays', ''), ',')), '[]'::jsonb),
      'from', m.settings ->> 'hoursFrom',
      'to', m.settings ->> 'hoursTo') END,
    left(coalesce(m.settings ->> 'awayMessage', ''), 300),
    CASE WHEN m.settings ->> 'position' = 'left' THEN 'left' ELSE 'right' END
  FROM public.messaging_channels m JOIN public.sub_accounts s ON s.id = m.sub_account_id
  WHERE m.id = p_channel_id AND m.kind = 'chat' AND coalesce((m.settings ->> 'enabled')::boolean, true) AND s.status = 'active'
    AND app.sub_account_live(s.id);
$function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.chat_widget(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.chat_widget(uuid) TO anon, app_service;
