-- "Move deal" only moves forward unless turned off (0850's forwardOnly now defaults to on, docs/AUTOMATIONS-MCP.md). Steps
-- saved without the option (before 0850, or template moves that come back from a later stage) are given an explicit
-- false here, so they keep working as they did; only steps added from now on start with it on.
UPDATE public.workflows w SET steps = (
  SELECT jsonb_agg(CASE WHEN s ->> 'type' = 'move_opportunity' AND NOT (s ? 'forwardOnly') THEN s || '{"forwardOnly":false}'::jsonb ELSE s END ORDER BY i)
  FROM jsonb_array_elements(w.steps) WITH ORDINALITY AS t(s, i))
WHERE jsonb_typeof(w.steps) = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(w.steps) s WHERE s ->> 'type' = 'move_opportunity' AND NOT (s ? 'forwardOnly'));
