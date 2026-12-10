-- Warming the edge cache after every deploy (docs/FUNNELS.md "Speed"): a new deployment starts with an empty cache, so the
-- first tick on it claims the deployment here (once, whichever instance gets there first) and asks every live page once.
-- A single row, not tenant data: nobody can read it; only app_service's functions touch it.
CREATE TABLE app.deploy_warm (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  deployment text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE app.deploy_warm ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON app.deploy_warm FROM public, anon, authenticated;
--> statement-breakpoint

-- True only for the first call with a deployment that isn't the one claimed last.
CREATE FUNCTION app.deploy_warm_claim(p_deployment text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH up AS (
    INSERT INTO app.deploy_warm (id, deployment) VALUES (1, left(p_deployment, 200))
    ON CONFLICT (id) DO UPDATE SET deployment = excluded.deployment, claimed_at = now()
      WHERE app.deploy_warm.deployment IS DISTINCT FROM excluded.deployment
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM up);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.deploy_warm_claim(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.deploy_warm_claim(text) TO app_service;
--> statement-breakpoint

-- Every client account's live addresses (verified domains and their published pages), newest first.
CREATE FUNCTION app.public_warm_all(p_limit int DEFAULT 500)
RETURNS TABLE (hostname text, slug text, home boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.hostname, p.slug, p.id IS NOT DISTINCT FROM d.home_page_id
  FROM public.domains d
  JOIN public.pages p ON p.sub_account_id = d.sub_account_id AND p.published_content IS NOT NULL
  WHERE d.status = 'active' AND app.sub_account_live(d.sub_account_id)
  ORDER BY p.published_at DESC NULLS LAST, d.hostname, p.slug
  LIMIT greatest(1, least(p_limit, 2000));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.public_warm_all(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.public_warm_all(int) TO app_service;
