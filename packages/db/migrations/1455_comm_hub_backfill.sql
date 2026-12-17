-- Communication Hub (docs/COMM-HUB.md): every agency's Internal Team chat and every live client account's chat, each
-- with its # General topic. New ones are made by the triggers in 1454; this fills in the ones that already exist.
-- Safe to run again: both helpers return the chat that's already there. The old Team chat messages
-- (team_chat_messages) stay where they are and aren't copied.
SELECT app.comm_team_conversation(a.id) FROM public.agencies a;
--> statement-breakpoint
SELECT app.comm_client_conversation(s.id) FROM public.sub_accounts s WHERE s.deleted_at IS NULL;
