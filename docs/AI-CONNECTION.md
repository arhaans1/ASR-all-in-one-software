# One AI connection per client account

Every AI feature in a client account finds its key the same way. A client account manages its keys in
**Settings → AI** (`/s/<sub>/settings/ai`). An agency adds keys once in **Agency → AI settings** (`/agency/<id>/ai`),
and those keys are the default for all its client accounts.

## Which key is used

`app.ai_key_resolve(sub_account_id, provider)` (0888, internal, SECURITY DEFINER, executable only by its owner) returns
one row with provider, model, encrypted_key and source:

1. The account's own key (`ai_credentials`). With a provider given, that provider's key. Without one, the most
   recently saved key.
2. Otherwise its agency's key (`agency_ai_keys`), chosen the same way. `agency_ai_keys.model` (0887) is the model the
   agency picked for client accounts. Null means the provider's default (`modelOrDefault`, `AI_PROVIDERS[p].defaultModel`).

The resolver is used by:

| Feature | Function | Checks |
|---|---|---|
| Page, funnel and website writing; form, email, document, course and contact helpers (`prepareAiRequest`) | `app.get_ai_credential` | `has_module(sub, 'funnels')` (unchanged) |
| "Ask AI" automation step | `app.workflow_ai_context` | service only |
| AI replies in Conversations | `app.conversation_ai_claim` | service only |
| Project Studio generators | `app.get_agency_ai_key` (web) and `app.ai_job_context` `keys` (runner) | unchanged; the account's own key for a provider takes the agency's place |

Keys stay encrypted at rest (AES-256-GCM, `encryptSecret`). They are decrypted only on the server and never returned
to the browser; pages show the last four characters.

## The pages

- **Settings → AI** (account managers, `canManage`). It shows:
  - **In use**: own key or agency key, provider, model and hint (`getAiConnection`).
  - **Your agency's keys**: read-only, from `app.agency_ai_keys_for`, which needs `can_manage_sub_account`.
  - **Your own keys**: the provider cards and Connect with OpenRouter.
  - **Connected AI apps (MCP)**: the per-account connection links, with a pointer to the per-person sign-in at
    `/account/apps`.
  - The old `/s/<sub>/pages/ai-settings` redirects here.
- **Agency → AI settings**: each saved key has a "model for client accounts" select, saved with
  `app.set_agency_ai_model` (`ai_settings.manage` or the platform owner).
- Pages, the funnel builder's new page dialog and Conversations → AI replies no longer have their own key boxes. They show
  "Using your AI connection" with a link to Settings → AI.

## Billing

A provider bills whoever owns the key in use: the client for its own key, the agency for the agency's. Plan limits
(`ai_requests`) and usage events are counted the same way either way.
