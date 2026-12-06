# Building a client's funnel through MCP

AI apps connected to the MCP endpoint (`/api/mcp`) can set up a client account end to end, without anyone
clicking through the app. This page lists the setup tools (pipelines, calendars, courses, products,
payments, domains, media). Automations and WhatsApp templates are in `AUTOMATIONS-MCP.md`.

## Rules every tool follows

- **Same access as the app.** Every tool runs as the signed-in person (OAuth) through `withUser`, so
  row-level security applies. A tool checks the same module and level the app's page checks
  (`requireModuleAccess` in `apps/web/src/lib/mcp/access.ts`, which mirrors `requireModule`): the module
  must be in the client account's plan and turned on for the person, and admin-only screens need an admin
  (agency owner, staff, or a client account admin).
- **Audit-logged.** Changes go through the tenant tables' `audit` trigger with the person as the actor,
  the same as a change made in the app.
- **Inputs are checked** with zod, then by the same core functions the app uses (`packages/core`); an
  error comes back as a plain sentence.
- **Idempotent where it makes sense.** "Create" tools that are keyed by a name return the existing item
  (`created: false`) instead of making a duplicate, so a build can safely be run again.
- **Chainable.** Replies carry ids and links (board, booking, checkout, course and public links).
- Pass `sub_account_id` from `list_workspaces` to every tool.

## Pipelines

Admin-only, with the Opportunities module (the same as the pipeline editor on the Opportunities page).

| Tool | What it does |
|---|---|
| `list_pipelines` | Pipelines with their stages (ids). |
| `create_pipeline` | `name` and optional `stages` (names in order; up to 20; default stages if left out). If a pipeline with that name exists (any case) it is returned unchanged with `created: false`. |
| `rename_pipeline` | New `name` for `pipeline_id`. |
| `delete_pipeline` | Only a pipeline with no deals; never the last one. |
| `add_pipeline_stage` | `pipeline_id`, `name`, optional 1-based `position` (past the end = last). A stage with the same name is reused (`created: false`) and moved to `position`. |
| `rename_pipeline_stage` | New `name` for `stage_id` (unique in its pipeline, ignoring case). |
| `reorder_pipeline_stages` | Every stage id of the pipeline, once each, in the new order. |
| `delete_pipeline_stage` | `stage_id`; if it has deals, `move_deals_to_stage_id` (same pipeline) moves them first. A pipeline keeps at least one stage. |

Every pipeline reply is `{ id, name, openDeals, stages: [{ id, name, position }], url }`, where `url` is the
pipeline's board. Stage ids feed `create_opportunity` and the workflow steps `create_opportunity` and
`move_opportunity`.

Example: a CAM funnel's pipeline in one call.

```json
{ "name": "CAM funnel", "stages": ["Lead", "Bought ₹699", "Call booked", "Showed", "Won"] }
```

## Goals

The app has no separate Goals feature. Goals exist inside automations (the workflow `goal` step and exit
goals, through `create_workflow` / `update_workflow`) and as the goal of a page A/B test.
