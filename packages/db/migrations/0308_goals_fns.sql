-- Goals (docs/GOALS.md): targets for a client account, e.g. "₹5,00,000 revenue this month". Progress is counted from
-- the account's own data by @asr/core goals as the viewer (row-level security), so nothing is stored but the target.

-- ── Goals ─────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.goals FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.goals FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.goals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.goals FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.goals TO authenticated;
--> statement-breakpoint
-- Everyone with Reporting sees them; admins (who also have Reporting) set them.
CREATE POLICY goals_select ON public.goals FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'reporting'));
--> statement-breakpoint
CREATE POLICY goals_write ON public.goals FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id) AND app.has_module(sub_account_id, 'reporting'))
  WITH CHECK (app.can_manage_sub_account(sub_account_id) AND app.has_module(sub_account_id, 'reporting'));
--> statement-breakpoint

-- ── When a deal was won ───────────────────────────────────────────────────────────────────────────────────────────
-- Deals already won: their last change is the best guess of when. Filled in before the trigger below exists, with
-- the opportunities' updated_at and audit triggers paused so nothing else about them changes.
ALTER TABLE public.opportunities DISABLE TRIGGER set_updated_at;
--> statement-breakpoint
ALTER TABLE public.opportunities DISABLE TRIGGER audit;
--> statement-breakpoint
UPDATE public.opportunities SET won_at = updated_at WHERE status = 'won' AND won_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.opportunities ENABLE TRIGGER set_updated_at;
--> statement-breakpoint
ALTER TABLE public.opportunities ENABLE TRIGGER audit;
--> statement-breakpoint
-- From now on "deals won" goals count deals by the time they were marked won, whoever marks them (the board,
-- automations, MCP). Losing or reopening a deal clears it; marking it won again starts a new time.
CREATE FUNCTION app.opportunity_won_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.status <> 'won' THEN
    NEW.won_at := NULL;
  ELSIF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'won' THEN
    NEW.won_at := now();
  ELSE
    NEW.won_at := coalesce(OLD.won_at, now());
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.opportunity_won_at() FROM public;
--> statement-breakpoint
CREATE TRIGGER opportunity_won_at BEFORE INSERT OR UPDATE OF status, won_at ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION app.opportunity_won_at();
