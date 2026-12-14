-- Speed: the permission and access helpers plan their queries once per database connection instead of on every call
-- (docs/ARCHITECTURE.md "Generic plans for the access helpers"). PL/pgSQL keeps a query's plan, but with the default
-- plan_cache_mode it re-plans a query with parameters for each call when it guesses a custom plan is better. In
-- production that made app.my_permissions (run by every page's access check) spend about half its time planning: 4.0 ms
-- a call, 1.9 ms with a generic plan. These tables are small lookups by key, so the generic plan is the same plan.
-- Additive: only a per-function setting (ALTER FUNCTION ... RESET plan_cache_mode undoes it). A later
-- CREATE OR REPLACE FUNCTION of one of these must keep the SET (packages/db/test/access-plans.test.ts checks).
ALTER FUNCTION app.my_permissions(uuid) SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION app.sub_account_feature_states(uuid) SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION app.can_uncached(uuid, text) SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION app.data_scope_uncached(uuid) SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION app.can_agency(uuid, text) SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION app.can_access_sub_account(uuid) SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION app.platform_sub_access_uncached(uuid) SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION app.has_sub_account_in_agency(uuid) SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION app.is_sub_account_member(uuid) SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION app.is_agency_member(uuid) SET plan_cache_mode = force_generic_plan;
