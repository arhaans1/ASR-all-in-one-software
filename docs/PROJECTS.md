# Projects and client onboarding

Projects (VSL / Webinar / CAM templates, phases, team and client tasks) are described in docs/ROADMAP.md
("Very end"). This page covers the newer pieces.

## Onboarding intake

The client's onboarding questions live in the app (replacing the Google Drive worksheet).

| Table | What it holds | Who can read | Who can write |
|---|---|---|---|
| `client_intake` | One row per client account: `answers` (JSON, one object per section), `status` (`not_started` / `in_progress` / `submitted`), `completion` (0–100), `submitted_at` | The client (Client onboarding module) and the team (Projects module) | The client, and the team with `projects.edit`; `updated_by` must be the person saving |
| `client_intake_secrets` | Logins the client shares (`domain_login`, `domain_password`, `gateway_login`, `gateway_password`, and `gateway_key_secret` when the client can't connect the gateway themselves), sealed with `APP_ENCRYPTION_KEY` (`encryptSecret`) before they reach the database | Only agency staff with `onboarding.view_secrets` (agency owners and admins by default) | Only through `app.save_intake_secret` (anyone who can fill in the intake). An empty value removes it |

- The client can save a login but never read it back. `app.intake_secrets_saved` tells the form which logins are
  saved and when, never the values.
- The audit log records which columns changed, never the values.
- The sections and questions are defined once in `packages/core/src/client-intake-form.ts` (`INTAKE_SECTIONS`), which
  the form, the completion percent and the agency view all use. `parseIntakeSection` keeps known questions only and
  drops logins and the gateway Key Secret, so they never end up in `answers`.
- Completion counts the required questions shown to the client. Section E (getting started) replaces the main
  programme questions when the client says they have no paid programme yet.
- A submitted intake stays submitted when the client corrects an answer later.

Code: `packages/core/src/client-intake.ts` (`getClientIntake`, `saveIntakeSection`, `submitIntake`, `saveIntakeSecret`,
`readIntakeSecrets`). Migrations 0282 and 0283.
