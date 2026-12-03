-- Forms: a confirmation email to the person who filled the form in (settings.confirmation), sent from
-- the client account's own email (built-in Amazon SES unless the account uses its own SMTP). The tick
-- claims each new response once (confirmed_at) and queues it with app.queue_system_email. Not for
-- disqualified responses, addresses that bounced or complained, or the same person on the same form
-- again within an hour. Only responses from the last 30 minutes, so switching it on doesn't email
-- older ones.

CREATE INDEX form_submissions_confirm_idx ON public.form_submissions (created_at) WHERE confirmed_at IS NULL;
--> statement-breakpoint
CREATE FUNCTION app.form_confirmations_due(p_limit int)
RETURNS TABLE (submission_id uuid, sub_account_id uuid, form_id uuid, form_name text, account_name text, contact_id uuid,
  email text, first_name text, last_name text, answers jsonb, subject text, body text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH claimed AS (
    UPDATE public.form_submissions s SET confirmed_at = now()
    WHERE s.id IN (
      SELECT x.id FROM public.form_submissions x JOIN public.forms f ON f.id = x.form_id
      WHERE x.confirmed_at IS NULL AND x.created_at > now() - interval '30 minutes'
        AND f.settings -> 'confirmation' ->> 'enabled' = 'true'
      ORDER BY x.created_at
      LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
      FOR UPDATE OF x SKIP LOCKED)
    RETURNING s.*)
  SELECT c.id, c.sub_account_id, c.form_id, f.name, sa.name, c.contact_id, ct.email, ct.first_name, ct.last_name, c.answers,
    f.settings -> 'confirmation' ->> 'subject', f.settings -> 'confirmation' ->> 'body'
  FROM claimed c
  JOIN public.forms f ON f.id = c.form_id
  JOIN public.sub_accounts sa ON sa.id = c.sub_account_id
  JOIN public.contacts ct ON ct.id = c.contact_id AND ct.sub_account_id = c.sub_account_id
  WHERE NOT c.disqualified
    AND coalesce(ct.email, '') <> '' AND ct.email_status = 'ok'
    AND coalesce(f.settings -> 'confirmation' ->> 'subject', '') <> ''
    AND coalesce(f.settings -> 'confirmation' ->> 'body', '') <> ''
    -- One per person per form an hour: earlier ones (this statement sees the table before the claim)
    -- and earlier ones in this same batch.
    AND NOT EXISTS (SELECT 1 FROM public.form_submissions o
      WHERE o.form_id = c.form_id AND o.contact_id = c.contact_id AND o.id <> c.id AND NOT o.disqualified
        AND o.confirmed_at > now() - interval '1 hour')
    AND NOT EXISTS (SELECT 1 FROM claimed o
      WHERE o.form_id = c.form_id AND o.contact_id = c.contact_id AND NOT o.disqualified
        AND (o.created_at, o.id) < (c.created_at, c.id));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.form_confirmations_due(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.form_confirmations_due(int) TO app_service;
