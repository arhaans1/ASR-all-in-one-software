-- AI generator jobs that pause at the run's deadline (docs/AI-GENERATORS.md "Runs, pauses and retries").
-- A pause isn't a failed attempt: only runs that crash (left "running") count towards the 8 attempts.
CREATE OR REPLACE FUNCTION app.ai_job_requeue(p_job_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.ai_jobs SET status = 'queued', attempts = greatest(attempts - 1, 0) WHERE id = p_job_id AND status = 'running';
$$;
--> statement-breakpoint

-- The runner's claim, skipping jobs this run already paused (they wait for the next run, with a full time budget).
CREATE FUNCTION app.ai_jobs_claim(p_limit int, p_skip uuid[]) RETURNS SETOF public.ai_jobs
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  UPDATE public.ai_jobs j SET
    state = j.state || jsonb_build_object('mode', CASE WHEN j.status = 'revising' THEN 'revise' WHEN coalesce(j.state ->> 'mode', 'done') = 'done' THEN 'run' ELSE j.state ->> 'mode' END),
    status = 'running', attempts = j.attempts + 1, started_at = coalesce(j.started_at, now()), run_after = NULL
  WHERE j.id IN (
    SELECT x.id FROM public.ai_jobs x
    WHERE (x.status IN ('queued', 'revising') OR (x.status = 'running' AND x.updated_at < now() - interval '15 minutes'))
      AND x.attempts < 8 AND (x.run_after IS NULL OR x.run_after <= now())
      AND NOT (x.id = ANY (coalesce(p_skip, '{}'::uuid[])))
    ORDER BY x.updated_at LIMIT greatest(1, least(coalesce(p_limit, 2), 10))
    FOR UPDATE SKIP LOCKED)
  RETURNING j.*;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.ai_jobs_claim(int, uuid[]) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.ai_jobs_claim(int, uuid[]) TO app_service;
--> statement-breakpoint

-- Retry a stuck job (it used all 8 attempts): back in the queue with its progress kept.
CREATE FUNCTION app.retry_ai_job(p_job_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND OR NOT app.studio_can(j.sub_account_id, 'project_studio.generate') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF j.attempts < 8 OR NOT (j.status IN ('queued', 'revising') OR (j.status = 'running' AND j.updated_at < now() - interval '15 minutes')) THEN
    RAISE EXCEPTION 'this job isn''t stuck' USING ERRCODE = '22023';
  END IF;
  PERFORM app.ai_check_budget(j.sub_account_id);
  UPDATE public.ai_jobs SET status = CASE WHEN j.status = 'revising' THEN 'revising' ELSE 'queued' END, attempts = 0, run_after = NULL, error = NULL
  WHERE id = j.id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.retry_ai_job(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.retry_ai_job(uuid) TO authenticated;
