-- Reminders to sign (docs/DOCUMENTS.md "Reminders to sign"): the jobs tick emails whoever hasn't answered a proposal,
-- estimate or contract yet (the client on the main link, and each other signer on their own), every few days, a few
-- times, from the account's own email. Each reminder is a row, so it's sent once.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.billing_document_sign_reminders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.billing_document_sign_reminders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Payments users see which reminders went; only the tick (app_service) adds them.
CREATE POLICY billing_document_sign_reminders_select ON public.billing_document_sign_reminders FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
REVOKE ALL ON public.billing_document_sign_reminders FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.billing_document_sign_reminders FROM authenticated;
--> statement-breakpoint

-- The reminders to send now: proposals, estimates and contracts that are out (sent or viewed) with reminders on, in
-- active accounts that turned them on, from 9 am in the account's time zone, not past their date (contracts have none).
-- People: the client while they haven't answered (or signed, with more signers), and each other signer who hasn't
-- signed (once the client has picked their items, when there are items to pick), with an email. A person's next
-- reminder is due `every` days after the document went out (or after their last reminder this round), up to `max`.
CREATE FUNCTION app.document_sign_reminders_due(p_limit int)
RETURNS TABLE (id uuid, sub_account_id uuid, signer_id uuid, contact_id uuid, email text, first_name text, kind text,
  number text, requires_signature boolean, due_date date, round timestamptz, n int, business text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH docs AS (
    SELECT d.id, d.sub_account_id, d.contact_id, d.kind, d.number, d.requires_signature, d.due_date, d.sent_at, d.signature,
      s.name AS business, bs.sign_reminder_every AS every, bs.sign_reminder_max AS max_n,
      coalesce(nullif(s.timezone, ''), 'Asia/Kolkata') AS tz,
      EXISTS (SELECT 1 FROM jsonb_array_elements(d.lines) x WHERE x ? 'optional' OR x ? 'qtyEditable') AS picks
    FROM public.billing_documents d
    JOIN public.billing_settings bs ON bs.sub_account_id = d.sub_account_id AND bs.sign_reminders_enabled
    JOIN public.sub_accounts s ON s.id = d.sub_account_id AND s.status = 'active'
    WHERE d.kind <> 'invoice' AND d.status IN ('sent', 'viewed') AND d.reminders AND d.sent_at IS NOT NULL
  ), people AS (
    -- The client: until they've answered.
    SELECT d.*, NULL::uuid AS signer_id, d.contact_id AS person FROM docs d WHERE d.contact_id IS NOT NULL AND d.signature IS NULL
    UNION ALL
    -- Other signers: until they've signed, once the client has picked their items.
    SELECT d.*, g.id, g.contact_id FROM docs d
    JOIN public.billing_document_signers g ON g.document_id = d.id AND g.signed_at IS NULL AND g.contact_id IS NOT NULL
    WHERE d.requires_signature AND (NOT d.picks OR d.signature IS NOT NULL)
  )
  SELECT p.id, p.sub_account_id, p.signer_id, p.person, c.email, c.first_name, p.kind, p.number, p.requires_signature,
    p.due_date, p.sent_at, r.sent + 1, p.business
  FROM people p
  JOIN public.contacts c ON c.id = p.person AND coalesce(c.email, '') <> ''
  CROSS JOIN LATERAL (SELECT now() AT TIME ZONE p.tz AS ts) l
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS sent, max(x.sent_at) AS last_at FROM public.billing_document_sign_reminders x
    WHERE x.document_id = p.id AND x.signer_id IS NOT DISTINCT FROM p.signer_id AND x.round = p.sent_at
  ) r
  WHERE r.sent < p.max_n AND extract(hour FROM l.ts) >= 9
    AND (p.due_date IS NULL OR p.kind = 'contract' OR p.due_date >= l.ts::date)
    AND l.ts::date >= (coalesce(r.last_at, p.sent_at) AT TIME ZONE p.tz)::date + p.every
  ORDER BY p.sent_at, p.id, p.signer_id NULLS FIRST
  LIMIT least(greatest(p_limit, 1), 200);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_sign_reminders_due(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_sign_reminders_due(int) TO app_service;
--> statement-breakpoint

-- Records a reminder before it's sent; false when it was already sent (another tick got there first) or the document
-- has moved on (answered, sent again, or the person signed).
CREATE FUNCTION app.document_sign_reminder_claim(p_id uuid, p_signer_id uuid, p_round timestamptz, p_n int) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH ins AS (
    INSERT INTO public.billing_document_sign_reminders (agency_id, sub_account_id, document_id, signer_id, round, n)
    SELECT d.agency_id, d.sub_account_id, d.id, p_signer_id, p_round, p_n FROM public.billing_documents d
    WHERE d.id = p_id AND d.status IN ('sent', 'viewed') AND d.sent_at = p_round
      AND CASE WHEN p_signer_id IS NULL THEN d.signature IS NULL
        ELSE EXISTS (SELECT 1 FROM public.billing_document_signers g WHERE g.id = p_signer_id AND g.document_id = d.id AND g.signed_at IS NULL) END
    ON CONFLICT ON CONSTRAINT billing_document_sign_reminders_key DO NOTHING
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM ins);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_sign_reminder_claim(uuid, uuid, timestamptz, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_sign_reminder_claim(uuid, uuid, timestamptz, int) TO app_service;
