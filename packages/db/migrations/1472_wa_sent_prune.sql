-- WhatsApp (QR): the worker keeps each message it sends (encrypted, in whatsapp_qr_auth under "sent-msg-<id>") so it
-- can send it again when the recipient's phone asks (a retry receipt, often addressed by the person's private "@lid"
-- id). Without it the phone shows "Waiting for this message" for good. They're only needed for a few days.

-- Pruning these copies isn't worth an audit row each; removing login keys (logging out) still is.
DROP TRIGGER audit ON public.whatsapp_qr_auth;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.whatsapp_qr_auth FOR EACH ROW WHEN (OLD.key NOT LIKE 'sent-msg-%') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- Removes sent-message copies older than p_days (1–90) on every QR channel; returns how many went.
CREATE FUNCTION app.wa_sent_prune(p_days integer) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE n integer;
BEGIN
  IF p_days IS NULL OR p_days < 1 OR p_days > 90 THEN RAISE EXCEPTION 'p_days must be 1–90'; END IF;
  DELETE FROM public.whatsapp_qr_auth WHERE key LIKE 'sent-msg-%' AND updated_at < now() - make_interval(days => p_days);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.wa_sent_prune(integer) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.wa_sent_prune(integer) TO app_service;
