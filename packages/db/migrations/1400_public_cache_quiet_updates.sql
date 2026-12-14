-- Live pages' edge cache (docs/FUNNELS.md "Speed (edge cache)"): bookkeeping updates no longer refresh an account's pages.
-- A custom domain's background check (app.set_custom_domain_check: status_detail, verification, checked_at) and a
-- booking's reminders, calendar sync and meeting details change nothing a visitor sees, but each one marked the
-- account's whole site for a refresh. Inserts, deletes and every other change still do.
DROP TRIGGER public_cache ON public.domains;
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR DELETE ON public.domains FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache_update AFTER UPDATE ON public.domains FOR EACH ROW
WHEN ((to_jsonb(OLD) - ARRAY['status_detail', 'verification', 'checked_at', 'updated_at']) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['status_detail', 'verification', 'checked_at', 'updated_at']))
EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
-- Booking pages show busy times: a new, moved, cancelled or reassigned booking still refreshes them.
DROP TRIGGER public_cache ON public.appointments;
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR DELETE ON public.appointments FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache_update AFTER UPDATE ON public.appointments FOR EACH ROW
WHEN ((to_jsonb(OLD) - ARRAY['reminders_sent', 'external_checked_at', 'external_event_id', 'meeting_url', 'meeting_provider', 'meeting_external_id', 'tracking', 'answers', 'notes', 'after_url', 'origin', 'cancel_reason', 'source', 'updated_at'])
  IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['reminders_sent', 'external_checked_at', 'external_event_id', 'meeting_url', 'meeting_provider', 'meeting_external_id', 'tracking', 'answers', 'notes', 'after_url', 'origin', 'cancel_reason', 'source', 'updated_at']))
EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
