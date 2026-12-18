-- Communication Hub (docs/COMM-HUB.md "Moving a message"): the note a move leaves in the old topic ("Arhaan moved a
-- message to #Ads", kind 'system') is for the agency's team only. Until now only the app's reads left it out for
-- clients; now row-level security does too, so a client's own session can't read it by any route.
DROP POLICY comm_messages_select ON public.comm_messages;
--> statement-breakpoint
CREATE POLICY comm_messages_select ON public.comm_messages FOR SELECT TO authenticated
  USING (app.comm_can_read_conversation(conversation_id) AND (kind = 'user' OR app.comm_is_operator(conversation_id)));
